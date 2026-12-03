/**
 * @jest-environment node
 *
 * Facelift F3 S1R-b, plan B-10 as amended by REV 2 R2-7..R2-9, R2-13, R2-14
 * and REV 2.1 FV-4, FV-7, FV-9, FV-10, FV-16 — `GET /api/workbench/explain`,
 * end to end through the REAL handler, the REAL `apiHandler`, the REAL explain
 * core, the REAL read budget and the REAL `batchEvidence` / `fulfillmentFact`.
 * Only `requireApproved` and `@/lib/prisma` are stubbed (the
 * `f3-workbench-queue.test.ts` style).
 *
 * THE PRISMA FAKE IS A CALL-RECORDING IN-MEMORY DATABASE WITH READ DELEGATES
 * ONLY (B-9): `findUnique`, `findFirst`, `findMany`, `$queryRaw` and
 * `$transaction`. A write would be a TypeError (a 503), so every 200 here is
 * also a proof that nothing wrote. Every delegate is a `jest.fn`, so the call
 * counts are the statement count. The order read matches ids
 * case-insensitively, as MySQL's collation does (FV-16), so the canonical-id
 * pin is real. The row read evaluates the explain row SQL's semantics over the
 * fake ledger (the population OR a positive CORRECTION, this order only, time
 * then id, the bound limit), after checking the core sent exactly
 * `explainRowsSql`'s text; real MySQL is the gate suite's
 * (`concurrency-gate/f3-workbench-explain.test.ts`).
 *
 * THE FAKE IGNORES `select` ON PURPOSE (the queue suite's G2s-10). Every row it
 * returns carries what no reply may: the order's customer data, payload, total
 * and company id; the ledger's reason code, unit cost and transfer id; the
 * audit row's details, entity and action text; the attempt's details, reason
 * and actor; the user's email and password hash; the product's SKU, prices
 * and variant. The PII cases compare every level's key set to the seam's
 * exact allowlist, run `assertNoPiiKeys` and this file's forbidden-key walker
 * (FV-10), and search the serialized body for every SECRET marker. Each select
 * is pinned separately (`toEqual` the plan's allowlist, frozen, and passed by
 * identity).
 *
 * The unit SQL pin (R2-14(b)) is here too: `deductedSideSql` and the explain
 * row SQL render the SAME `rowWhereSql('l')` text inside the SAME
 * `((population) OR (l.logType = 'CORRECTION' AND l.delta > 0))` clause.
 */

jest.mock("@/lib/prisma", () => ({
  __esModule: true,
  default: {
    externalOrder: { findUnique: jest.fn() },
    userCompany: { findFirst: jest.fn() },
    auditLog: { findMany: jest.fn() },
    orderAttributionAttempt: { findMany: jest.fn() },
    user: { findMany: jest.fn() },
    product: { findMany: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  },
}));

jest.mock("@/lib/api-utils", () => {
  const actual = jest.requireActual("@/lib/api-utils");
  return { ...actual, requireApproved: jest.fn() };
});

import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

import prisma from "@/lib/prisma";
import { requireApproved } from "@/lib/api-utils";
import { AppError } from "@/lib/error-handling";
import { RECONCILIATION_USER_SELECT, assertNoPiiKeys } from "@/lib/reconciliation/pii";
import { FULFILLMENT_ACTION_TYPE_LIST, deductedSideSql, rowWhereSql } from "@/lib/reconciliation/population";
import {
  EXPLAIN_ATTEMPT_SELECT,
  EXPLAIN_AUDIT_SELECT,
  EXPLAIN_MEMBERSHIP_SELECT,
  EXPLAIN_ORDER_SELECT,
  EXPLAIN_PRODUCT_SELECT,
  EXPLAIN_ROW_LIMIT,
  EXPLAIN_USER_SELECT,
  explainRowsSql,
  readOrderExplain,
} from "@/lib/workbench/explain";
import { READ_BUDGET_MS } from "@/lib/workbench/read-budget";
import { GET } from "@/app/api/workbench/explain/route";
import { EXPLAIN_ERROR_CODES, explainPathOf, isExplainReply } from "@/types/workbench-explain";
import {
  EXPLAIN_MOVED_BY_KEYS,
  EXPLAIN_MOVEMENT_KEYS,
  EXPLAIN_PRODUCT_KEYS,
  EXPLAIN_REPLY_KEYS,
  makeExplainMovement,
  makeExplainProduct,
  makeExplainReply,
  makeTruncatedExplainReply,
} from "../../fixtures/workbench-explain";

// ---------------------------------------------------------------------------
// The fake database
// ---------------------------------------------------------------------------

type Fn = jest.Mock;
const db = prisma as unknown as {
  externalOrder: { findUnique: Fn };
  userCompany: { findFirst: Fn };
  auditLog: { findMany: Fn };
  orderAttributionAttempt: { findMany: Fn };
  user: { findMany: Fn };
  product: { findMany: Fn };
  $queryRaw: Fn;
  $transaction: Fn;
};

const NOW = new Date("2026-12-02T12:00:00.000Z");
const T0 = new Date("2026-12-01T09:00:00.000Z").getTime();
const at = (minute: number) => new Date(T0 + minute * 60_000);
const iso = (minute: number) => at(minute).toISOString();

const CO_A = "CO-A-COMPANY-ID-SECRET";
const CO_OTHER = "CO-OTHER-COMPANY-ID-SECRET";
const ORDER = "o1";
const OTHER_ORDER = "o2";

const MEMBER = { id: 5, isAdmin: false };
const ADMIN = { id: 1, isAdmin: true };
/** A member of another company only. */
const STRANGER = { id: 6, isAdmin: false };

/** Every value here is something no reply may carry. */
const ORDER_PII = {
  orderNumber: "ORDER-NUMBER-SECRET",
  customerName: "CUSTOMER-NAME-SECRET",
  customerEmail: "customer-secret@example.invalid",
  rawPayload: { marker: "RAW-PAYLOAD-SECRET" },
  total: 999.99,
  externalOrderUrl: "https://store.invalid/ORDER-URL-SECRET",
  integration: { storeUrl: "https://STORE-URL-SECRET.invalid" },
};
const LEDGER_PII = {
  reasonCode: "REASON-CODE-SECRET",
  unitCostCents: 31337,
  transferId: "TRANSFER-ID-SECRET",
  bookingKey: "BOOKING-KEY-SECRET",
};
const AUDIT_PII = {
  entityType: "ExternalOrder",
  entityId: "AUDIT-ENTITY-SECRET",
  action: "AUDIT-ACTION-SECRET",
  details: { marker: "AUDIT-DETAILS-SECRET", orderReference: "AUDIT-REFERENCE-SECRET" },
  companyId: CO_A,
  ipAddress: "AUDIT-IP-SECRET",
};
const ATTEMPT_PII = {
  details: { marker: "ATTEMPT-DETAILS-SECRET", overwriteReason: "OVERWRITE-REASON-SECRET" },
  reason: "ATTEMPT-REASON-SECRET",
  actorUserId: 4242,
  previousOrderRecordId: "PREVIOUS-ORDER-SECRET",
  ledgerRowId: 8675309,
};
const PRODUCT_PII = {
  sku: "PRODUCT-SKU-SECRET",
  costPrice: 77.77,
  retailPrice: 88.88,
  variant: "PRODUCT-VARIANT-SECRET",
};
const userPii = (id: number) => ({
  email: `user${id}-EMAIL-SECRET@example.invalid`,
  passwordHash: "PASSWORD-HASH-SECRET",
});
const SECRET_MARKERS = [
  "ORDER-NUMBER-SECRET",
  "CUSTOMER-NAME-SECRET",
  "customer-secret",
  "RAW-PAYLOAD-SECRET",
  "999.99",
  "ORDER-URL-SECRET",
  "STORE-URL-SECRET",
  CO_A,
  CO_OTHER,
  "REASON-CODE-SECRET",
  "31337",
  "TRANSFER-ID-SECRET",
  "BOOKING-KEY-SECRET",
  "AUDIT-ENTITY-SECRET",
  "AUDIT-ACTION-SECRET",
  "AUDIT-DETAILS-SECRET",
  "AUDIT-REFERENCE-SECRET",
  "AUDIT-IP-SECRET",
  "ATTEMPT-DETAILS-SECRET",
  "OVERWRITE-REASON-SECRET",
  "ATTEMPT-REASON-SECRET",
  "4242",
  "PREVIOUS-ORDER-SECRET",
  "8675309",
  "PRODUCT-SKU-SECRET",
  "77.77",
  "88.88",
  "PRODUCT-VARIANT-SECRET",
  "EMAIL-SECRET",
  "PASSWORD-HASH-SECRET",
];

/** FV-10: this file's forbidden keys, walked beside `assertNoPiiKeys` (which takes no extra keys). */
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "email",
  "sku",
  "price",
  "total",
  "storeUrl",
  "rawPayload",
  "details",
  "companyId",
  "customerName",
  "orderReference",
  "reference",
  "reason",
  "notes",
  "variantName",
]);

/** Every forbidden key's path in a JSON-shaped value. */
function forbiddenKeyPaths(value: unknown, path = "$"): string[] {
  if (Array.isArray(value)) return value.flatMap((item, i) => forbiddenKeyPaths(item, `${path}[${i}]`));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => [
    ...(FORBIDDEN_KEYS.has(key) ? [`${path}.${key}`] : []),
    ...forbiddenKeyPaths(child, `${path}.${key}`),
  ]);
}

type FakeOrder = { id: string; companyId: string } & typeof ORDER_PII;
type FakeLedgerRow = {
  id: number;
  batchId: string | null;
  productId: number;
  delta: number;
  logType: string;
  userId: number | null;
  changeTime: Date;
  orderRecordId: string | null;
} & typeof LEDGER_PII;
type FakeAuditRow = { id: number; batchId: string; actionType: string } & typeof AUDIT_PII;
type FakeAttempt = {
  id: number;
  batchId: string;
  source: string;
  evidence: string | null;
  outcome: string;
  orderRecordId: string | null;
  attemptedAt: Date;
} & typeof ATTEMPT_PII;

type FakeDb = {
  orders: FakeOrder[];
  memberships: Array<{ userId: number; companyId: string }>;
  ledger: FakeLedgerRow[];
  audit: FakeAuditRow[];
  attempts: FakeAttempt[];
  users: Array<{ id: number; username: string } & ReturnType<typeof userPii>>;
  products: Array<{ id: number; name: string } & typeof PRODUCT_PII>;
};

type RowSpec = {
  id?: number;
  batchId?: string | null;
  productId?: number;
  delta: number;
  logType?: string;
  userId?: number | null;
  minute?: number;
  orderRecordId?: string | null;
};
type AttemptSpec = {
  batchId?: string;
  source: string;
  outcome?: string;
  evidence?: string | null;
  orderRecordId?: string | null;
  minute?: number;
};
type SeedSpec = {
  rows?: RowSpec[];
  audit?: Array<{ batchId?: string; actionType: string }>;
  attempts?: AttemptSpec[];
  users?: Array<{ id: number; username: string }>;
};

const USERS = [
  { id: 1, username: "admin-one" },
  { id: 5, username: "packer-five" },
  { id: 7, username: "packer-seven" },
];

/** The evidence the writers pair with each attributed source; null when not attributed. */
function defaultEvidence(source: string, outcome: string): string | null {
  if (outcome !== "attributed") return null;
  if (source === "manual") return "manual";
  if (source === "fulfillment") return "fulfillment";
  return "selected";
}

function seed(spec: SeedSpec = {}): FakeDb {
  return {
    orders: [
      { id: ORDER, companyId: CO_A, ...ORDER_PII },
      { id: OTHER_ORDER, companyId: CO_A, ...ORDER_PII },
    ],
    memberships: [
      { userId: MEMBER.id, companyId: CO_A },
      { userId: STRANGER.id, companyId: CO_OTHER },
    ],
    ledger: (spec.rows ?? []).map((row, index) => ({
      id: row.id ?? 100 + index,
      batchId: row.batchId === undefined ? "b1" : row.batchId,
      productId: row.productId ?? 1,
      delta: row.delta,
      logType: row.logType ?? "SALE",
      userId: row.userId === undefined ? MEMBER.id : row.userId,
      changeTime: at(row.minute ?? index),
      orderRecordId: row.orderRecordId === undefined ? ORDER : row.orderRecordId,
      ...LEDGER_PII,
    })),
    audit: (spec.audit ?? []).map((row, index) => ({
      id: 500 + index,
      batchId: row.batchId ?? "b1",
      actionType: row.actionType,
      ...AUDIT_PII,
    })),
    attempts: (spec.attempts ?? []).map((attempt, index) => {
      const outcome = attempt.outcome ?? "attributed";
      return {
        id: 700 + index,
        batchId: attempt.batchId ?? "b1",
        source: attempt.source,
        outcome,
        evidence: attempt.evidence === undefined ? defaultEvidence(attempt.source, outcome) : attempt.evidence,
        orderRecordId: attempt.orderRecordId === undefined ? ORDER : attempt.orderRecordId,
        attemptedAt: at(attempt.minute ?? 10 + index),
        ...ATTEMPT_PII,
      };
    }),
    users: (spec.users ?? USERS).map((user) => ({ ...user, ...userPii(user.id) })),
    products: Array.from({ length: 9 }, (_, i) => ({ id: i + 1, name: `Product ${i + 1}`, ...PRODUCT_PII })),
  };
}

/** The explain row SQL's text: independent of its values, so the fake can check what it was sent. */
const ROWS_SQL_TEXT = explainRowsSql("x", 1).sql;

const isPopulation = (row: FakeLedgerRow) =>
  (row.logType === "SALE" || row.logType === "ADJUSTMENT") && row.delta < 0 && row.batchId !== null;
const isPositiveCorrection = (row: FakeLedgerRow) => row.logType === "CORRECTION" && row.delta > 0;

function install(data: FakeDb): void {
  // FV-16: MySQL's case-insensitive collation; the row returned is the canonical one.
  db.externalOrder.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
    const order = data.orders.find((o) => o.id.toLowerCase() === where.id.toLowerCase());
    return order === undefined ? null : { ...order };
  });
  db.userCompany.findFirst.mockImplementation(
    async ({ where }: { where: { userId: number; companyId: string } }) =>
      data.memberships.some((m) => m.userId === where.userId && m.companyId === where.companyId)
        ? { userId: where.userId, companyId: where.companyId }
        : null,
  );
  db.$queryRaw.mockImplementation(async (sql: Prisma.Sql) => {
    if (sql.sql !== ROWS_SQL_TEXT) throw new Error("fake $queryRaw: not the explain row SQL");
    const orderId = sql.values[0];
    const limit = sql.values[sql.values.length - 1] as number;
    return data.ledger
      .filter((row) => row.orderRecordId === orderId && (isPopulation(row) || isPositiveCorrection(row)))
      .sort((a, b) => a.changeTime.getTime() - b.changeTime.getTime() || a.id - b.id)
      .slice(0, limit)
      .map((row) => ({ ...row }));
  });
  db.auditLog.findMany.mockImplementation(
    async ({ where }: { where: { batchId: { in: string[] }; actionType: { in: string[] } } }) =>
      data.audit
        .filter((row) => where.batchId.in.includes(row.batchId) && where.actionType.in.includes(row.actionType))
        .sort((a, b) => a.id - b.id)
        .map((row) => ({ ...row })),
  );
  db.orderAttributionAttempt.findMany.mockImplementation(async ({ where }: { where: { batchId: { in: string[] } } }) =>
    data.attempts
      .filter((row) => where.batchId.in.includes(row.batchId))
      .sort((a, b) => b.attemptedAt.getTime() - a.attemptedAt.getTime() || b.id - a.id)
      .map((row) => ({ ...row })),
  );
  db.user.findMany.mockImplementation(async ({ where }: { where: { id: { in: number[] } } }) =>
    data.users.filter((user) => where.id.in.includes(user.id)).map((user) => ({ ...user })),
  );
  db.product.findMany.mockImplementation(async ({ where }: { where: { id: { in: number[] } } }) =>
    data.products.filter((product) => where.id.in.includes(product.id)).map((product) => ({ ...product })),
  );
  db.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(db));
}

// ---------------------------------------------------------------------------
// Driving the route
// ---------------------------------------------------------------------------

function signIn(user: { id: number; isAdmin: boolean }): void {
  (requireApproved as jest.Mock).mockResolvedValue({
    user: { ...user, email: `user${user.id}@example.invalid`, name: null, isApproved: true, defaultLocationId: 1 },
  });
}

async function get(query = `?orderId=${ORDER}`): Promise<{ status: number; body: any }> {
  const response = await GET(new NextRequest(`http://localhost/api/workbench/explain${query}`, { method: "GET" }));
  return { status: response.status, body: await response.json() };
}

const sortedKeys = (o: object) => Object.keys(o).sort();
const sorted = (keys: readonly string[]) => [...keys].sort();
const movementOf = (body: any, batchId: string | null) => body.movements.find((m: any) => m.batchId === batchId);

const READ_FNS = () => [
  db.externalOrder.findUnique,
  db.userCompany.findFirst,
  db.$queryRaw,
  db.auditLog.findMany,
  db.orderAttributionAttempt.findMany,
  db.user.findMany,
  db.product.findMany,
];
const AFTER_SCOPE_FNS = () => [
  db.$queryRaw,
  db.auditLog.findMany,
  db.orderAttributionAttempt.findMany,
  db.user.findMany,
  db.product.findMany,
];

let consoleError: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({
    now: NOW,
    doNotFake: [
      "hrtime",
      "nextTick",
      "performance",
      "queueMicrotask",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "requestIdleCallback",
      "cancelIdleCallback",
      "setImmediate",
      "clearImmediate",
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
    ],
  });
  consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
  signIn(MEMBER);
  install(seed());
});

afterEach(() => {
  jest.useRealTimers();
  consoleError.mockRestore();
});

/** Every console.error line, as one string each. */
const errorLines = () => consoleError.mock.calls.map((args) => args.map((a: unknown) => String(a)).join(" "));

// ---------------------------------------------------------------------------
// Guards and the query (B-1)
// ---------------------------------------------------------------------------

describe("the guards", () => {
  it.each([
    [401, "UNAUTHORIZED", "Authentication required"],
    [403, "FORBIDDEN", "Account pending approval"],
  ])("a %i from requireApproved passes through, and nothing is read", async (status, code, message) => {
    (requireApproved as jest.Mock).mockRejectedValue(new AppError(message, code, status));
    const res = await get();
    expect(res.status).toBe(status);
    expect(res.body).toEqual({ error: message, code });
    expect(db.$transaction).not.toHaveBeenCalled();
    for (const fn of READ_FNS()) expect(fn).not.toHaveBeenCalled();
  });
});

describe("the query (B-1)", () => {
  it.each([
    ["a missing orderId", ""],
    ["a missing orderId beside another param", "?view=all"],
    ["an empty orderId", "?orderId="],
    ["a 192-character orderId", `?orderId=${"o".repeat(192)}`],
  ])("%s is a 400 VALIDATION_ERROR, before any read, and the message never repeats the input", async (_label, query) => {
    install(seed({ rows: [{ delta: -1 }] }));
    const res = await get(query);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(EXPLAIN_ERROR_CODES.validation);
    expect(res.body.error).not.toContain("ooooo");
    expect(db.$transaction).not.toHaveBeenCalled();
    for (const fn of READ_FNS()) expect(fn).not.toHaveBeenCalled();
  });

  it("a 191-character orderId is accepted (a 404, not a 400)", async () => {
    const res = await get(`?orderId=${"o".repeat(191)}`);
    expect(res.status).toBe(404);
  });

  it("unknown params are ignored", async () => {
    install(seed({ rows: [{ delta: -1 }] }));
    const res = await get(`?orderId=${ORDER}&view=all&utm=x`);
    expect(res.status).toBe(200);
    expect(res.body.orderId).toBe(ORDER);
  });

  it("a repeated orderId is last-wins (Object.fromEntries)", async () => {
    install(seed({ rows: [{ delta: -1 }] }));
    const res = await get(`?orderId=nope&orderId=${ORDER}`);
    expect(res.status).toBe(200);
    expect(res.body.orderId).toBe(ORDER);
    expect(db.externalOrder.findUnique.mock.calls[0][0].where).toEqual({ id: ORDER });
  });

  it("the route answers the core's reply as JSON, with today's clock as generatedAt", async () => {
    install(seed({ rows: [{ delta: -2 }] }));
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.scope).toBe("ok");
    expect(res.body.generatedAt).toBe(NOW.toISOString());
    expect(res.body.truncated).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Scope (B-3, R2-7)
// ---------------------------------------------------------------------------

describe("scope, before any other read (B-3)", () => {
  const NOT_FOUND = { error: "Order not found", code: "NOT_FOUND" };

  beforeEach(() => {
    install(seed({ rows: [{ delta: -2 }] }));
  });

  it("a member: the order, then the membership on its company, then the rows", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(db.externalOrder.findUnique).toHaveBeenCalledTimes(1);
    expect(db.externalOrder.findUnique).toHaveBeenCalledWith({ where: { id: ORDER }, select: EXPLAIN_ORDER_SELECT });
    expect(db.userCompany.findFirst).toHaveBeenCalledTimes(1);
    expect(db.userCompany.findFirst).toHaveBeenCalledWith({
      where: { userId: MEMBER.id, companyId: CO_A },
      select: EXPLAIN_MEMBERSHIP_SELECT,
    });
    expect(db.externalOrder.findUnique.mock.invocationCallOrder[0]).toBeLessThan(
      db.userCompany.findFirst.mock.invocationCallOrder[0],
    );
    expect(db.userCompany.findFirst.mock.invocationCallOrder[0]).toBeLessThan(db.$queryRaw.mock.invocationCallOrder[0]);
  });

  it("a missing order and a foreign one are the SAME 404, and nothing else is read", async () => {
    const missing = await get("?orderId=nope");
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual(NOT_FOUND);
    expect(db.userCompany.findFirst).not.toHaveBeenCalled();
    for (const fn of AFTER_SCOPE_FNS()) expect(fn).not.toHaveBeenCalled();

    jest.clearAllMocks();
    install(seed({ rows: [{ delta: -2 }] }));
    signIn(STRANGER);
    const foreign = await get();
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(foreign.body.code).toBe(EXPLAIN_ERROR_CODES.notFound);
    expect(db.userCompany.findFirst).toHaveBeenCalledWith({
      where: { userId: STRANGER.id, companyId: CO_A },
      select: EXPLAIN_MEMBERSHIP_SELECT,
    });
    for (const fn of AFTER_SCOPE_FNS()) expect(fn).not.toHaveBeenCalled();
  });

  it("a 404 never reflects the input", async () => {
    const res = await get("?orderId=TYPED-INPUT-MARKER");
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain("TYPED-INPUT-MARKER");
  });

  it("an admin who is not a member reads the order, and no membership is read", async () => {
    signIn(ADMIN);
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.orderId).toBe(ORDER);
    expect(res.body.movements).toHaveLength(1);
    expect(db.userCompany.findFirst).not.toHaveBeenCalled();
  });

  it("an admin still gets the 404 for a missing order", async () => {
    signIn(ADMIN);
    const res = await get("?orderId=nope");
    expect(res.status).toBe(404);
    expect(res.body).toEqual(NOT_FOUND);
  });

  it("R2-7: a differently-cased id answers with the CANONICAL id, and every read after the scope uses it", async () => {
    install(
      seed({
        rows: [{ delta: -2, logType: "SALE" }],
        // Attributed to the canonical id: rule 3 holds only when the core compares with record.id.
        attempts: [{ source: "live-deduct" }],
      }),
    );
    const res = await get(`?orderId=${ORDER.toUpperCase()}`);
    expect(res.status).toBe(200);
    expect(res.body.orderId).toBe(ORDER);
    expect(db.externalOrder.findUnique.mock.calls[0][0].where).toEqual({ id: ORDER.toUpperCase() });
    expect(db.$queryRaw.mock.calls[0][0].values[0]).toBe(ORDER);
    expect(movementOf(res.body, "b1")).toMatchObject({ path: "cart", pathSource: "recorded" });
  });
});

// ---------------------------------------------------------------------------
// The transaction and the budget (B-2, R2-6)
// ---------------------------------------------------------------------------

describe("one REPEATABLE READ transaction under the 3 s budget (B-2)", () => {
  const UNAVAILABLE = { error: "Details are unavailable right now.", code: "EXPLAIN_UNAVAILABLE" };

  function richSeed(): FakeDb {
    return seed({
      rows: [
        { batchId: "b1", productId: 1, delta: -2, logType: "SALE", userId: 5 },
        { batchId: "b2", productId: 2, delta: -1, logType: "ADJUSTMENT", userId: 7 },
        { batchId: null, productId: 3, delta: 1, logType: "CORRECTION", userId: 5 },
      ],
      audit: [{ batchId: "b1", actionType: "EXTERNAL_ORDER_FULFILLMENT" }],
      attempts: [{ batchId: "b2", source: "live-adjust" }],
    });
  }

  it("the numbers: 3 s, 1,000 rows", () => {
    expect(READ_BUDGET_MS).toBe(3000);
    expect(EXPLAIN_ROW_LIMIT).toBe(1000);
  });

  it("ONE transaction: maxWait 1000, REPEATABLE READ, a timeout of the budget left (at least 500); every read inside it, in order, once", async () => {
    install(richSeed());
    const res = await get();
    expect(res.status).toBe(200);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    const [, options] = db.$transaction.mock.calls[0];
    expect(options).toEqual({
      maxWait: 1000,
      timeout: expect.any(Number),
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
    expect(options.isolationLevel).toBe("RepeatableRead");
    expect(options.timeout).toBeGreaterThanOrEqual(500);
    expect(options.timeout).toBeLessThanOrEqual(3000);

    const order = READ_FNS().map((fn) => {
      expect(fn).toHaveBeenCalledTimes(1);
      return fn.mock.invocationCallOrder[0];
    });
    expect(db.$transaction.mock.invocationCallOrder[0]).toBeLessThan(order[0]);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("a thrown read: 503 EXPLAIN_UNAVAILABLE, and the log names only its code", async () => {
    install(richSeed());
    db.$queryRaw.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Transaction API error: SELECT SECRET-SQL-TEXT", {
        code: "P2028",
        clientVersion: "6.18.0",
      }),
    );
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.body).toEqual(UNAVAILABLE);
    expect(errorLines()).toContain("[workbench-explain] unavailable (P2028)");
    expect(errorLines().join("\n")).not.toContain("SECRET-SQL-TEXT");
  });

  it.each([
    ["the audit read", () => db.auditLog.findMany],
    ["the attempt read", () => db.orderAttributionAttempt.findMany],
    ["the user read", () => db.user.findMany],
    ["the product read", () => db.product.findMany],
  ])("%s throwing: 503, logged by name", async (_label, fn) => {
    install(richSeed());
    fn().mockRejectedValue(new RangeError("SECRET-RANGE-DETAIL"));
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.body).toEqual(UNAVAILABLE);
    expect(errorLines()).toContain("[workbench-explain] unavailable (RangeError)");
    expect(errorLines().join("\n")).not.toContain("SECRET-RANGE-DETAIL");
  });

  it("a row the driver returns malformed (a non-integer delta): 503, never a guessed figure", async () => {
    install(richSeed());
    const real = db.$queryRaw.getMockImplementation()!;
    db.$queryRaw.mockImplementation(async (sql: Prisma.Sql) => {
      const rows = await real(sql);
      rows[0].delta = "not-a-number";
      return rows;
    });
    const res = await get();
    expect(res.status).toBe(503);
    expect(errorLines()).toContain("[workbench-explain] unavailable (RangeError)");
  });

  it("the budget: a hung statement answers 503 at 3 s (fake timers), and the timer is cleared on success", async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate"] });
    install(richSeed());
    db.$transaction.mockImplementation(() => new Promise(() => undefined));
    const pending = get();
    await jest.advanceTimersByTimeAsync(READ_BUDGET_MS - 1);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(2);
    const res = await pending;
    expect(res.status).toBe(503);
    expect(res.body).toEqual(UNAVAILABLE);
    expect(errorLines()).toContain("[workbench-explain] unavailable (QueueBudgetExceeded)");

    // A read that succeeds leaves no timer behind.
    install(richSeed());
    const ok = await get();
    expect(ok.status).toBe(200);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("an AppError inside the budget passes through unchanged (the 404 is not a 503)", async () => {
    const res = await get("?orderId=nope");
    expect(res.status).toBe(404);
    expect(errorLines().join("\n")).not.toContain("[workbench-explain]");
  });
});

// ---------------------------------------------------------------------------
// The projection (R2-7)
// ---------------------------------------------------------------------------

describe("the projection: every select is a frozen module constant, the plan's allowlist exactly (R2-7)", () => {
  it.each([
    ["EXPLAIN_ORDER_SELECT", EXPLAIN_ORDER_SELECT, { id: true, companyId: true }],
    ["EXPLAIN_MEMBERSHIP_SELECT", EXPLAIN_MEMBERSHIP_SELECT, { userId: true }],
    ["EXPLAIN_AUDIT_SELECT", EXPLAIN_AUDIT_SELECT, { batchId: true, actionType: true }],
    [
      "EXPLAIN_ATTEMPT_SELECT",
      EXPLAIN_ATTEMPT_SELECT,
      { batchId: true, source: true, evidence: true, outcome: true, orderRecordId: true },
    ],
    ["EXPLAIN_USER_SELECT", EXPLAIN_USER_SELECT, { id: true, username: true }],
    ["EXPLAIN_PRODUCT_SELECT", EXPLAIN_PRODUCT_SELECT, { id: true, name: true }],
  ])("%s", (_label, select, expected) => {
    expect(select).toEqual(expected);
    expect(Object.isFrozen(select)).toBe(true);
  });

  it("the user select is this read's own (D-S1R-1), not the reconciliation one's", () => {
    expect(EXPLAIN_USER_SELECT).not.toBe(RECONCILIATION_USER_SELECT);
  });

  it("each read passes its constant by identity, with the plan's where and order", async () => {
    install(
      seed({
        rows: [
          { batchId: "b2", productId: 4, delta: -1, userId: 7 },
          { batchId: "b1", productId: 2, delta: -2, userId: 5 },
          { batchId: "b1", productId: 1, delta: -1, userId: 5 },
        ],
      }),
    );
    const res = await get();
    expect(res.status).toBe(200);
    const audit = db.auditLog.findMany.mock.calls[0][0];
    expect(audit).toEqual({
      where: {
        batchId: { in: ["b2", "b1"] },
        actionType: { in: ["EXTERNAL_ORDER_FULFILLMENT", "EXTERNAL_ORDER_PARTIAL_FULFILLMENT"] },
      },
      orderBy: { id: "asc" },
      select: EXPLAIN_AUDIT_SELECT,
    });
    expect(audit.select).toBe(EXPLAIN_AUDIT_SELECT);
    // FV-16: a copy of the frozen list (Prisma's `in` takes a mutable array).
    expect(audit.where.actionType.in).toEqual([...FULFILLMENT_ACTION_TYPE_LIST]);
    expect(audit.where.actionType.in).not.toBe(FULFILLMENT_ACTION_TYPE_LIST);

    const attempts = db.orderAttributionAttempt.findMany.mock.calls[0][0];
    expect(attempts).toEqual({
      where: { batchId: { in: ["b2", "b1"] } },
      orderBy: [{ attemptedAt: "desc" }, { id: "desc" }],
      select: EXPLAIN_ATTEMPT_SELECT,
    });
    expect(attempts.select).toBe(EXPLAIN_ATTEMPT_SELECT);

    const users = db.user.findMany.mock.calls[0][0];
    expect(users).toEqual({ where: { id: { in: [5, 7] } }, select: EXPLAIN_USER_SELECT });
    expect(users.select).toBe(EXPLAIN_USER_SELECT);

    const products = db.product.findMany.mock.calls[0][0];
    expect(products).toEqual({ where: { id: { in: [1, 2, 4] } }, select: EXPLAIN_PRODUCT_SELECT });
    expect(products.select).toBe(EXPLAIN_PRODUCT_SELECT);

    expect(db.externalOrder.findUnique.mock.calls[0][0].select).toBe(EXPLAIN_ORDER_SELECT);
    expect(db.userCompany.findFirst.mock.calls[0][0].select).toBe(EXPLAIN_MEMBERSHIP_SELECT);
  });

  it("the row read is explainRowsSql(record.id, EXPLAIN_ROW_LIMIT + 1)", async () => {
    install(seed({ rows: [{ delta: -1 }] }));
    await get();
    const sent: Prisma.Sql = db.$queryRaw.mock.calls[0][0];
    const expected = explainRowsSql(ORDER, EXPLAIN_ROW_LIMIT + 1);
    expect(sent.sql).toBe(expected.sql);
    expect(sent.values).toEqual(expected.values);
    expect(sent.values[sent.values.length - 1]).toBe(1001);
  });
});

// ---------------------------------------------------------------------------
// The row SQL (B-4, R2-14(b), FV-9)
// ---------------------------------------------------------------------------

describe("the row SQL: deductedSideSql's spelling, for one order (B-4, R2-14(b))", () => {
  const population = rowWhereSql("l");
  const clause = `((${population.sql}) OR (l.logType = 'CORRECTION' AND l.delta > 0))`;

  it("deductedSideSql and the explain row SQL render the SAME rowWhereSql('l') inside the SAME CORRECTION clause", () => {
    const deducted = deductedSideSql(["x"]).sql;
    const explain = explainRowsSql("x", 5).sql;
    expect(population.sql).toContain("l.logType IN (?,?)");
    expect(deducted).toContain(population.sql);
    expect(explain).toContain(population.sql);
    expect(deducted).toContain("(l.logType = 'CORRECTION' AND l.delta > 0)");
    expect(explain).toContain("(l.logType = 'CORRECTION' AND l.delta > 0)");
    expect(deducted).toContain(`AND ${clause}`);
    expect(explain).toContain(`AND ${clause}`);
  });

  it("the explain row SQL: the seven columns, this order, oldest first with the id tie-break, the bound limit", () => {
    const sql = explainRowsSql("o-1", 5);
    const text = sql.sql.replace(/\s+/g, " ").trim();
    expect(text).toBe(
      "SELECT l.id, l.batchId, l.productId, l.delta, l.logType, l.userId, l.changeTime " +
        "FROM inventory_logs l " +
        `WHERE l.orderRecordId = ? AND ${clause} ` +
        "ORDER BY l.changeTime, l.id LIMIT ?",
    );
    // Every value BOUND: the order id, the population's log types, the limit.
    expect(sql.values).toEqual(["o-1", ...population.values, 5]);
  });

  it.each([0, -1, 1.5, Number.NaN])("a limit of %p is refused", (limit) => {
    expect(() => explainRowsSql("x", limit)).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------------------
// The path table (B-6, R2-7, FV-4)
// ---------------------------------------------------------------------------

describe("the path table, case by case, first match (B-6, R2-7, FV-4)", () => {
  type Case = [string, SeedSpec, { path: string; pathSource: string }];

  const SALE = (delta = -2): RowSpec => ({ delta, logType: "SALE" });
  const ADJUST = (delta = -2): RowSpec => ({ delta, logType: "ADJUSTMENT" });
  const BACK = (delta = 1): RowSpec => ({ delta, logType: "CORRECTION" });

  const cases: Case[] = [
    // 1. The fulfilment fact.
    [
      "1: an EXTERNAL_ORDER_FULFILLMENT event under the batch",
      { rows: [SALE()], audit: [{ actionType: "EXTERNAL_ORDER_FULFILLMENT" }] },
      { path: "fulfil", pathSource: "recorded" },
    ],
    [
      "1: an EXTERNAL_ORDER_PARTIAL_FULFILLMENT event under the batch",
      { rows: [SALE()], audit: [{ actionType: "EXTERNAL_ORDER_PARTIAL_FULFILLMENT" }] },
      { path: "fulfil", pathSource: "recorded" },
    ],
    [
      "1: no event, but the latest attempt's evidence is fulfillment",
      { rows: [SALE()], attempts: [{ source: "fulfillment" }] },
      { path: "fulfil", pathSource: "recorded" },
    ],
    [
      "1 before 2: a fulfilled batch with a LATER manual attempt is fulfil",
      { rows: [SALE()], audit: [{ actionType: "EXTERNAL_ORDER_FULFILLMENT" }], attempts: [{ source: "manual" }] },
      { path: "fulfil", pathSource: "recorded" },
    ],
    [
      "1: another audit type under the batch is not a fulfilment",
      { rows: [SALE()], audit: [{ actionType: "INVENTORY_ADJUST" }] },
      { path: "cart", pathSource: "derived" },
    ],
    [
      "1: a fulfilment event under ANOTHER batch does not count here",
      { rows: [SALE()], audit: [{ batchId: "b-elsewhere", actionType: "EXTERNAL_ORDER_FULFILLMENT" }] },
      { path: "cart", pathSource: "derived" },
    ],
    // 2-4. The latest attempt, attributed to this order.
    ["2: manual, attributed to this order", { rows: [ADJUST()], attempts: [{ source: "manual" }] }, { path: "admin-linked", pathSource: "recorded" }],
    [
      "2: a manual attempt beats an earlier live-deduct (the latest wins)",
      { rows: [SALE()], attempts: [{ source: "live-deduct" }, { source: "manual" }] },
      { path: "admin-linked", pathSource: "recorded" },
    ],
    [
      "3: a later live-deduct after a manual (the latest wins)",
      { rows: [SALE()], attempts: [{ source: "manual" }, { source: "live-deduct" }] },
      { path: "cart", pathSource: "recorded" },
    ],
    [
      "the latest is by attemptedAt, not by id",
      { rows: [SALE()], attempts: [{ source: "manual", minute: 30 }, { source: "live-deduct", minute: 20 }] },
      { path: "admin-linked", pathSource: "recorded" },
    ],
    ["3: live-deduct, attributed to this order", { rows: [SALE()], attempts: [{ source: "live-deduct" }] }, { path: "cart", pathSource: "recorded" }],
    ["4: live-adjust, attributed to this order", { rows: [ADJUST()], attempts: [{ source: "live-adjust" }] }, { path: "adjust", pathSource: "recorded" }],
    [
      "4: live-batch-adjust, attributed to this order",
      { rows: [ADJUST()], attempts: [{ source: "live-batch-adjust" }] },
      { path: "adjust", pathSource: "recorded" },
    ],
    [
      "4: the recorded source wins over the log's type (live-adjust on SALE rows)",
      { rows: [SALE()], attempts: [{ source: "live-adjust" }] },
      { path: "adjust", pathSource: "recorded" },
    ],
    // FV-4: any other latest attempt counts as NO attempt.
    [
      "FV-4: live-deduct with outcome none, SALE rows: no attempt -> cart, derived",
      { rows: [SALE()], attempts: [{ source: "live-deduct", outcome: "none" }] },
      { path: "cart", pathSource: "derived" },
    ],
    [
      "FV-4: live-deduct declined, ADJUSTMENT rows: no attempt -> adjust, derived",
      { rows: [ADJUST()], attempts: [{ source: "live-deduct", outcome: "declined" }] },
      { path: "adjust", pathSource: "derived" },
    ],
    [
      "FV-4: live-batch-adjust (always none) -> rule 7, adjust, derived",
      { rows: [ADJUST()], attempts: [{ source: "live-batch-adjust", outcome: "none" }] },
      { path: "adjust", pathSource: "derived" },
    ],
    [
      "FV-4: manual attributed to ANOTHER order on a shared batch -> no attempt",
      { rows: [SALE()], attempts: [{ source: "manual", orderRecordId: OTHER_ORDER }] },
      { path: "cart", pathSource: "derived" },
    ],
    [
      "FV-4: live-deduct attributed to ANOTHER order on a shared batch -> no attempt",
      { rows: [ADJUST()], attempts: [{ source: "live-deduct", orderRecordId: OTHER_ORDER }] },
      { path: "adjust", pathSource: "derived" },
    ],
    [
      "FV-4: an attributed attempt naming no order -> no attempt",
      { rows: [SALE()], attempts: [{ source: "live-deduct", orderRecordId: null }] },
      { path: "cart", pathSource: "derived" },
    ],
    [
      "FV-4: this order's attempt is not the latest; another order's is -> no attempt",
      { rows: [SALE()], attempts: [{ source: "live-deduct" }, { source: "manual", orderRecordId: OTHER_ORDER }] },
      { path: "cart", pathSource: "derived" },
    ],
    [
      "FV-4: a differently-cased order id on the attempt is another order",
      { rows: [SALE()], attempts: [{ source: "live-deduct", orderRecordId: ORDER.toUpperCase() }] },
      { path: "cart", pathSource: "derived" },
    ],
    // 5. Net-positive.
    ["5: a batch of positive CORRECTION rows only", { rows: [BACK(2)] }, { path: "put-back", pathSource: "recorded" }],
    ["5: more put back than taken out", { rows: [SALE(-1), BACK(2)] }, { path: "put-back", pathSource: "recorded" }],
    ["5 is strict: as much put back as taken out is not a put-back", { rows: [SALE(-2), BACK(2)] }, { path: "cart", pathSource: "derived" }],
    [
      "3 before 5: a counted live-deduct on a net-positive batch",
      { rows: [SALE(-1), BACK(2)], attempts: [{ source: "live-deduct" }] },
      { path: "cart", pathSource: "recorded" },
    ],
    [
      "5 before 6: an attempt that does not count, on a net-positive batch",
      { rows: [SALE(-1), BACK(2)], attempts: [{ source: "live-deduct", outcome: "none" }] },
      { path: "put-back", pathSource: "recorded" },
    ],
    // 6-7. No attempt: what the log says.
    ["6: no attempt, SALE rows", { rows: [SALE()] }, { path: "cart", pathSource: "derived" }],
    ["7: no attempt, ADJUSTMENT rows", { rows: [ADJUST()] }, { path: "adjust", pathSource: "derived" }],
    ["6 before 7: no attempt, SALE and ADJUSTMENT rows", { rows: [ADJUST(), SALE()] }, { path: "cart", pathSource: "derived" }],
    // 8. Anything else.
    [
      "8: an unrecognised source, attributed to this order",
      { rows: [SALE()], attempts: [{ source: "a-future-writer", evidence: "selected" }] },
      { path: "unknown", pathSource: "derived" },
    ],
    [
      "8: a fulfillment-source attempt attributed to this order without fulfilment evidence",
      { rows: [ADJUST()], attempts: [{ source: "fulfillment", evidence: "selected" }] },
      { path: "unknown", pathSource: "derived" },
    ],
    [
      "an unrecognised source that does NOT count is no attempt (rules 5-8 decide)",
      { rows: [SALE()], attempts: [{ source: "a-future-writer", outcome: "none" }] },
      { path: "cart", pathSource: "derived" },
    ],
  ];

  it.each(cases)("%s", async (_label, spec, expected) => {
    install(seed(spec));
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.movements).toHaveLength(1);
    const movement = movementOf(res.body, "b1");
    expect({ path: movement.path, pathSource: movement.pathSource }).toEqual(expected);
  });

  // FR1 CR-1 (accepted M1 deviation 2): `fulfillmentFact` is a BATCH-level
  // fact, never gated to this order. On a batch this order shares, another
  // order's fulfilment event (or a latest attempt with fulfilment evidence
  // for another order) still reads fulfil, recorded, for THIS order; its
  // figures stay this order's own rows.
  it.each<[string, (data: FakeDb) => FakeDb]>([
    [
      "an EXTERNAL_ORDER_FULFILLMENT event naming ANOTHER order",
      (data) => {
        data.audit = [{ ...data.audit[0], entityId: OTHER_ORDER }];
        return data;
      },
    ],
    [
      "a latest attempt with evidence 'fulfillment' for ANOTHER order",
      (data) => {
        data.audit = [];
        data.attempts = seed({ attempts: [{ source: "fulfillment", orderRecordId: OTHER_ORDER }] }).attempts;
        return data;
      },
    ],
  ])("[CR-1] a shared batch with %s: fulfil, recorded, for this order", async (_label, shape) => {
    const data = shape(
      seed({
        rows: [
          { batchId: "b1", productId: 1, delta: -2, logType: "SALE", orderRecordId: ORDER },
          { batchId: "b1", productId: 1, delta: -7, logType: "SALE", orderRecordId: OTHER_ORDER },
        ],
        audit: [{ actionType: "EXTERNAL_ORDER_FULFILLMENT" }],
      }),
    );
    expect(data.attempts.every((attempt) => attempt.orderRecordId === OTHER_ORDER)).toBe(true);
    expect(data.audit.every((row) => row.entityId === OTHER_ORDER)).toBe(true);
    install(data);
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.movements).toHaveLength(1);
    expect(movementOf(res.body, "b1")).toMatchObject({
      path: "fulfil",
      pathSource: "recorded",
      products: [{ productId: 1, name: "Product 1", out: 2, back: 0 }],
    });
  });

  it("each batch gets its own path, from its own events and attempts", async () => {
    install(
      seed({
        rows: [
          { batchId: "b-fulfil", delta: -1, logType: "SALE", minute: 1 },
          { batchId: "b-manual", delta: -1, logType: "ADJUSTMENT", minute: 2 },
          { batchId: "b-cart", delta: -1, logType: "SALE", minute: 3 },
          { batchId: "b-adjust", delta: -1, logType: "ADJUSTMENT", minute: 4 },
          { batchId: "b-back", delta: 2, logType: "CORRECTION", minute: 5 },
          { batchId: "b-sale", delta: -1, logType: "SALE", minute: 6 },
        ],
        audit: [{ batchId: "b-fulfil", actionType: "EXTERNAL_ORDER_FULFILLMENT" }],
        attempts: [
          { batchId: "b-manual", source: "manual" },
          { batchId: "b-cart", source: "live-deduct" },
          { batchId: "b-adjust", source: "live-adjust" },
          { batchId: "b-sale", source: "live-deduct", outcome: "none" },
        ],
      }),
    );
    const res = await get();
    expect(res.body.movements.map((m: any) => [m.batchId, m.path, m.pathSource])).toEqual([
      ["b-fulfil", "fulfil", "recorded"],
      ["b-manual", "admin-linked", "recorded"],
      ["b-cart", "cart", "recorded"],
      ["b-adjust", "adjust", "recorded"],
      ["b-back", "put-back", "recorded"],
      ["b-sale", "cart", "derived"],
    ]);
  });
});

// ---------------------------------------------------------------------------
// The movements (B-5, R2-8)
// ---------------------------------------------------------------------------

describe("the movements (B-5, R2-8)", () => {
  it("one per batch: per product out and back, in productId order, named; `at` is the earliest row", async () => {
    install(
      seed({
        rows: [
          { batchId: "b1", productId: 3, delta: -2, logType: "SALE", minute: 5 },
          { batchId: "b1", productId: 1, delta: -1, logType: "SALE", minute: 4 },
          { batchId: "b1", productId: 3, delta: -1, logType: "ADJUSTMENT", minute: 6 },
          { batchId: "b1", productId: 1, delta: 1, logType: "CORRECTION", minute: 7 },
        ],
      }),
    );
    const res = await get();
    expect(res.body.movements).toEqual([
      {
        batchId: "b1",
        at: iso(4),
        path: "cart",
        pathSource: "derived",
        products: [
          { productId: 1, name: "Product 1", out: 1, back: 1 },
          { productId: 3, name: "Product 3", out: 3, back: 0 },
        ],
        movedBy: { username: "packer-five" },
        movedByUnavailable: null,
      },
    ]);
  });

  it("sorted by `at`, then batch id, the batchless group last on a tie", async () => {
    install(
      seed({
        rows: [
          { batchId: null, delta: 1, logType: "CORRECTION", minute: 1 },
          { batchId: "b-z", delta: -1, minute: 1 },
          { batchId: "b-a", delta: -1, minute: 1 },
          { batchId: "b-early", delta: -1, minute: 0 },
        ],
      }),
    );
    const res = await get();
    expect(res.body.movements.map((m: any) => m.batchId)).toEqual(["b-early", "b-a", "b-z", null]);
  });

  it("only THIS order's rows count, even in a batch another order shares", async () => {
    install(
      seed({
        rows: [
          { batchId: "b1", productId: 1, delta: -2, orderRecordId: ORDER },
          { batchId: "b1", productId: 1, delta: -7, orderRecordId: OTHER_ORDER },
          { batchId: "b1", productId: 2, delta: -5, orderRecordId: OTHER_ORDER },
        ],
      }),
    );
    const res = await get();
    expect(res.body.movements).toHaveLength(1);
    expect(movementOf(res.body, "b1").products).toEqual([{ productId: 1, name: "Product 1", out: 2, back: 0 }]);
  });

  it("no rows: no movements, not truncated, and nothing past the row read is read", async () => {
    install(seed({ rows: [] }));
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ scope: "ok", generatedAt: NOW.toISOString(), orderId: ORDER, truncated: false, movements: [] });
    expect(db.auditLog.findMany).not.toHaveBeenCalled();
    expect(db.orderAttributionAttempt.findMany).not.toHaveBeenCalled();
    expect(db.user.findMany).not.toHaveBeenCalled();
    expect(db.product.findMany).not.toHaveBeenCalled();
  });

  describe("the batchless group (R2-8)", () => {
    it("every batchless row forms ONE movement: batchId null, put-back worked out from the log, its products summed", async () => {
      install(
        seed({
          rows: [
            { batchId: null, productId: 2, delta: 1, logType: "CORRECTION", minute: 3, userId: 7 },
            { batchId: null, productId: 1, delta: 2, logType: "CORRECTION", minute: 2, userId: 7 },
            { batchId: null, productId: 2, delta: 3, logType: "CORRECTION", minute: 4, userId: 7 },
          ],
        }),
      );
      const res = await get();
      expect(res.body.movements).toEqual([
        {
          batchId: null,
          at: iso(2),
          path: "put-back",
          pathSource: "derived",
          products: [
            { productId: 1, name: "Product 1", out: 0, back: 2 },
            { productId: 2, name: "Product 2", out: 0, back: 4 },
          ],
          movedBy: { username: "packer-seven" },
          movedByUnavailable: null,
        },
      ]);
      // A batchless group reads no event or attempt.
      expect(db.auditLog.findMany).not.toHaveBeenCalled();
      expect(db.orderAttributionAttempt.findMany).not.toHaveBeenCalled();
    });

    it.each([
      ["two different users", [5, 7]],
      ["a user and an unrecorded one", [5, null]],
      ["no user at all", [null, null]],
    ])("its user is named only when the rows share ONE non-null user: %s -> not recorded", async (_label, users) => {
      install(
        seed({
          rows: (users as Array<number | null>).map((userId, i) => ({
            batchId: null,
            productId: 1,
            delta: 1,
            logType: "CORRECTION",
            minute: i,
            userId,
          })),
        }),
      );
      const res = await get();
      expect(movementOf(res.body, null)).toMatchObject({ movedBy: null, movedByUnavailable: "not-recorded" });
    });

    it("beside batched movements, it keeps its own figures", async () => {
      install(
        seed({
          rows: [
            { batchId: "b1", productId: 1, delta: -3, logType: "SALE", minute: 0 },
            { batchId: null, productId: 1, delta: 1, logType: "CORRECTION", minute: 5 },
          ],
        }),
      );
      const res = await get();
      expect(res.body.movements.map((m: any) => [m.batchId, m.path, m.pathSource, m.products[0].out, m.products[0].back])).toEqual([
        ["b1", "cart", "derived", 3, 0],
        [null, "put-back", "derived", 0, 1],
      ]);
    });
  });
});

// ---------------------------------------------------------------------------
// Who (B-7, R2-7)
// ---------------------------------------------------------------------------

describe("who moved it (B-7, R2-7)", () => {
  it("the batch's FIRST row by lowest id, not by time", async () => {
    install(
      seed({
        rows: [
          { id: 900, batchId: "b1", delta: -1, minute: 0, userId: 7 },
          { id: 300, batchId: "b1", delta: -1, minute: 9, userId: 5 },
        ],
      }),
    );
    const res = await get();
    expect(movementOf(res.body, "b1")).toMatchObject({
      at: iso(0),
      movedBy: { username: "packer-five" },
      movedByUnavailable: null,
    });
  });

  it("a first row with no user is not recorded, whoever the later rows name", async () => {
    install(
      seed({
        rows: [
          { id: 300, batchId: "b1", delta: -1, userId: null },
          { id: 301, batchId: "b1", delta: -1, userId: 5 },
        ],
      }),
    );
    const res = await get();
    expect(movementOf(res.body, "b1")).toMatchObject({ movedBy: null, movedByUnavailable: "not-recorded" });
    expect(db.user.findMany).not.toHaveBeenCalled();
  });

  it("a user whose row is gone is not recorded, never a guess", async () => {
    install(seed({ rows: [{ delta: -1, userId: 99 }] }));
    const res = await get();
    expect(res.status).toBe(200);
    expect(movementOf(res.body, "b1")).toMatchObject({ movedBy: null, movedByUnavailable: "not-recorded" });
  });

  // FR1 CR-7 / OC-5: a user row whose username is blank names nobody; it reads
  // as a missing row does, never as a blank "who".
  describe("[FR1 CR-7] a blank username is not a name", () => {
    it.each([
      ["empty", ""],
      ["spaces only", "   "],
      ["a tab and a newline", "\t\n"],
    ])("a batch's first-row user whose username is %s: not recorded", async (_label, username) => {
      install(seed({ rows: [{ delta: -1, userId: 5 }], users: [{ id: 5, username }] }));
      const res = await get();
      expect(res.status).toBe(200);
      expect(movementOf(res.body, "b1")).toMatchObject({ movedBy: null, movedByUnavailable: "not-recorded" });
    });

    it("the batchless group's shared user with a blank username: not recorded", async () => {
      install(
        seed({
          rows: [
            { batchId: null, delta: 1, logType: "CORRECTION", userId: 7, minute: 0 },
            { batchId: null, delta: 1, logType: "CORRECTION", userId: 7, minute: 1 },
          ],
          users: [{ id: 7, username: "  " }],
        }),
      );
      const res = await get();
      expect(res.status).toBe(200);
      expect(movementOf(res.body, null)).toMatchObject({ movedBy: null, movedByUnavailable: "not-recorded" });
    });

    it("the control: a blank name for one user leaves another user's name as it is", async () => {
      install(
        seed({
          rows: [
            { batchId: "b1", delta: -1, userId: 5, minute: 0 },
            { batchId: "b2", delta: -1, userId: 7, minute: 1 },
          ],
          users: [
            { id: 5, username: " " },
            { id: 7, username: "packer-seven" },
          ],
        }),
      );
      const res = await get();
      expect(movementOf(res.body, "b1")).toMatchObject({ movedBy: null, movedByUnavailable: "not-recorded" });
      expect(movementOf(res.body, "b2")).toMatchObject({ movedBy: { username: "packer-seven" }, movedByUnavailable: null });
    });
  });

  it("ONE user read and ONE product read for every movement, ids unique and ascending", async () => {
    install(
      seed({
        rows: [
          { batchId: "b1", productId: 5, delta: -1, userId: 7 },
          { batchId: "b2", productId: 2, delta: -1, userId: 5 },
          { batchId: "b3", productId: 5, delta: -1, userId: 7 },
        ],
      }),
    );
    const res = await get();
    expect(res.body.movements.map((m: any) => m.movedBy.username)).toEqual(["packer-seven", "packer-five", "packer-seven"]);
    expect(db.user.findMany).toHaveBeenCalledTimes(1);
    expect(db.user.findMany.mock.calls[0][0].where).toEqual({ id: { in: [5, 7] } });
    expect(db.product.findMany).toHaveBeenCalledTimes(1);
    expect(db.product.findMany.mock.calls[0][0].where).toEqual({ id: { in: [2, 5] } });
  });

  it("a moved product with no row is a failed read (503), never a blank name", async () => {
    install(seed({ rows: [{ delta: -1, productId: 42 }] }));
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.body.code).toBe(EXPLAIN_ERROR_CODES.unavailable);
  });
});

// ---------------------------------------------------------------------------
// Overflow (R2-9, FV-9)
// ---------------------------------------------------------------------------

describe("overflow: never a partial list (R2-9)", () => {
  const rows = (n: number): RowSpec[] =>
    Array.from({ length: n }, (_, i) => ({ batchId: `b${i}`, delta: -1, minute: i }));

  it("more rows than the limit: truncated, NO movements, and nothing past the row read is read", async () => {
    install(seed({ rows: rows(4) }));
    const reply = await readOrderExplain(db as any, { user: MEMBER, orderId: ORDER, now: NOW }, { rowLimit: 3 });
    expect(reply).toEqual({ scope: "ok", generatedAt: NOW.toISOString(), orderId: ORDER, truncated: true, movements: [] });
    expect(db.$queryRaw.mock.calls[0][0].values[db.$queryRaw.mock.calls[0][0].values.length - 1]).toBe(4);
    expect(db.auditLog.findMany).not.toHaveBeenCalled();
    expect(db.orderAttributionAttempt.findMany).not.toHaveBeenCalled();
    expect(db.user.findMany).not.toHaveBeenCalled();
    expect(db.product.findMany).not.toHaveBeenCalled();
  });

  it("exactly the limit: every movement, not truncated", async () => {
    install(seed({ rows: rows(3) }));
    const reply = await readOrderExplain(db as any, { user: MEMBER, orderId: ORDER, now: NOW }, { rowLimit: 3 });
    expect(reply.truncated).toBe(false);
    expect(reply.movements.map((m) => m.batchId)).toEqual(["b0", "b1", "b2"]);
  });

  it("the route never passes a limit: it reads EXPLAIN_ROW_LIMIT + 1 rows", async () => {
    install(seed({ rows: rows(2) }));
    const res = await get();
    expect(res.body.truncated).toBe(false);
    const values = db.$queryRaw.mock.calls[0][0].values;
    expect(values[values.length - 1]).toBe(EXPLAIN_ROW_LIMIT + 1);
  });

  it("a truncated reply's shape is the builder's", async () => {
    install(seed({ rows: rows(2) }));
    const reply = await readOrderExplain(db as any, { user: MEMBER, orderId: ORDER, now: NOW }, { rowLimit: 1 });
    expect(reply).toEqual(makeTruncatedExplainReply({ generatedAt: NOW.toISOString(), orderId: ORDER }));
  });

  it.each([0, -1, 2.5])("a row limit of %p is a 503, never a read", async (rowLimit) => {
    install(seed({ rows: rows(2) }));
    await expect(
      readOrderExplain(db as any, { user: MEMBER, orderId: ORDER, now: NOW }, { rowLimit }),
    ).rejects.toMatchObject({ statusCode: 503, code: EXPLAIN_ERROR_CODES.unavailable });
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// PII (B-8, B-10, R2-14(c), FV-10)
// ---------------------------------------------------------------------------

describe("PII: every level's key set is the seam's exact allowlist, and no secret leaves (B-8)", () => {
  function piiSeed(): FakeDb {
    return seed({
      rows: [
        { batchId: "b-fulfil", productId: 1, delta: -2, logType: "SALE", userId: 5, minute: 0 },
        { batchId: "b-manual", productId: 2, delta: -1, logType: "ADJUSTMENT", userId: 7, minute: 1 },
        { batchId: "b-cart", productId: 3, delta: -1, logType: "SALE", userId: 1, minute: 2 },
        { batchId: "b-cart", productId: 3, delta: 1, logType: "CORRECTION", userId: 1, minute: 3 },
        { batchId: "b-gone", productId: 4, delta: -1, logType: "ADJUSTMENT", userId: 99, minute: 4 },
        { batchId: null, productId: 5, delta: 2, logType: "CORRECTION", userId: null, minute: 5 },
      ],
      audit: [
        { batchId: "b-fulfil", actionType: "EXTERNAL_ORDER_FULFILLMENT" },
        { batchId: "b-fulfil", actionType: "EXTERNAL_ORDER_PARTIAL_FULFILLMENT" },
      ],
      attempts: [
        { batchId: "b-manual", source: "manual" },
        { batchId: "b-cart", source: "live-deduct" },
        { batchId: "b-fulfil", source: "fulfillment" },
      ],
    });
  }

  function expectShape(body: any): void {
    expect(sortedKeys(body)).toEqual(sorted(EXPLAIN_REPLY_KEYS));
    expect(body.movements.length).toBeGreaterThan(0);
    for (const movement of body.movements) {
      expect(sortedKeys(movement)).toEqual(sorted(EXPLAIN_MOVEMENT_KEYS));
      if (movement.movedBy !== null) expect(sortedKeys(movement.movedBy)).toEqual(sorted(EXPLAIN_MOVED_BY_KEYS));
      expect(movement.products.length).toBeGreaterThan(0);
      for (const product of movement.products) expect(sortedKeys(product)).toEqual(sorted(EXPLAIN_PRODUCT_KEYS));
    }
  }

  function expectNoSecrets(body: unknown): void {
    expect(() => assertNoPiiKeys(body)).not.toThrow();
    expect(forbiddenKeyPaths(body)).toEqual([]);
    const text = JSON.stringify(body);
    for (const marker of SECRET_MARKERS) expect(text).not.toContain(marker);
  }

  beforeEach(() => {
    install(piiSeed());
  });

  it.each([
    ["a member", MEMBER, `?orderId=${ORDER}`],
    ["an admin", ADMIN, `?orderId=${ORDER}`],
    ["a member, by a differently-cased id", MEMBER, `?orderId=${ORDER.toUpperCase()}`],
  ])("%s: the exact keys at every level, no forbidden key, no secret marker", async (_label, user, query) => {
    signIn(user);
    const { status, body } = await get(query);
    expect(status).toBe(200);
    expectShape(body);
    expectNoSecrets(body);
    // Both shapes of `movedBy` were exercised.
    expect(body.movements.some((m: any) => m.movedBy === null)).toBe(true);
    expect(body.movements.some((m: any) => m.movedBy !== null)).toBe(true);
  });

  it("the reply is what the rich fixture says, path by path", async () => {
    const { body } = await get();
    expect(body.movements.map((m: any) => [m.batchId, m.path, m.pathSource, m.movedBy, m.movedByUnavailable])).toEqual([
      ["b-fulfil", "fulfil", "recorded", { username: "packer-five" }, null],
      ["b-manual", "admin-linked", "recorded", { username: "packer-seven" }, null],
      ["b-cart", "cart", "recorded", { username: "admin-one" }, null],
      ["b-gone", "adjust", "derived", null, "not-recorded"],
      [null, "put-back", "derived", null, "not-recorded"],
    ]);
  });

  it("the fixtures really carry the PII the replies must not (the scan is not vacuous)", async () => {
    await get();
    const served = JSON.stringify([
      await db.externalOrder.findUnique.mock.results[0].value,
      await db.$queryRaw.mock.results[0].value,
      await db.auditLog.findMany.mock.results[0].value,
      await db.orderAttributionAttempt.findMany.mock.results[0].value,
      await db.user.findMany.mock.results[0].value,
      await db.product.findMany.mock.results[0].value,
    ]);
    for (const marker of SECRET_MARKERS.filter((m) => m !== CO_OTHER)) expect(served).toContain(marker);
    // ...and the forbidden walker trips on what was served (it is not vacuous either).
    const servedPaths = forbiddenKeyPaths(JSON.parse(served));
    for (const key of ["email", "sku", "total", "rawPayload", "details", "companyId", "customerName", "orderReference", "reason"]) {
      expect(servedPaths.some((p) => p.endsWith(`.${key}`))).toBe(true);
    }
  });

  it("the forbidden walker: each FV-10 key trips it, at any depth", () => {
    for (const key of Array.from(FORBIDDEN_KEYS)) {
      expect(forbiddenKeyPaths({ movements: [{ products: [{ [key]: 1 }] }] })).toEqual([`$.movements[0].products[0].${key}`]);
    }
    expect(FORBIDDEN_KEYS.size).toBe(14);
  });
});

// ---------------------------------------------------------------------------
// R2-1: the injected client, and no write (B-9)
// ---------------------------------------------------------------------------

describe("the injected client carries every read; the singleton is never touched (R2-1)", () => {
  function separateClient() {
    const wrap = (fn: Fn) => jest.fn(fn.getMockImplementation());
    const other: Record<string, any> = {
      externalOrder: { findUnique: wrap(db.externalOrder.findUnique) },
      userCompany: { findFirst: wrap(db.userCompany.findFirst) },
      auditLog: { findMany: wrap(db.auditLog.findMany) },
      orderAttributionAttempt: { findMany: wrap(db.orderAttributionAttempt.findMany) },
      user: { findMany: wrap(db.user.findMany) },
      product: { findMany: wrap(db.product.findMany) },
      $queryRaw: wrap(db.$queryRaw),
    };
    other.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(other));
    return other;
  }

  it("a member's read", async () => {
    install(
      seed({
        rows: [{ delta: -1 }, { batchId: null, delta: 1, logType: "CORRECTION" }],
        attempts: [{ source: "live-deduct" }],
      }),
    );
    const other = separateClient();
    const reply = await readOrderExplain(other as any, { user: MEMBER, orderId: ORDER, now: NOW });
    expect(reply.movements).toHaveLength(2);
    expect(db.$transaction).not.toHaveBeenCalled();
    for (const fn of READ_FNS()) expect(fn).not.toHaveBeenCalled();
    expect(other.$transaction).toHaveBeenCalledTimes(1);
    expect(other.userCompany.findFirst).toHaveBeenCalledTimes(1);
    expect(other.$queryRaw).toHaveBeenCalledTimes(1);
    expect(other.user.findMany).toHaveBeenCalledTimes(1);
  });
});

describe("write-free (B-9): the fake has read delegates only, so every 200 here read and nothing else", () => {
  it("the fake's surface is reads", () => {
    const READS = new Set(["findUnique", "findFirst", "findMany"]);
    const surface = prisma as unknown as Record<string, unknown>;
    for (const [name, delegate] of Object.entries(surface)) {
      if (name === "$queryRaw" || name === "$transaction") continue;
      for (const method of Object.keys(delegate as object)) expect(READS.has(method)).toBe(true);
    }
    expect(Object.keys(surface).sort()).toEqual(
      ["$queryRaw", "$transaction", "auditLog", "externalOrder", "orderAttributionAttempt", "product", "user", "userCompany"].sort(),
    );
  });

  it("a rich read answers 200 through those reads alone, once each", async () => {
    install(
      seed({
        rows: [
          { batchId: "b1", delta: -1 },
          { batchId: null, delta: 1, logType: "CORRECTION" },
        ],
        audit: [{ actionType: "EXTERNAL_ORDER_FULFILLMENT" }],
        attempts: [{ source: "manual" }],
      }),
    );
    const res = await get();
    expect(res.status).toBe(200);
    for (const fn of READ_FNS()) expect(fn).toHaveBeenCalledTimes(1);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// The shape guard (R2-13)
// ---------------------------------------------------------------------------

describe("isExplainReply and explainPathOf (R2-13)", () => {
  it("accepts the route's own replies and the builders'", async () => {
    install(
      seed({
        rows: [
          { batchId: "b1", delta: -1 },
          { batchId: null, delta: 1, logType: "CORRECTION", userId: null },
        ],
      }),
    );
    const { body } = await get();
    expect(isExplainReply(body)).toBe(true);
    expect(isExplainReply(makeExplainReply())).toBe(true);
    expect(isExplainReply(makeTruncatedExplainReply())).toBe(true);
    expect(isExplainReply(makeExplainReply({ movements: [] }))).toBe(true);
    expect(isExplainReply(makeExplainReply({ movements: [makeExplainMovement({ movedBy: null, batchId: null })] }))).toBe(true);
  });

  it("a missing `truncated` is accepted (and reads as false: only `true` is true)", () => {
    const reply: Record<string, unknown> = { ...makeExplainReply() };
    delete reply.truncated;
    expect(isExplainReply(reply)).toBe(true);
    expect((reply as { truncated?: boolean }).truncated === true).toBe(false);
  });

  it("an unknown path is accepted, and reads as 'unknown'", () => {
    const reply = makeExplainReply({ movements: [{ ...makeExplainMovement(), path: "teleported" as any }] });
    expect(isExplainReply(reply)).toBe(true);
    expect(explainPathOf("teleported")).toBe("unknown");
    expect(explainPathOf("__proto__")).toBe("unknown");
    for (const path of ["fulfil", "admin-linked", "cart", "adjust", "put-back", "unknown"] as const) {
      expect(explainPathOf(path)).toBe(path);
    }
  });

  it("unknown keys are ignored, at every level", () => {
    const reply = {
      ...makeExplainReply(),
      extra: 1,
      movements: [{ ...makeExplainMovement(), extra: 2, products: [{ ...makeExplainProduct(), extra: 3 }] }],
    };
    expect(isExplainReply(reply)).toBe(true);
  });

  it.each([
    ["null", null],
    ["an array", []],
    ["an error envelope", { error: "Details are unavailable right now.", code: "EXPLAIN_UNAVAILABLE" }],
    ["scope not ok", { ...makeExplainReply(), scope: "no-memberships" }],
    ["no generatedAt", { ...makeExplainReply(), generatedAt: undefined }],
    ["no orderId", { ...makeExplainReply(), orderId: undefined }],
    ["truncated not a boolean", { ...makeExplainReply(), truncated: "no" }],
    ["movements not an array", { ...makeExplainReply(), movements: {} }],
    ["a negative out", makeExplainReply({ movements: [makeExplainMovement({ products: [makeExplainProduct({ out: -1 })] })] })],
    ["a fractional back", makeExplainReply({ movements: [makeExplainMovement({ products: [makeExplainProduct({ back: 0.5 })] })] })],
    [
      "an unsafe integer",
      makeExplainReply({ movements: [makeExplainMovement({ products: [makeExplainProduct({ out: Number.MAX_SAFE_INTEGER + 1 })] })] }),
    ],
    ["a string productId", makeExplainReply({ movements: [makeExplainMovement({ products: [makeExplainProduct({ productId: "7" as any })] })] })],
    ["a product with no name", makeExplainReply({ movements: [makeExplainMovement({ products: [makeExplainProduct({ name: undefined as any })] })] })],
    ["products not an array", makeExplainReply({ movements: [makeExplainMovement({ products: null as any })] })],
    ["movedBy without a username", makeExplainReply({ movements: [makeExplainMovement({ movedBy: {} as any })] })],
    ["an unknown movedByUnavailable", makeExplainReply({ movements: [makeExplainMovement({ movedByUnavailable: "gone" as any })] })],
    ["an unknown pathSource", makeExplainReply({ movements: [makeExplainMovement({ pathSource: "guessed" as any })] })],
    ["a numeric batchId", makeExplainReply({ movements: [makeExplainMovement({ batchId: 7 as any })] })],
    ["no at", makeExplainReply({ movements: [makeExplainMovement({ at: undefined as any })] })],
    ["a path that is not a string", makeExplainReply({ movements: [makeExplainMovement({ path: 3 as any })] })],
  ])("rejects %s", (_label, value) => {
    expect(isExplainReply(value)).toBe(false);
  });
});
