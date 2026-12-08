/**
 * @jest-environment node
 *
 * Undo fulfilment M1a (plan 2026-12-07-undo-fulfilment REV 1.4: U-1, K-2,
 * K-5 as amended by UF-G1R-4, UF-G1-11, UF-OCR-10, UF-OCR-11) —
 * `GET /api/orders/[orderId]/undo-fulfilment`, end to end through the REAL
 * handler, the REAL `apiHandler`, the REAL read core and shared helper, the
 * REAL read budget and the REAL `batchEvidence` / `fulfillmentFact`. Only
 * `requireApproved`, `enforceRateLimit` (to read its scope and keep the
 * in-memory bucket out of the way) and `@/lib/prisma` are stubbed (the
 * `f3-workbench-explain.test.ts` style).
 *
 * THE PRISMA FAKE IS A CALL-RECORDING IN-MEMORY DATABASE WITH READ DELEGATES
 * ONLY: `findUnique`, `findFirst`, `findMany`, `$queryRaw` and `$transaction`.
 * A write would be a TypeError (a 503), so every 200 here is also a proof
 * that nothing wrote. The order read matches ids case-insensitively, as
 * MySQL's collation does. The row read checks it was sent exactly
 * `undoRowsSql`'s text and evaluates that SQL's meaning over the fake ledger.
 *
 * THE FAKE IGNORES `select` ON PURPOSE: every row it returns carries what no
 * reply may (the order's customer data, payload, total and company id; the
 * store's URL; the item's variantName, SKU and price; the audit row's details;
 * the product's SKU and prices). The PII cases compare every level's key set
 * to this file's exact allowlists, run `assertNoPiiKeys` and a forbidden-key
 * walker, and search the serialized body for every SECRET marker.
 */

jest.mock("@/lib/prisma", () => ({
  __esModule: true,
  default: {
    externalOrder: { findUnique: jest.fn() },
    userCompany: { findFirst: jest.fn() },
    externalOrderItem: { findMany: jest.fn() },
    auditLog: { findMany: jest.fn() },
    orderAttributionAttempt: { findMany: jest.fn() },
    product: { findMany: jest.fn() },
    location: { findMany: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  },
}));

jest.mock("@/lib/api-utils", () => {
  const actual = jest.requireActual("@/lib/api-utils");
  return { ...actual, requireApproved: jest.fn() };
});

jest.mock("@/lib/rateLimit", () => {
  const actual = jest.requireActual("@/lib/rateLimit");
  return { ...actual, enforceRateLimit: jest.fn() };
});

import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

import prisma from "@/lib/prisma";
import { requireApproved } from "@/lib/api-utils";
import { AppError } from "@/lib/error-handling";
import { RateLimitError, enforceRateLimit } from "@/lib/rateLimit";
import { assertNoPiiKeys } from "@/lib/reconciliation/pii";
import {
  UNDO_MEMBERSHIP_SELECT,
  UNDO_ORDER_SELECT,
  UNDO_ROW_LIMIT,
  readUndoFulfilment,
  undoRowsSql,
} from "@/lib/orders/undo-fulfilment";
import { READ_BUDGET_MS } from "@/lib/workbench/read-budget";
import { GET, dynamic } from "@/app/api/orders/[orderId]/undo-fulfilment/route";
import {
  UNDO_FULFILMENT_ERROR_CODES,
  isUndoFulfilmentReply,
  type UndoComponent,
  type UndoFulfilmentReply,
  type UndoLine,
  type UndoRefusedLine,
} from "@/types/undo-fulfilment";

// ---------------------------------------------------------------------------
// Exact key allowlists, checked against the seam types at compile time
// ---------------------------------------------------------------------------

/** Compiles only when the list names EVERY key of `T` and nothing else (the explain fixture's helper). */
function exactKeys<T>() {
  return <const K extends readonly (keyof T & string)[]>(
    keys: K & ([Exclude<keyof T, K[number]>] extends [never] ? unknown : { readonly missingKeys: Exclude<keyof T, K[number]> }),
  ): readonly string[] => Object.freeze([...keys]);
}

const REPLY_KEYS = exactKeys<UndoFulfilmentReply>()([
  "scope",
  "generatedAt",
  "orderId",
  "orderNumber",
  "storeName",
  "cancelled",
  "lines",
  "refused",
  "manualLeg",
] as const);
const LINE_KEYS = exactKeys<UndoLine>()([
  "itemId",
  "lineName",
  "productId",
  "productName",
  "components",
  "locationId",
  "locationName",
  "maxUnits",
  "isBundle",
] as const);
const COMPONENT_KEYS = exactKeys<UndoComponent>()(["productId", "productName", "units", "perBundle"] as const);
const REFUSED_KEYS = exactKeys<UndoRefusedLine>()(["itemId", "lineName", "reason"] as const);
const MANUAL_LEG_KEYS = exactKeys<NonNullable<UndoFulfilmentReply["manualLeg"]>>()(["units"] as const);

// ---------------------------------------------------------------------------
// The fake database
// ---------------------------------------------------------------------------

type Fn = jest.Mock;
const db = prisma as unknown as {
  externalOrder: { findUnique: Fn };
  userCompany: { findFirst: Fn };
  externalOrderItem: { findMany: Fn };
  auditLog: { findMany: Fn };
  orderAttributionAttempt: { findMany: Fn };
  product: { findMany: Fn };
  location: { findMany: Fn };
  $queryRaw: Fn;
  $transaction: Fn;
};

const NOW = new Date("2026-12-07T12:00:00.000Z");
const T0 = new Date("2026-12-05T09:00:00.000Z").getTime();

const CO_A = "CO-A-COMPANY-ID-SECRET";
const CO_OTHER = "CO-OTHER-COMPANY-ID-SECRET";
const ORDER = "ord1";
const L1 = 3;
const L2 = 4;

const MEMBER = { id: 5, isAdmin: false };
const ADMIN = { id: 1, isAdmin: true };
/** A member of another company only. */
const STRANGER = { id: 6, isAdmin: false };

/** Every value here is something no reply may carry. */
const ORDER_PII = {
  customerName: "CUSTOMER-NAME-SECRET",
  customerEmail: "customer-secret@example.invalid",
  rawPayload: { marker: "RAW-PAYLOAD-SECRET" },
  total: 999.99,
  externalOrderUrl: "https://store.invalid/ORDER-URL-SECRET",
};
const ITEM_PII = {
  variantName: "VARIANT-NAME-SECRET engraved for the customer",
  sku: "ITEM-SKU-SECRET",
  price: 31.41,
  externalItemId: "EXTERNAL-ITEM-SECRET",
};
const AUDIT_PII = {
  details: { marker: "AUDIT-DETAILS-SECRET", orderReference: "AUDIT-REFERENCE-SECRET" },
  entityId: "AUDIT-ENTITY-SECRET",
  action: "AUDIT-ACTION-SECRET",
};
const PRODUCT_PII = { sku: "PRODUCT-SKU-SECRET", costPrice: 77.77, retailPrice: 88.88 };
const SECRET_MARKERS = [
  "CUSTOMER-NAME-SECRET",
  "customer-secret",
  "RAW-PAYLOAD-SECRET",
  "999.99",
  "ORDER-URL-SECRET",
  "STORE-URL-SECRET",
  CO_A,
  CO_OTHER,
  "VARIANT-NAME-SECRET",
  "ITEM-SKU-SECRET",
  "31.41",
  "EXTERNAL-ITEM-SECRET",
  "AUDIT-DETAILS-SECRET",
  "AUDIT-REFERENCE-SECRET",
  "AUDIT-ENTITY-SECRET",
  "AUDIT-ACTION-SECRET",
  "PRODUCT-SKU-SECRET",
  "77.77",
  "88.88",
  "SNAPSHOT-NAME-SECRET",
];

/** This file's forbidden keys, walked beside `assertNoPiiKeys`. */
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
  "variantName",
  "batchId",
  "notes",
]);

function forbiddenKeyPaths(value: unknown, path = "$"): string[] {
  if (Array.isArray(value)) return value.flatMap((entry, i) => forbiddenKeyPaths(entry, `${path}[${i}]`));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => [
    ...(FORBIDDEN_KEYS.has(key) ? [`${path}.${key}`] : []),
    ...forbiddenKeyPaths(child, `${path}.${key}`),
  ]);
}

type FakeOrder = {
  id: string;
  companyId: string;
  orderNumber: string;
  internalStatus: string;
  nativeStatus: string;
  integration: { name: string; storeUrl: string };
} & typeof ORDER_PII;
type FakeItem = {
  id: string;
  orderId: string;
  name: string;
  quantity: number;
  fulfilledQty: number;
  isMapped: boolean;
  productLinkId: string | null;
  bundleComponentSnapshot: unknown;
  productLink: { internalProductId: number | null; isBundle: boolean } | null;
} & typeof ITEM_PII;
type FakeRow = {
  id: number;
  orderRecordId: string;
  batchId: string | null;
  productId: number;
  locationId: number | null;
  delta: number;
  logType: string;
  changeTime: Date;
};
type FakeAudit = { id: number; batchId: string | null; actionType: string; entityType: string } & typeof AUDIT_PII;
type FakeAttempt = { id: number; batchId: string; evidence: string | null; attemptedAt: Date };

type FakeDb = {
  orders: FakeOrder[];
  memberships: Array<{ userId: number; companyId: string }>;
  items: FakeItem[];
  rows: FakeRow[];
  audit: FakeAudit[];
  attempts: FakeAttempt[];
  products: Array<{ id: number; name: string; deletedAt: Date | null } & typeof PRODUCT_PII>;
  locations: Array<{ id: number; name: string }>;
};

/**
 * The rich order: a single line fulfilled at L1 (undoable), a bundle at L1
 * (undoable), an unmapped line, a line split across L1/L2, a line at 0
 * (nowhere), and a manual leg of 4 units with one batch reverse of 1.
 *
 * The unmapped line c's fulfil units (3 of product 4) sit on a product no line
 * expects. Line c is REFUSED, so the counted manual leg stands (FR1-3, the
 * narrow rule); the pruned-line case is its own wire pin below.
 *
 * Its fulfil events are `ORDER` events whose `entityId` is the audit PII
 * marker, so the completeness read (FR1-2, by entity) finds none of them; the
 * completeness verdict on the wire is its own case below.
 */
function seed(order: Partial<FakeOrder> = {}): FakeDb {
  let rowId = 100;
  let auditId = 500;
  let attemptId = 700;
  let minute = 0;
  const data: FakeDb = {
    orders: [
      {
        id: ORDER,
        companyId: CO_A,
        orderNumber: "1041",
        internalStatus: "processing",
        nativeStatus: "processing",
        integration: { name: "Awake", storeUrl: "https://STORE-URL-SECRET.invalid" },
        ...ORDER_PII,
        ...order,
      },
    ],
    memberships: [
      { userId: MEMBER.id, companyId: CO_A },
      { userId: STRANGER.id, companyId: CO_OTHER },
    ],
    items: [],
    rows: [],
    audit: [],
    attempts: [],
    products: Array.from({ length: 9 }, (_, i) => ({ id: i + 1, name: `Product ${i + 1}`, deletedAt: null, ...PRODUCT_PII })),
    locations: [
      { id: L1, name: "Main" },
      { id: L2, name: "Overflow" },
    ],
  };
  const item = (id: string, fulfilledQty: number, link: FakeItem["productLink"], snapshot: unknown = null) =>
    data.items.push({
      id,
      orderId: ORDER,
      name: `Line ${id}`,
      quantity: Math.max(fulfilledQty, 1),
      fulfilledQty,
      isMapped: link !== null,
      productLinkId: link === null ? null : `link-${id}`,
      bundleComponentSnapshot: snapshot,
      productLink: link,
      ...ITEM_PII,
    });
  const at = () => new Date(T0 + ++minute * 60_000);
  const rows = (batchId: string | null, logType: string, takes: Array<[number, number, number]>, sign: 1 | -1) => {
    const changeTime = at();
    for (const [productId, locationId, units] of takes) {
      data.rows.push({ id: rowId++, orderRecordId: ORDER, batchId, productId, locationId, delta: sign * units, logType, changeTime });
    }
  };
  const fulfil = (batchId: string, takes: Array<[number, number, number]>) => {
    rows(batchId, "SALE", takes, -1);
    data.audit.push({ id: auditId++, batchId, actionType: "EXTERNAL_ORDER_FULFILLMENT", entityType: "ORDER", ...AUDIT_PII });
    data.attempts.push({ id: attemptId++, batchId, evidence: "fulfillment", attemptedAt: at() });
  };

  item("a", 2, { internalProductId: 1, isBundle: false });
  item("b", 1, { internalProductId: null, isBundle: true }, [
    { internalProductId: 5, internalProductName: "SNAPSHOT-NAME-SECRET", quantity: 1, sortOrder: 0 },
    { internalProductId: 6, internalProductName: "SNAPSHOT-NAME-SECRET", quantity: 2, sortOrder: 1 },
  ]);
  item("c", 3, null);
  item("d", 2, { internalProductId: 2, isBundle: false });
  item("e", 0, { internalProductId: 3, isBundle: false });
  fulfil("f1", [
    [1, L1, 2],
    [5, L1, 1],
    [6, L1, 2],
    [4, L1, 3],
    [2, L1, 1],
  ]);
  fulfil("f2", [[2, L2, 1]]);
  // The manual leg: a workbench SALE of 3 of product 1 and an Adjust of 2 of product 7, one unit of it put back.
  rows("m1", "SALE", [[1, L1, 3]], -1);
  data.attempts.push({ id: attemptId++, batchId: "m1", evidence: "selected", attemptedAt: at() });
  rows("m2", "ADJUSTMENT", [[7, L2, 2]], -1);
  rows("r1", "CORRECTION", [[7, L2, 1]], 1);
  data.audit.push({ id: auditId++, batchId: "r1", actionType: "INVENTORY_BATCH_REVERSE", entityType: "INVENTORY", ...AUDIT_PII });
  return data;
}


const ROWS_SQL_TEXT = undoRowsSql("x", 1).sql;
const isPopulation = (row: FakeRow) =>
  (row.logType === "SALE" || row.logType === "ADJUSTMENT") && row.delta < 0 && row.batchId !== null;
const isPositiveCorrection = (row: FakeRow) => row.logType === "CORRECTION" && row.delta > 0;

function install(data: FakeDb): void {
  db.externalOrder.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
    const order = data.orders.find((o) => o.id.toLowerCase() === where.id.toLowerCase());
    return order === undefined ? null : { ...order, integration: { ...order.integration } };
  });
  db.userCompany.findFirst.mockImplementation(async ({ where }: { where: { userId: number; companyId: string } }) =>
    data.memberships.some((m) => m.userId === where.userId && m.companyId === where.companyId)
      ? { userId: where.userId, companyId: where.companyId }
      : null,
  );
  db.externalOrderItem.findMany.mockImplementation(
    async ({ where }: { where: { orderId: string; fulfilledQty: { gt: number } } }) =>
      data.items
        .filter((i) => i.orderId === where.orderId && i.fulfilledQty > where.fulfilledQty.gt)
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map((i) => ({ ...i })),
  );
  db.$queryRaw.mockImplementation(async (sql: Prisma.Sql) => {
    if (sql.sql !== ROWS_SQL_TEXT) throw new Error("fake $queryRaw: not the undo row SQL");
    const orderId = sql.values[0];
    const limit = sql.values[sql.values.length - 1] as number;
    return data.rows
      .filter((row) => row.orderRecordId === orderId && (isPopulation(row) || isPositiveCorrection(row)))
      .sort((a, b) => a.changeTime.getTime() - b.changeTime.getTime() || a.id - b.id)
      .slice(0, limit)
      .map((row) => ({ ...row }));
  });
  // Two reads: the batches' evidence (by batch id) and the completeness read (by entity, FR1-2).
  db.auditLog.findMany.mockImplementation(
    async ({
      where,
      take,
    }: {
      where: { batchId?: { in: string[] }; entityType?: string; entityId?: string; actionType: { in: string[] } };
      take?: number;
    }) =>
      data.audit
        .filter(
          (row) =>
            (where.batchId === undefined || (row.batchId !== null && where.batchId.in.includes(row.batchId))) &&
            (where.entityType === undefined || (row.entityType === where.entityType && row.entityId === where.entityId)) &&
            where.actionType.in.includes(row.actionType),
        )
        .sort((a, b) => a.id - b.id)
        .slice(0, take)
        .map((row) => ({ ...row })),
  );
  db.orderAttributionAttempt.findMany.mockImplementation(async ({ where }: { where: { batchId: { in: string[] } } }) =>
    data.attempts
      .filter((row) => where.batchId.in.includes(row.batchId))
      .sort((a, b) => b.attemptedAt.getTime() - a.attemptedAt.getTime() || b.id - a.id)
      .map((row) => ({ ...row })),
  );
  db.product.findMany.mockImplementation(async ({ where }: { where: { id: { in: number[] } } }) =>
    data.products.filter((p) => where.id.in.includes(p.id)).map((p) => ({ ...p })),
  );
  db.location.findMany.mockImplementation(async ({ where }: { where: { id: { in: number[] } } }) =>
    data.locations.filter((l) => where.id.in.includes(l.id)).map((l) => ({ ...l })),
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

async function get(orderId: string = ORDER): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await GET(
    new NextRequest(`http://localhost/api/orders/${encodeURIComponent(orderId)}/undo-fulfilment`, { method: "GET" }),
    { params: { orderId } },
  );
  return { status: response.status, body: await response.json(), headers: response.headers };
}

const sorted = (keys: readonly string[]) => [...keys].sort();

const SCOPE_FNS = () => [db.externalOrder.findUnique, db.userCompany.findFirst];
const DERIVATION_FNS = () => [
  db.externalOrderItem.findMany,
  db.$queryRaw,
  db.auditLog.findMany,
  db.orderAttributionAttempt.findMany,
  db.product.findMany,
  db.location.findMany,
];
const READ_FNS = () => [...SCOPE_FNS(), ...DERIVATION_FNS()];

const RATE_HEADERS = { "X-RateLimit-Limit": "30", "X-RateLimit-Remaining": "29" };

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
  (enforceRateLimit as jest.Mock).mockReturnValue(RATE_HEADERS);
  signIn(MEMBER);
  install(seed());
});

afterEach(() => {
  jest.useRealTimers();
  consoleError.mockRestore();
});

const errorLines = () => consoleError.mock.calls.map((args) => args.map((a: unknown) => String(a)).join(" "));

// ---------------------------------------------------------------------------
// The route: guards, params, rate limit
// ---------------------------------------------------------------------------

describe("the route", () => {
  it("is force-dynamic", () => {
    expect(dynamic).toBe("force-dynamic");
  });

  it.each([
    [401, "UNAUTHORIZED", "Authentication required"],
    [403, "FORBIDDEN", "Account pending approval"],
  ])("a %i from requireApproved passes through, and nothing is read or rate-limited", async (status, code, message) => {
    (requireApproved as jest.Mock).mockRejectedValue(new AppError(message, code, status));
    const res = await get();
    expect(res.status).toBe(status);
    expect(res.body).toEqual({ error: message, code });
    expect(enforceRateLimit).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
    for (const fn of READ_FNS()) expect(fn).not.toHaveBeenCalled();
  });

  it("its OWN rate-limit bucket, per user, at the default limit; the headers ride on the reply (UF-G1-11)", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(enforceRateLimit).toHaveBeenCalledTimes(1);
    const [request, scope, options] = (enforceRateLimit as jest.Mock).mock.calls[0];
    expect(request).toBeInstanceOf(NextRequest);
    expect(scope).toBe("orders:undo-fulfilment-read");
    expect(options).toEqual({ identifier: String(MEMBER.id) });
    expect(res.headers.get("X-RateLimit-Limit")).toBe("30");
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("29");
  });

  it("over the limit is a 429 RATE_LIMITED, and nothing is read", async () => {
    (enforceRateLimit as jest.Mock).mockImplementation(() => {
      throw new RateLimitError(30, 0, NOW.getTime() + 60_000);
    });
    const res = await get();
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("RATE_LIMITED");
    expect(db.$transaction).not.toHaveBeenCalled();
    for (const fn of READ_FNS()) expect(fn).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty id", ""],
    ["a 192-character id", "o".repeat(192)],
  ])("%s is a 400 VALIDATION_ERROR before any read, and the message never repeats the input", async (_label, orderId) => {
    const res = await get(orderId);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(UNDO_FULFILMENT_ERROR_CODES.validation);
    expect(res.body.error).not.toContain("ooooo");
    expect(db.$transaction).not.toHaveBeenCalled();
    for (const fn of READ_FNS()) expect(fn).not.toHaveBeenCalled();
  });

  it("a 191-character id is accepted (a 404, not a 400)", async () => {
    const res = await get("o".repeat(191));
    expect(res.status).toBe(404);
  });

  it("the core is handed the singleton, the id, the user and today's clock", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.generatedAt).toBe(NOW.toISOString());
    expect(db.externalOrder.findUnique).toHaveBeenCalledWith({ where: { id: ORDER }, select: UNDO_ORDER_SELECT });
  });
});

// ---------------------------------------------------------------------------
// The scope (K-2)
// ---------------------------------------------------------------------------

describe("scope, before any other read (K-2: any approved member)", () => {
  const NOT_FOUND = { error: "Order not found", code: "NOT_FOUND" };

  it("a non-admin MEMBER gets 200: the order, then the membership on its company, then the derivation", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(db.userCompany.findFirst).toHaveBeenCalledTimes(1);
    expect(db.userCompany.findFirst).toHaveBeenCalledWith({
      where: { userId: MEMBER.id, companyId: CO_A },
      select: UNDO_MEMBERSHIP_SELECT,
    });
    expect(db.externalOrder.findUnique.mock.invocationCallOrder[0]).toBeLessThan(
      db.userCompany.findFirst.mock.invocationCallOrder[0],
    );
    for (const fn of DERIVATION_FNS()) {
      expect(db.userCompany.findFirst.mock.invocationCallOrder[0]).toBeLessThan(fn.mock.invocationCallOrder[0]);
    }
  });

  it("a NON-MEMBER gets the same 404 as a missing order, and nothing past the scope is read", async () => {
    const missing = await get("nope");
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual(NOT_FOUND);
    expect(db.userCompany.findFirst).not.toHaveBeenCalled();
    for (const fn of DERIVATION_FNS()) expect(fn).not.toHaveBeenCalled();

    jest.clearAllMocks();
    (enforceRateLimit as jest.Mock).mockReturnValue(RATE_HEADERS);
    install(seed());
    signIn(STRANGER);
    const foreign = await get();
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(db.userCompany.findFirst).toHaveBeenCalledWith({
      where: { userId: STRANGER.id, companyId: CO_A },
      select: UNDO_MEMBERSHIP_SELECT,
    });
    for (const fn of DERIVATION_FNS()) expect(fn).not.toHaveBeenCalled();
  });

  it("a 404 never reflects the input", async () => {
    const res = await get("TYPED-INPUT-MARKER");
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain("TYPED-INPUT-MARKER");
  });

  it("an ADMIN who is not a member reads the order, and no membership is read", async () => {
    signIn(ADMIN);
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.orderId).toBe(ORDER);
    expect(db.userCompany.findFirst).not.toHaveBeenCalled();
  });

  it("an admin still gets the 404 for a missing order", async () => {
    signIn(ADMIN);
    const res = await get("nope");
    expect(res.status).toBe(404);
    expect(res.body).toEqual(NOT_FOUND);
  });

  it("a differently-cased id answers with the CANONICAL id, and every read after the scope uses it", async () => {
    const res = await get(ORDER.toUpperCase());
    expect(res.status).toBe(200);
    expect(res.body.orderId).toBe(ORDER);
    expect(db.externalOrderItem.findMany.mock.calls[0][0].where.orderId).toBe(ORDER);
    expect(db.$queryRaw.mock.calls[0][0].values[0]).toBe(ORDER);
    // FR1-2: the completeness read names the order by the canonical id.
    expect(db.auditLog.findMany.mock.calls[1][0].where).toMatchObject({ entityType: "ORDER", entityId: ORDER });
  });
});

// ---------------------------------------------------------------------------
// Cancelled (K-5 as amended by UF-G1R-4)
// ---------------------------------------------------------------------------

describe("a cancelled order derives nothing (K-5, UF-G1R-4)", () => {
  it.each([
    ["internal cancelled", { internalStatus: "cancelled", nativeStatus: "processing" }],
    ["native cancelled over internal paid", { internalStatus: "processing", nativeStatus: "cancelled" }],
    ["native refunded over internal paid", { internalStatus: "processing", nativeStatus: "refunded" }],
    ["native trash over internal fulfilled", { internalStatus: "fulfilled", nativeStatus: "trash" }],
    ["native Cancelled, any case", { internalStatus: "processing", nativeStatus: "Cancelled" }],
  ])("%s: cancelled true, no lines, no refusals, no manual leg, and no derivation read", async (_label, status) => {
    install(seed(status));
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      scope: "ok",
      generatedAt: NOW.toISOString(),
      orderId: ORDER,
      orderNumber: "1041",
      storeName: "Awake",
      cancelled: true,
      lines: [],
      refused: [],
      manualLeg: null,
    });
    for (const fn of DERIVATION_FNS()) expect(fn).not.toHaveBeenCalled();
  });

  it.each([
    ["native completed", { internalStatus: "fulfilled", nativeStatus: "completed" }],
    ["native out-delivery", { internalStatus: "processing", nativeStatus: "out-delivery" }],
    ["native on-hold (unpaid is not cancelled)", { internalStatus: "pending", nativeStatus: "on-hold" }],
  ])("%s is not cancelled: it derives", async (_label, status) => {
    install(seed(status));
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.cancelled).toBe(false);
    expect(res.body.lines.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// The reply
// ---------------------------------------------------------------------------

describe("the reply", () => {
  it("the rich order end to end: undoable lines with ONE location each, refusals by class, the manual leg", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      scope: "ok",
      generatedAt: NOW.toISOString(),
      orderId: ORDER,
      orderNumber: "1041",
      storeName: "Awake",
      cancelled: false,
      lines: [
        {
          itemId: "a",
          lineName: "Line a",
          productId: 1,
          productName: "Product 1",
          components: null,
          locationId: L1,
          locationName: "Main",
          maxUnits: 2,
          isBundle: false,
        },
        {
          itemId: "b",
          lineName: "Line b",
          productId: null,
          productName: null,
          components: [
            { productId: 5, productName: "Product 5", units: 1, perBundle: 1 },
            { productId: 6, productName: "Product 6", units: 2, perBundle: 2 },
          ],
          locationId: L1,
          locationName: "Main",
          maxUnits: 1,
          isBundle: true,
        },
      ],
      refused: [
        { itemId: "c", lineName: "Line c", reason: "unmapped" },
        { itemId: "d", lineName: "Line d", reason: "split-location" },
      ],
      // The workbench SALE (3, never counted as fulfilled) + the Adjust (2) less its reverse (1).
      manualLeg: { units: 4 },
    });
    expect(isUndoFulfilmentReply(res.body)).toBe(true);
  });

  it("ONE transaction: maxWait 1000, REPEATABLE READ, a timeout of the budget left; every read inside it, in order, once", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    const [, options] = db.$transaction.mock.calls[0];
    expect(options).toEqual({
      maxWait: 1000,
      timeout: expect.any(Number),
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
    expect(options.timeout).toBeGreaterThanOrEqual(500);
    expect(options.timeout).toBeLessThanOrEqual(READ_BUDGET_MS);
    // Every read once, the audit table twice (FR1-2): the evidence, then the completeness read.
    for (const fn of READ_FNS()) expect(fn).toHaveBeenCalledTimes(fn === db.auditLog.findMany ? 2 : 1);
    const order = [
      db.externalOrder.findUnique.mock.invocationCallOrder[0],
      db.userCompany.findFirst.mock.invocationCallOrder[0],
      db.externalOrderItem.findMany.mock.invocationCallOrder[0],
      db.$queryRaw.mock.invocationCallOrder[0],
      db.auditLog.findMany.mock.invocationCallOrder[0],
      db.orderAttributionAttempt.findMany.mock.invocationCallOrder[0],
      db.auditLog.findMany.mock.invocationCallOrder[1],
      db.product.findMany.mock.invocationCallOrder[0],
      db.location.findMany.mock.invocationCallOrder[0],
    ];
    expect(db.$transaction.mock.invocationCallOrder[0]).toBeLessThan(order[0]);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("the key set is EXACT at every level: no extra key anywhere, no customer, SKU, price or variantName", async () => {
    const res = await get();
    const body = res.body;
    expect(sorted(Object.keys(body))).toEqual(sorted(REPLY_KEYS));
    expect(body.lines.length).toBeGreaterThan(0);
    for (const line of body.lines) {
      expect(sorted(Object.keys(line))).toEqual(sorted(LINE_KEYS));
      for (const component of line.components ?? []) expect(sorted(Object.keys(component))).toEqual(sorted(COMPONENT_KEYS));
    }
    expect(body.lines.some((line: UndoLine) => line.components !== null)).toBe(true);
    expect(body.refused.length).toBeGreaterThan(0);
    for (const refused of body.refused) expect(sorted(Object.keys(refused))).toEqual(sorted(REFUSED_KEYS));
    expect(sorted(Object.keys(body.manualLeg))).toEqual(sorted(MANUAL_LEG_KEYS));

    expect(() => assertNoPiiKeys(body)).not.toThrow();
    expect(forbiddenKeyPaths(body)).toEqual([]);
    const text = JSON.stringify(body);
    for (const marker of SECRET_MARKERS) expect(text).not.toContain(marker);
  });

  it("the cancelled reply's key set is exact too", async () => {
    install(seed({ internalStatus: "cancelled" }));
    const res = await get();
    expect(sorted(Object.keys(res.body))).toEqual(sorted(REPLY_KEYS));
    expect(isUndoFulfilmentReply(res.body)).toBe(true);
  });

  it("FR1-6 on the wire: a bundle line's components carry perBundle; units = maxUnits x perBundle", async () => {
    const data = seed();
    data.items.find((i) => i.id === "b")!.fulfilledQty = 2;
    for (const row of data.rows) if (row.batchId === "f1" && (row.productId === 5 || row.productId === 6)) row.delta *= 2;
    install(data);
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.lines.find((line: UndoLine) => line.itemId === "b")).toMatchObject({
      maxUnits: 2,
      components: [
        { productId: 5, productName: "Product 5", units: 2, perBundle: 1 },
        { productId: 6, productName: "Product 6", units: 4, perBundle: 2 },
      ],
    });
    expect(isUndoFulfilmentReply(res.body)).toBe(true);
  });

  it("FR1-3 on the wire: lines c and d pruned by the store sync, nothing refused — their fulfil units on products no line expects make the manual leg unknown; the lines stand", async () => {
    const data = seed();
    // The sync deleted the two lines; their stamped fulfil rows (products 4 and 2) stay in the ledger.
    data.items = data.items.filter((i) => i.id !== "c" && i.id !== "d");
    install(data);
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.refused).toEqual([]);
    expect(res.body.lines.map((line: UndoLine) => line.itemId)).toEqual(["a", "b"]);
    expect(res.body.manualLeg).toBeNull();
    expect(isUndoFulfilmentReply(res.body)).toBe(true);
  });

  it("FR1-2 on the wire: an ORDER fulfil event whose batch is not in the stamped ledger refuses EVERY fulfilled line untraceable; the manual leg as computed", async () => {
    const data = seed();
    data.audit.push({
      id: 900,
      batchId: "f-before-stamping",
      actionType: "EXTERNAL_ORDER_FULFILLMENT",
      entityType: "ORDER",
      ...AUDIT_PII,
      entityId: ORDER,
    });
    install(data);
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual([]);
    expect(res.body.refused).toEqual(
      ["a", "b", "c", "d"].map((itemId) => ({ itemId, lineName: `Line ${itemId}`, reason: "untraceable" })),
    );
    expect(res.body.manualLeg).toEqual({ units: 4 });
    expect(db.product.findMany).not.toHaveBeenCalled();
    expect(db.location.findMany).not.toHaveBeenCalled();
    expect(isUndoFulfilmentReply(res.body)).toBe(true);
  });

  it("more than the row limit (the suites' own limit): every fulfilled line too-large, no lines, no manual leg", async () => {
    const reply = await readUndoFulfilment(
      prisma as never,
      { orderId: ORDER, user: MEMBER, now: NOW },
      { rowLimit: 3 },
    );
    expect(reply.lines).toEqual([]);
    expect(reply.manualLeg).toBeNull();
    expect(reply.refused).toEqual(
      ["a", "b", "c", "d"].map((itemId) => ({ itemId, lineName: `Line ${itemId}`, reason: "too-large" })),
    );
    expect(db.$queryRaw.mock.calls[0][0].values.at(-1)).toBe(4);
    expect(UNDO_ROW_LIMIT).toBe(1000);
  });
});

// ---------------------------------------------------------------------------
// The errors (mirrors explain's mapping)
// ---------------------------------------------------------------------------

describe("unavailable: 503 UNDO_READ_UNAVAILABLE, never an empty or partial reply", () => {
  const UNAVAILABLE = { error: "Undo details are unavailable right now.", code: "UNDO_READ_UNAVAILABLE" };

  it("a thrown Prisma read: 503, and the log names only its code", async () => {
    db.$queryRaw.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Transaction API error: SELECT SECRET-SQL-TEXT", {
        code: "P2028",
        clientVersion: "6.18.0",
      }),
    );
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.body).toEqual(UNAVAILABLE);
    expect(errorLines()).toContain("[undo-fulfilment] unavailable (P2028)");
    expect(errorLines().join("\n")).not.toContain("SECRET-SQL-TEXT");
  });

  it.each([
    ["the item read", () => db.externalOrderItem.findMany],
    ["the audit read", () => db.auditLog.findMany],
    ["the attempt read", () => db.orderAttributionAttempt.findMany],
    ["the product read", () => db.product.findMany],
    ["the location read", () => db.location.findMany],
  ])("%s throwing a non-AppError: 503, logged by name", async (_label, fn) => {
    fn().mockRejectedValue(new RangeError("SECRET-RANGE-DETAIL"));
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.body).toEqual(UNAVAILABLE);
    expect(errorLines()).toContain("[undo-fulfilment] unavailable (RangeError)");
    expect(errorLines().join("\n")).not.toContain("SECRET-RANGE-DETAIL");
  });

  it("the budget: a hung statement answers 503 at 3 s (fake timers), and the timer is cleared on success", async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate"] });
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
    expect(errorLines()).toContain("[undo-fulfilment] unavailable (QueueBudgetExceeded)");

    install(seed());
    const ok = await get();
    expect(ok.status).toBe(200);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("an AppError inside the budget passes through unchanged (the 404 is not a 503)", async () => {
    const res = await get("nope");
    expect(res.status).toBe(404);
    expect(errorLines().join("\n")).not.toContain("[undo-fulfilment]");
  });
});

// ---------------------------------------------------------------------------
// The shape guard (UF-OCR-10)
// ---------------------------------------------------------------------------

describe("isUndoFulfilmentReply", () => {
  const good = (): any => ({
    scope: "ok",
    generatedAt: NOW.toISOString(),
    orderId: ORDER,
    orderNumber: "1041",
    storeName: "Awake",
    cancelled: false,
    lines: [
      {
        itemId: "a",
        lineName: "Line a",
        productId: 1,
        productName: "Product 1",
        components: null,
        locationId: 3,
        locationName: "Main",
        maxUnits: 2,
        isBundle: false,
      },
      {
        itemId: "b",
        lineName: "Line b",
        productId: null,
        productName: null,
        components: [{ productId: 5, productName: "Product 5", units: 1, perBundle: 1 }],
        locationId: 3,
        locationName: "Main",
        maxUnits: 1,
        isBundle: true,
      },
    ],
    refused: [{ itemId: "c", lineName: "Line c", reason: "unmapped" }],
    manualLeg: { units: 0 },
  });

  it("accepts a reply, a null manual leg, and ignores unknown keys", () => {
    expect(isUndoFulfilmentReply(good())).toBe(true);
    expect(isUndoFulfilmentReply({ ...good(), manualLeg: null })).toBe(true);
    expect(isUndoFulfilmentReply({ ...good(), newerKey: 1 })).toBe(true);
  });

  it.each([
    ["an error envelope", () => ({ error: "Order not found", code: "NOT_FOUND" })],
    ["null", () => null],
    ["an array", () => []],
    ["a missing scope", () => ({ ...good(), scope: undefined })],
    ["a missing manualLeg", () => ({ ...good(), manualLeg: undefined })],
    ["an unknown refusal reason (fail closed)", () => ({ ...good(), refused: [{ itemId: "c", lineName: "c", reason: "newer" }] })],
    ["a negative manual leg", () => ({ ...good(), manualLeg: { units: -1 } })],
    ["a zero maxUnits", () => ({ ...good(), lines: [{ ...good().lines[0], maxUnits: 0 }] })],
    ["a bundle with a productId", () => ({ ...good(), lines: [{ ...good().lines[1], productId: 5 }] })],
    ["a bundle with no components", () => ({ ...good(), lines: [{ ...good().lines[1], components: [] }] })],
    ["a single line with components", () => ({ ...good(), lines: [{ ...good().lines[0], components: [] }] })],
    ...(
      [
        ["no perBundle", undefined],
        ["a zero perBundle", 0],
        ["a negative perBundle", -1],
        ["a fractional perBundle", 1.5],
        ["a string perBundle", "1"],
      ] as const
    ).map(([label, perBundle]): [string, () => any] => [
      `a bundle component with ${label} (FR1-6)`,
      () => ({
        ...good(),
        lines: [good().lines[0], { ...good().lines[1], components: [{ ...good().lines[1].components[0], perBundle }] }],
      }),
    ]),
    ["a non-boolean cancelled", () => ({ ...good(), cancelled: "no" })],
  ])("rejects %s", (_label, make) => {
    expect(isUndoFulfilmentReply(make())).toBe(false);
  });
});
