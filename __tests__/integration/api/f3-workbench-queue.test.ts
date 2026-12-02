/**
 * @jest-environment node
 *
 * Facelift F3 S1, plan M1-6 — `GET /api/workbench/queue`, end to end through
 * the REAL handler, the REAL `apiHandler`, the REAL queue core, the REAL items
 * reader, producer and matcher, and the REAL `orderDeductionState`. Only
 * `requireApproved` and `@/lib/prisma` are stubbed (the
 * `lane5-orders-stats-membership` style).
 *
 * THE PRISMA FAKE IS A CALL-RECORDING IN-MEMORY DATABASE. Every delegate is a
 * `jest.fn`, so the mocked call counts double as the statement count (OC-13),
 * and the `where` clauses are EVALUATED (a strict mini-evaluator that throws
 * on any operator it does not know), so the population and scope tests are
 * about rows, not only about the shape of an argument.
 *
 * THE FAKE IGNORES `select` ON PURPOSE (G2s-10). Every order row it returns
 * carries the payload, the customer's email, the total, the verbatim platform
 * status, the order URL, the store's URL and a credential-shaped field, and
 * every item carries its price, name, SKU and variant. A reply that spread a
 * database row would leak them; the PII cases compare every reply's key set,
 * at every level, to the seam's exact allowlist in all four modes, and search
 * the serialized body for every secret marker. The select itself is pinned
 * separately (`toEqual` the plan's allowlist, and passed by identity).
 *
 * The clock is faked (Date only, unless a case fakes the timers too), so the
 * route's `new Date()` is exactly NOW and the 7/90-day edges are exact.
 *
 * F3 S1R-a (plan A2, F6, F10/F11, skew (a)): the wire gains
 * `deduction.owedUnits`, `counts.unknown` and `definitions.unknown`; an
 * unknown row is never counted as partly but is still listed; the §15.2
 * definitions; and the `828b2fa` order guard (frozen in
 * `__tests__/fixtures/s1-guards-828b2fa.ts`) accepts every S1R order reply.
 *
 * F3 S1R-a1 (plan A1-1 to A1-5; spec §15.9): the route now ALWAYS passes the
 * real floor, `QUEUE_STARTS_AT` (2026-12-02). The suite's clock was
 * 2026-11-24, before the floor, which would empty every list; it moved to
 * 2027-03-15, more than 90 days after the floor, where the floor is inert by
 * A1-2 ("a floor older than 90 days changes nothing"), so every case written
 * before S1R-a1 still reads the classification alone, with the same
 * assertions. A guard case pins that inertness, and the floor's own cases move
 * the clock beside it (`jest.setSystemTime`).
 *
 * F3 S1R-a2 (plan A2-1 to A2-3, REV 2.1 FV-3, FV-4, FV-8; spec §15.10): the
 * `companies` param, its four verbatim 400s in their precedence, last-wins and
 * the fold; the core's intersection (never widening, no read keyed by a
 * requested id, admins bound the same), its belts, and the `companyFilter`
 * echo (null iff no filter or nothing matched; never normalised). The one
 * authorized edit to a case above: the no-memberships `toEqual` gains
 * `companyFilter: null`.
 *
 * F3 S1R-a2 FR1 (CR-5): the company id is never served in a ROW; a filtered
 * reply's echo carries the caller's own applied ids by design, so the PII
 * block gains filtered cases that scan the body with the echo nulled (the
 * CO_A marker kept) and pin the echo to the applied memberships.
 */

jest.mock("@/lib/prisma", () => ({
  __esModule: true,
  default: {
    userCompany: { findMany: jest.fn(), findFirst: jest.fn() },
    externalOrder: { findMany: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn() },
    externalOrderItem: { findMany: jest.fn() },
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
import { MAX_MATCH_ORDERS } from "@/lib/reconciliation/match-producer";
import {
  QUEUE_ALL_PAGE_SIZE,
  QUEUE_BUDGET_MS,
  QUEUE_CHUNK_SIZE,
  QUEUE_ROW_CEILING,
  WORKBENCH_QUEUE_SELECT,
  readWorkbenchQueue,
} from "@/lib/workbench/queue";
import { QUEUE_STARTS_AT } from "@/lib/workbench/order-status";
import { QUEUE_DEFINITIONS, QUEUE_STARTS_NOTE } from "@/lib/workbench/to-pack-copy";
import { GET } from "@/app/api/workbench/queue/route";
import { QUEUE_ERROR_CODES, isQueueOrderReply } from "@/types/workbench-queue";
import {
  FIXTURE_DEFINITIONS,
  QUEUE_ALL_REPLY_KEYS,
  QUEUE_ALL_ROW_KEYS,
  QUEUE_COMPANY_FILTER_KEYS,
  QUEUE_COUNTS_KEYS,
  QUEUE_DEDUCTION_KEYS,
  QUEUE_DEFINITIONS_KEYS,
  QUEUE_LIST_REPLY_KEYS,
  QUEUE_ORDER_REPLY_KEYS,
  QUEUE_ORDER_ROW_KEYS,
  QUEUE_ROW_KEYS,
  QUEUE_STORE_KEYS,
  makeA1ListReply,
  makeQueueListReply,
  makeQueueOrderReply,
  makeQueueRow,
  makeS1ListReply,
} from "../../fixtures/workbench-queue";
import { isListReply as s1IsListReply, isQueueOrderReply as s1IsQueueOrderReply } from "../../fixtures/s1-guards-828b2fa";
import { isListReply as a1IsListReply } from "../../fixtures/s1r-a1-guards-59bcac4";

// ---------------------------------------------------------------------------
// The fake database
// ---------------------------------------------------------------------------

type Fn = jest.Mock;
const db = prisma as unknown as {
  userCompany: { findMany: Fn; findFirst: Fn };
  externalOrder: { findMany: Fn; findUnique: Fn; findFirst: Fn };
  externalOrderItem: { findMany: Fn };
  product: { findMany: Fn };
  $queryRaw: Fn;
  $transaction: Fn;
};

// F3 S1R-a1, CHANGED from 2026-11-24T12:00:00.000Z: past the floor's 90 days,
// so the floor the route always passes is inert here (see the header).
const NOW = new Date("2027-03-15T12:00:00.000Z");
const DAY = 86_400_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const CO_A = "co-a";
const CO_B = "co-b";
const CO_OTHER = "co-other";
const INT_A = "int-a";
const INT_B = "int-b";
const INT_OTHER = "int-other";

const MEMBER = { id: 5, isAdmin: false };
const ADMIN = { id: 1, isAdmin: true };
const STRANGER = { id: 6, isAdmin: false };

/** Every value here is something no reply may carry. */
const ORDER_PII = {
  customerEmail: "ada-secret@example.invalid",
  rawPayload: { marker: "RAW-PAYLOAD-SECRET" },
  total: 999.99,
  platformStatusRaw: { marker: "PLATFORM-STATUS-SECRET" },
  externalOrderUrl: "https://store.invalid/ORDER-URL-SECRET",
  externalId: "EXTERNAL-ID-SECRET",
  financialStatus: "FINANCIAL-STATUS-SECRET",
  currency: "XTS",
  fulfilledBy: 4242,
};
const ITEM_PII = {
  name: "ITEM-NAME-SECRET",
  sku: "ITEM-SKU-SECRET",
  variantName: "ITEM-VARIANT-SECRET",
  price: 123.45,
  externalProductId: "EXT-PRODUCT-SECRET",
  externalItemId: "EXT-ITEM-SECRET",
};
const INTEGRATION_PII = {
  storeUrl: "https://STORE-URL-SECRET.invalid",
  platform: "PLATFORM-SECRET",
  encryptedWriteKey: "WRITE-KEY-SECRET",
};
const SECRET_MARKERS = [
  "ada-secret",
  "RAW-PAYLOAD-SECRET",
  "999.99",
  "PLATFORM-STATUS-SECRET",
  "ORDER-URL-SECRET",
  "EXTERNAL-ID-SECRET",
  "FINANCIAL-STATUS-SECRET",
  "XTS",
  "4242",
  "ITEM-NAME-SECRET",
  "ITEM-SKU-SECRET",
  "ITEM-VARIANT-SECRET",
  "123.45",
  "EXT-PRODUCT-SECRET",
  "EXT-ITEM-SECRET",
  "STORE-URL-SECRET",
  "PLATFORM-SECRET",
  "WRITE-KEY-SECRET",
  // The company id is selected for the membership check and never served in a
  // ROW. A filtered list reply's `companyFilter` echoes the caller's own
  // applied ids BY DESIGN (A2-3), so the filtered PII cases scan the body with
  // the echo nulled, and check the echo on its own (FR1 CR-5).
  CO_A,
];

type FakeItem = {
  id: string;
  orderId: string;
  quantity: number;
  fulfilledQty: number;
  isMapped: boolean;
  productLinkId: string | null;
  bundleComponentSnapshot: unknown;
  productLink: {
    internalProductId: number | null;
    isBundle: boolean;
    bundleComponents: Array<{ internalProductId: number; quantity: number; sortOrder: number }>;
  } | null;
} & typeof ITEM_PII;

type FakeOrder = {
  id: string;
  companyId: string;
  integrationId: string;
  orderNumber: string;
  internalStatus: string;
  nativeStatus: string;
  customerName: string | null;
  externalCreatedAt: Date | null;
  createdAt: Date;
} & typeof ORDER_PII;

type FakeLedgerRow = { orderRecordId: string; productId: number; outUnits: unknown; correctedUnits: unknown };

type FakeDb = {
  orders: FakeOrder[];
  itemsByOrder: Map<string, FakeItem[]>;
  ledger: FakeLedgerRow[];
  products: Array<{ id: number; name: string; baseName: string | null; unit: string | null; numericValue: number | null }>;
  memberships: Array<{ userId: number; companyId: string }>;
  integrations: Record<string, { id: string; name: string } & typeof INTEGRATION_PII>;
};

type ItemSpec = {
  productId?: number | null;
  quantity?: number;
  fulfilledQty?: number;
  isMapped?: boolean;
  noLink?: boolean;
  bundle?: Array<{ productId: number; quantity: number }>;
};

type OrderSpec = {
  id: string;
  orderNumber?: string;
  companyId?: string;
  integrationId?: string;
  internalStatus?: string;
  nativeStatus?: string;
  customerName?: string | null;
  externalCreatedAt?: Date | null;
  createdAt?: Date;
  items?: ItemSpec[];
  ledger?: Array<{ productId: number; out: number; corrected?: number }>;
};

function seed(specs: OrderSpec[], memberships = [
  { userId: MEMBER.id, companyId: CO_A },
  { userId: MEMBER.id, companyId: CO_B },
]): FakeDb {
  const itemsByOrder = new Map<string, FakeItem[]>();
  const ledger: FakeLedgerRow[] = [];
  const orders: FakeOrder[] = specs.map((spec) => {
    const companyId = spec.companyId ?? CO_A;
    const items = (spec.items ?? [{}]).map((item, index): FakeItem => {
      const productId = item.productId === undefined ? 1 : item.productId;
      const base = {
        id: `${spec.id}-item-${index}`,
        orderId: spec.id,
        quantity: item.quantity ?? 2,
        fulfilledQty: item.fulfilledQty ?? 0,
        bundleComponentSnapshot: null,
        ...ITEM_PII,
      };
      if (item.noLink) {
        return { ...base, isMapped: false, productLinkId: null, productLink: null };
      }
      if (item.bundle) {
        return {
          ...base,
          isMapped: item.isMapped ?? true,
          productLinkId: `${spec.id}-link-${index}`,
          productLink: {
            internalProductId: null,
            isBundle: true,
            bundleComponents: item.bundle.map((c, i) => ({
              internalProductId: c.productId,
              quantity: c.quantity,
              sortOrder: i,
            })),
          },
        };
      }
      return {
        ...base,
        isMapped: item.isMapped ?? true,
        productLinkId: `${spec.id}-link-${index}`,
        productLink: { internalProductId: productId, isBundle: false, bundleComponents: [] },
      };
    });
    itemsByOrder.set(spec.id, items);
    for (const row of spec.ledger ?? []) {
      ledger.push({
        orderRecordId: spec.id,
        productId: row.productId,
        outUnits: row.out,
        correctedUnits: row.corrected ?? 0,
      });
    }
    return {
      id: spec.id,
      companyId,
      integrationId: spec.integrationId ?? (companyId === CO_OTHER ? INT_OTHER : INT_A),
      orderNumber: spec.orderNumber ?? spec.id.toUpperCase(),
      internalStatus: spec.internalStatus ?? "processing",
      nativeStatus: spec.nativeStatus ?? "processing",
      customerName: spec.customerName === undefined ? "Ada L" : spec.customerName,
      externalCreatedAt: spec.externalCreatedAt === undefined ? ago(DAY) : spec.externalCreatedAt,
      createdAt: spec.createdAt ?? spec.externalCreatedAt ?? ago(DAY),
      ...ORDER_PII,
    };
  });
  return {
    orders,
    itemsByOrder,
    ledger,
    products: Array.from({ length: 30 }, (_, i) => ({
      id: i + 1,
      name: `Product ${i + 1}`,
      baseName: null,
      unit: null,
      numericValue: null,
    })),
    memberships,
    integrations: {
      [INT_A]: { id: INT_A, name: "Advanced Store", ...INTEGRATION_PII },
      [INT_B]: { id: INT_B, name: "Awake Store", ...INTEGRATION_PII },
      [INT_OTHER]: { id: INT_OTHER, name: "Elsewhere Store", ...INTEGRATION_PII },
    },
  };
}

/** The strict where evaluator: an operator this file does not know is a failure, never a pass. */
function evaluate(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    if (key === "AND") {
      if (!(cond as Record<string, unknown>[]).every((w) => evaluate(row, w))) return false;
      continue;
    }
    if (key === "OR") {
      if (!(cond as Record<string, unknown>[]).some((w) => evaluate(row, w))) return false;
      continue;
    }
    const value = row[key];
    if (cond === null) {
      if (value !== null) return false;
      continue;
    }
    if (typeof cond !== "object") throw new Error(`fake where: bare equality on ${key} is not used by the queue`);
    for (const [op, operand] of Object.entries(cond as Record<string, unknown>)) {
      if (op === "in") {
        if (!(operand as unknown[]).includes(value)) return false;
      } else if (op === "gt") {
        if (!(operand instanceof Date)) throw new Error(`fake where: gt on ${key} needs a Date`);
        // SQL: NULL > x is not true.
        if (value === null) return false;
        if (!(value instanceof Date)) throw new Error(`fake where: gt on non-date ${key}`);
        if (!(value.getTime() > operand.getTime())) return false;
      } else if (op === "contains") {
        if (!String(value).toLowerCase().includes(String(operand).toLowerCase())) return false;
      } else {
        throw new Error(`fake where: unknown operator ${op} on ${key}`);
      }
    }
  }
  return true;
}

/** F3 S1 FR1 (SEC-9): every read's order, with its total tie-break. */
const QUEUE_ORDER = [{ externalCreatedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }];

function compareForOrderBy(orderBy: unknown): (a: FakeOrder, b: FakeOrder) => number {
  expect(orderBy).toEqual(QUEUE_ORDER);
  return (a, b) => {
    // MySQL: NULL is the lowest value, so it sorts last under DESC.
    const at = a.externalCreatedAt?.getTime() ?? -Infinity;
    const bt = b.externalCreatedAt?.getTime() ?? -Infinity;
    if (at !== bt) return bt - at;
    const ac = a.createdAt.getTime();
    const bc = b.createdAt.getTime();
    if (ac !== bc) return bc - ac;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  };
}

function install(data: FakeDb): void {
  const full = (order: FakeOrder) => ({
    ...order,
    integration: { ...data.integrations[order.integrationId] },
    items: (data.itemsByOrder.get(order.id) ?? []).map((item) => ({ ...item })),
  });

  db.userCompany.findMany.mockImplementation(async ({ where }: { where: { userId: number } }) =>
    data.memberships.filter((m) => m.userId === where.userId).map((m) => ({ companyId: m.companyId })),
  );
  db.userCompany.findFirst.mockImplementation(
    async ({ where }: { where: { userId: number; companyId: string } }) =>
      data.memberships.some((m) => m.userId === where.userId && m.companyId === where.companyId)
        ? { userId: where.userId }
        : null,
  );
  db.externalOrder.findMany.mockImplementation(async (args: Record<string, any>) => {
    let rows = data.orders.filter((order) => evaluate(order as Record<string, unknown>, args.where ?? {}));
    if (args.orderBy !== undefined) rows = [...rows].sort(compareForOrderBy(args.orderBy));
    if (args.cursor !== undefined) {
      const at = rows.findIndex((row) => row.id === args.cursor.id);
      rows = at < 0 ? [] : rows.slice(at);
    }
    if (args.skip !== undefined) rows = rows.slice(args.skip);
    if (args.take !== undefined) rows = rows.slice(0, args.take);
    return rows.map(full);
  });
  db.externalOrder.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
    const order = data.orders.find((o) => o.id === where.id);
    return order === undefined ? null : full(order);
  });
  // The cursor check (SEC-4): an id equality, and the rest through the strict evaluator.
  db.externalOrder.findFirst.mockImplementation(
    async ({ where: { id, ...rest } }: { where: { id: string } & Record<string, unknown> }) => {
      const order = data.orders.find((o) => o.id === id && evaluate(o as Record<string, unknown>, rest));
      return order === undefined ? null : { id: order.id };
    },
  );
  db.externalOrderItem.findMany.mockImplementation(async ({ where }: { where: { orderId: { in: string[] } } }) =>
    where.orderId.in.flatMap((id) => (data.itemsByOrder.get(id) ?? []).map((item) => ({ ...item }))),
  );
  db.product.findMany.mockImplementation(async ({ where }: { where: { id: { in: number[] } } }) =>
    data.products.filter((p) => where.id.in.includes(p.id)),
  );
  db.$queryRaw.mockImplementation(async (sql: { values: unknown[] }) =>
    data.ledger.filter((row) => sql.values.includes(row.orderRecordId)),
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

async function get(query = ""): Promise<{ status: number; body: any }> {
  const response = await GET(new NextRequest(`http://localhost/api/workbench/queue${query}`, { method: "GET" }));
  return { status: response.status, body: await response.json() };
}

const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id);
const sortedKeys = (o: object) => Object.keys(o).sort();
const sorted = (keys: readonly string[]) => [...keys].sort();

/** The arguments of every externalOrder.findMany that read ROWS (not the ids read). */
const rowReads = () =>
  db.externalOrder.findMany.mock.calls.map((c) => c[0]).filter((a) => a.select !== undefined && a.select.id === true && a.select.items);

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
  install(seed([]));
});

afterEach(() => {
  jest.useRealTimers();
  consoleError.mockRestore();
});

/** Every console.error line, as one string each. */
const errorLines = () => consoleError.mock.calls.map((args) => args.map((a: unknown) => String(a)).join(" "));

// ---------------------------------------------------------------------------
// Guards and scope
// ---------------------------------------------------------------------------

describe("the guards", () => {
  it.each([
    [401, "UNAUTHORIZED", "Authentication required"],
    [403, "FORBIDDEN", "Account pending approval"],
  ])("a %i from requireApproved passes through, and nothing is read", async (status, code, message) => {
    (requireApproved as jest.Mock).mockRejectedValue(new AppError(message, code, status));
    const res = await get("?view=to-pack");
    expect(res.status).toBe(status);
    expect(res.body).toEqual({ error: message, code });
    expect(db.userCompany.findMany).not.toHaveBeenCalled();
    expect(db.externalOrder.findMany).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe("scope", () => {
  it("no memberships: the list views answer no-memberships with counts null (G1-4), and nothing else is read", async () => {
    signIn(STRANGER);
    install(seed([{ id: "o1" }]));
    for (const query of ["", "?view=to-pack", "?view=older"]) {
      const res = await get(query);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        scope: "no-memberships",
        generatedAt: NOW.toISOString(),
        counts: null,
        countsAreLowerBounds: false,
        definitions: FIXTURE_DEFINITIONS,
        truncated: false,
        orders: [],
        companyFilter: null,
      });
    }
    const all = await get("?view=all");
    expect(all.body).toEqual({
      scope: "no-memberships",
      generatedAt: NOW.toISOString(),
      orders: [],
      hasMore: false,
      nextCursor: null,
    });
    expect(db.externalOrder.findMany).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("an admin with no memberships is no-memberships too: list scope is the caller's OWN companies", async () => {
    signIn(ADMIN);
    install(seed([{ id: "o1" }]));
    const res = await get();
    expect(res.body.scope).toBe("no-memberships");
    expect(res.body.counts).toBeNull();
  });

  it("the scope where clause: the caller's memberships, read on the injected client", async () => {
    install(
      seed([
        { id: "a1", companyId: CO_A },
        { id: "b1", companyId: CO_B, integrationId: INT_B },
        { id: "x1", companyId: CO_OTHER },
      ]),
    );
    const res = await get();
    expect(db.userCompany.findMany).toHaveBeenCalledTimes(1);
    expect(db.userCompany.findMany).toHaveBeenCalledWith({
      where: { userId: MEMBER.id },
      select: { companyId: true },
    });
    const idRead = db.externalOrder.findMany.mock.calls[0][0];
    expect(idRead.where.companyId).toEqual({ in: [CO_A, CO_B] });
    expect(ids(res.body.orders).sort()).toEqual(["a1", "b1"]);
    expect(res.body.orders.find((o: any) => o.id === "b1").store).toEqual({ integrationId: INT_B, name: "Awake Store" });
  });
});

// ---------------------------------------------------------------------------
// The projection
// ---------------------------------------------------------------------------

describe("the projection", () => {
  it("WORKBENCH_QUEUE_SELECT is the plan's allowlist exactly, and frozen all the way down", () => {
    expect(WORKBENCH_QUEUE_SELECT).toEqual({
      id: true,
      companyId: true,
      orderNumber: true,
      internalStatus: true,
      nativeStatus: true,
      customerName: true,
      externalCreatedAt: true,
      createdAt: true,
      integrationId: true,
      integration: { select: { name: true } },
      items: {
        select: {
          quantity: true,
          fulfilledQty: true,
          isMapped: true,
          productLinkId: true,
          productLink: { select: { isBundle: true, internalProductId: true } },
        },
      },
    });
    expect(Object.isFrozen(WORKBENCH_QUEUE_SELECT)).toBe(true);
    expect(Object.isFrozen(WORKBENCH_QUEUE_SELECT.items.select.productLink.select)).toBe(true);
    expect(Object.isFrozen(WORKBENCH_QUEUE_SELECT.integration.select)).toBe(true);
  });

  it("every row read in every mode passes the constant itself", async () => {
    install(seed([{ id: "o1" }, { id: "o2" }]));
    await get("?view=to-pack");
    await get("?view=older");
    await get("?view=all");
    await get("?orderId=o1");
    const reads = rowReads();
    expect(reads.length).toBe(3); // the two list chunks and the all page
    for (const args of reads) expect(args.select).toBe(WORKBENCH_QUEUE_SELECT);
    expect(db.externalOrder.findUnique.mock.calls[0][0]).toEqual({ where: { id: "o1" }, select: WORKBENCH_QUEUE_SELECT });
    expect(db.externalOrder.findUnique.mock.calls[0][0].select).toBe(WORKBENCH_QUEUE_SELECT);
  });
});

// ---------------------------------------------------------------------------
// The population
// ---------------------------------------------------------------------------

describe("the population", () => {
  it("both arms of the status filter: internal processing/fulfilled, OR a native status in PAID_NATIVE (R4, ruling B)", async () => {
    install(
      seed([
        { id: "processing", internalStatus: "processing", nativeStatus: "processing" },
        { id: "fulfilled", internalStatus: "fulfilled", nativeStatus: "completed" },
        { id: "out-delivery", internalStatus: "pending", nativeStatus: "out-delivery" },
        { id: "ready-pickup", internalStatus: "pending", nativeStatus: "ready-pickup" },
        { id: "on-hold", internalStatus: "pending", nativeStatus: "on-hold" },
        { id: "ldsp-queued", internalStatus: "pending", nativeStatus: "ldsp-queued" },
        { id: "cancelled", internalStatus: "cancelled", nativeStatus: "cancelled" },
      ]),
    );
    const res = await get();
    const where = db.externalOrder.findMany.mock.calls[0][0].where;
    expect(where.AND[0]).toEqual({
      OR: [
        { internalStatus: { in: ["processing", "fulfilled"] } },
        { nativeStatus: { in: ["processing", "completed", "ready-pickup", "out-delivery"] } },
      ],
    });
    expect(ids(res.body.orders).sort()).toEqual(["fulfilled", "out-delivery", "processing", "ready-pickup"]);
    const outDelivery = res.body.orders.find((o: any) => o.id === "out-delivery");
    expect(outDelivery.bucket).toBe("to-pack");
    expect(outDelivery.nativeStatus).toBe("out-delivery");
  });

  it("[R4, ruling B] internal pending with native processing reaches To pack (the copy's two rows)", async () => {
    install(seed([{ id: "pending-processing", internalStatus: "pending", nativeStatus: "processing" }]));
    const res = await get();
    expect(ids(res.body.orders)).toEqual(["pending-processing"]);
    expect(res.body.orders[0].bucket).toBe("to-pack");
    expect(res.body.counts).toEqual({ toPack: 1, partly: 0, older: 0, unknown: 0 });
  });

  it("[R4, ruling B] native cancelled with internal processing is read by the database arm, then excluded in memory", async () => {
    install(
      seed([
        { id: "processing-cancelled", internalStatus: "processing", nativeStatus: "cancelled" },
        { id: "fulfilled-refunded", internalStatus: "fulfilled", nativeStatus: "refunded", externalCreatedAt: ago(10 * DAY) },
      ]),
    );
    const res = await get();
    // The ids read returned both (the internal arm), and both were classified...
    expect(rowReads()[0].where.id.in.sort()).toEqual(["fulfilled-refunded", "processing-cancelled"]);
    // ...but `isEligibleStatus` drops them from every list and count.
    expect(res.body.orders).toEqual([]);
    expect(res.body.counts).toEqual({ toPack: 0, partly: 0, older: 0, unknown: 0 });
    const older = await get("?view=older");
    expect(older.body.orders).toEqual([]);
  });

  it("[R4, ruling A] the raw fulfilled units of EVERY stored line reach the classifier, in every mode", async () => {
    // One unmapped line, fulfilled with an override product before stamping:
    // no ordered line and no ledger row, only the stored fulfilledQty.
    install(seed([{ id: "override", items: [{ noLink: true, quantity: 1, fulfilledQty: 1 }] }]));
    const list = await get();
    expect(list.body.orders.map((o: any) => [o.id, o.bucket, o.deduction.reasons])).toEqual([
      ["override", "partly", ["untracked-lines"]],
    ]);
    expect(list.body.counts).toEqual({ toPack: 0, partly: 1, older: 0, unknown: 0 });
    const all = await get("?view=all");
    expect(all.body.orders[0].deductionWord).toBe("partly");
    const one = await get("?orderId=override");
    expect(one.body.order.deduction).toMatchObject({ state: "partly", reasons: ["untracked-lines"], untrackedLines: 1 });
  });

  it("the 7/90-day edges, on COALESCE(externalCreatedAt, createdAt), including the null-date fallback", async () => {
    install(
      seed([
        { id: "e-7d-plus", externalCreatedAt: ago(7 * DAY - 1) },
        { id: "e-7d-exact", externalCreatedAt: ago(7 * DAY) },
        { id: "e-90d-plus", externalCreatedAt: ago(90 * DAY - 1) },
        { id: "e-90d-exact", externalCreatedAt: ago(90 * DAY) },
        // A recent external date wins over an old createdAt.
        { id: "e-recent-old-created", externalCreatedAt: ago(DAY), createdAt: ago(200 * DAY) },
        { id: "n-recent", externalCreatedAt: null, createdAt: ago(2 * DAY) },
        { id: "n-10d", externalCreatedAt: null, createdAt: ago(10 * DAY) },
        { id: "n-91d", externalCreatedAt: null, createdAt: ago(91 * DAY) },
      ]),
    );
    const toPack = await get("?view=to-pack");
    const windowStart = ago(90 * DAY);
    expect(db.externalOrder.findMany.mock.calls[0][0].where.AND[1]).toEqual({
      OR: [
        { externalCreatedAt: { gt: windowStart } },
        { externalCreatedAt: null, createdAt: { gt: windowStart } },
      ],
    });
    expect(ids(toPack.body.orders).sort()).toEqual(["e-7d-plus", "e-recent-old-created", "n-recent"]);
    expect(toPack.body.counts).toEqual({ toPack: 3, partly: 0, older: 3, unknown: 0 });

    const older = await get("?view=older");
    expect(ids(older.body.orders).sort()).toEqual(["e-7d-exact", "e-90d-plus", "n-10d"]);

    const nullDated = toPack.body.orders.find((o: any) => o.id === "n-recent");
    expect(nullDated.createdAt).toBe(ago(2 * DAY).toISOString());
    const external = toPack.body.orders.find((o: any) => o.id === "e-recent-old-created");
    expect(external.createdAt).toBe(ago(DAY).toISOString());
  });

  it("the ids read: newest first by externalCreatedAt then id, at most 1,001", async () => {
    install(seed([{ id: "o1" }]));
    await get();
    const idRead = db.externalOrder.findMany.mock.calls[0][0];
    expect(idRead.select).toEqual({ id: true });
    expect(idRead.orderBy).toEqual(QUEUE_ORDER);
    expect(idRead.take).toBe(1001);
    expect(idRead.where.orderNumber).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Buckets, counts and the search
// ---------------------------------------------------------------------------

/** One of everything the list views sort out. */
function mixedQueue(): OrderSpec[] {
  return [
    { id: "pack-new", orderNumber: "AB-1003", externalCreatedAt: ago(1 * DAY) },
    { id: "pack-mid", orderNumber: "ab-1002", externalCreatedAt: ago(3 * DAY) },
    {
      id: "partly-new",
      orderNumber: "CD-2001",
      externalCreatedAt: ago(2 * DAY),
      items: [{ productId: 1, quantity: 5, fulfilledQty: 2 }],
      ledger: [{ productId: 1, out: 2 }],
    },
    {
      id: "partly-old",
      orderNumber: "CD-2002",
      externalCreatedAt: ago(40 * DAY),
      items: [{ productId: 2, quantity: 2, fulfilledQty: 2 }, { noLink: true }],
      ledger: [{ productId: 2, out: 2 }],
    },
    // The matcher refuses a negative quantity: the producer omits the key, and the row is `unknown`.
    { id: "refused", orderNumber: "EF-3001", externalCreatedAt: ago(5 * DAY), items: [{ productId: 3, quantity: -1 }] },
    { id: "older-a", orderNumber: "AB-0901", externalCreatedAt: ago(8 * DAY) },
    { id: "older-b", orderNumber: "GH-0902", externalCreatedAt: ago(60 * DAY) },
    {
      id: "done",
      orderNumber: "AB-4001",
      externalCreatedAt: ago(1 * DAY),
      items: [{ productId: 4, quantity: 1, fulfilledQty: 1 }],
      ledger: [{ productId: 4, out: 1 }],
    },
    // In the population by the internal arm, but a refunded native status is not paid.
    { id: "refunded", orderNumber: "AB-5001", internalStatus: "processing", nativeStatus: "refunded" },
  ];
}

describe("buckets and counts", () => {
  it("to-pack: the last 7 days' to-pack rows plus every partly/unknown row, date ASC then id ASC; done and not-eligible dropped", async () => {
    install(seed(mixedQueue()));
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.scope).toBe("ok");
    // F3 S1R-a (spec §15.1): the refused row is Couldn't check, never partly,
    // and it is still listed, in the one date sort.
    expect(res.body.counts).toEqual({ toPack: 2, partly: 2, older: 2, unknown: 1 });
    expect(ids(res.body.orders)).toEqual(["partly-old", "refused", "pack-mid", "partly-new", "pack-new"]);
    const byId = Object.fromEntries(res.body.orders.map((o: any) => [o.id, o]));
    expect(byId["pack-new"].bucket).toBe("to-pack");
    expect(byId["partly-new"].bucket).toBe("partly");
    expect(byId["partly-new"].deduction).toEqual({
      state: "partly",
      reasons: ["owed"],
      orderedUnits: 5,
      takenUnits: 2,
      owedUnits: 3,
      elsewhereUnits: 0,
      untrackedLines: 0,
    });
    expect(byId["partly-old"].deduction.reasons).toEqual(["untracked-lines"]);
    expect(byId["partly-old"].undeductibleLineCount).toBe(1);
    expect(byId["refused"].bucket).toBe("unknown");
    expect(byId["refused"].deduction).toEqual({
      state: "unknown",
      reasons: ["match-error"],
      orderedUnits: -1,
      takenUnits: null,
      owedUnits: null,
      elsewhereUnits: null,
      untrackedLines: 0,
    });
    expect(res.body.definitions).toEqual(QUEUE_DEFINITIONS);
    expect(res.body.truncated).toBe(false);
    expect(res.body.countsAreLowerBounds).toBe(false);
    // The producer's own per-order refusal line is the one other log (OC-18).
    expect(errorLines().some((l) => l.includes("[match-producer] matcher refused order"))).toBe(true);
  });

  it("older: the 8-to-90-day to-pack rows only, from the same classification and the same counts", async () => {
    install(seed(mixedQueue()));
    const res = await get("?view=older");
    expect(ids(res.body.orders)).toEqual(["older-b", "older-a"]);
    expect(res.body.counts).toEqual({ toPack: 2, partly: 2, older: 2, unknown: 1 });
  });

  it("done is dropped from every list and count (it is reached through Show all)", async () => {
    install(seed(mixedQueue()));
    const toPack = await get();
    const older = await get("?view=older");
    expect(ids(toPack.body.orders)).not.toContain("done");
    expect(ids(older.body.orders)).not.toContain("done");
    const all = await get("?view=all");
    expect(all.body.orders.find((o: any) => o.id === "done").deductionWord).toBe("deducted");
  });

  it("the definitions are the spec's exact strings (F3 S1R-a: §15.2, approved)", () => {
    expect(QUEUE_DEFINITIONS).toEqual({
      toPack: "Paid orders from the last 7 days. No stock taken out in this app is linked to them yet.",
      partly:
        "Paid orders from the last 90 days with some stock taken out and linked to them, but not all, or with an item that isn't set up, so the app can't tell if they're finished.",
      older: "Paid orders from 8 to 90 days ago. No stock taken out in this app is linked to them yet.",
      unknown:
        "The app couldn't work out what was taken out for these orders. Check each one before packing, and tell an admin.",
    });
    expect(FIXTURE_DEFINITIONS).toEqual(QUEUE_DEFINITIONS);
    expect(Object.isFrozen(QUEUE_DEFINITIONS)).toBe(true);
  });

  it("[F3 S1R-a] unknown is never partly: counted on its own at any age, listed in To pack only, never in Older", async () => {
    install(
      seed([
        ...mixedQueue(),
        // Refused, 40 days old: an unknown row is in the to-pack listing from
        // the whole 90-day window, like a partly row, and never in Older.
        { id: "refused-old", orderNumber: "EF-3002", externalCreatedAt: ago(40 * DAY), items: [{ productId: 3, quantity: -2 }] },
      ]),
    );
    const toPack = await get();
    expect(toPack.body.counts).toEqual({ toPack: 2, partly: 2, older: 2, unknown: 2 });
    const rows = toPack.body.orders.map((o: any) => [o.id, o.bucket]);
    expect(rows.filter(([, bucket]: [string, string]) => bucket === "unknown").map(([id]: [string]) => id)).toEqual([
      "refused-old",
      "refused",
    ]);
    // The partly count is exactly the partly rows: no unknown row in it.
    expect(rows.filter(([, bucket]: [string, string]) => bucket === "partly")).toHaveLength(toPack.body.counts.partly);
    const older = await get("?view=older");
    expect(ids(older.body.orders)).not.toContain("refused-old");
    expect(older.body.counts).toEqual(toPack.body.counts);
  });

  it("[F3 S1R-a A2] every list row carries the owner's owedUnits, by state", async () => {
    install(seed(mixedQueue()));
    const res = await get();
    const owed = Object.fromEntries(res.body.orders.map((o: any) => [o.id, [o.deduction.state, o.deduction.owedUnits]]));
    expect(owed).toEqual({
      // none: every ordered unit (the seed's default line is 2 of product 1).
      "pack-new": ["none", 2],
      "pack-mid": ["none", 2],
      "partly-new": ["partly", 3],
      // Everything mapped was taken; its unmapped line is untracked, not owed.
      "partly-old": ["partly", 0],
      refused: ["unknown", null],
    });
    const done = await get("?orderId=done");
    expect(done.body.order.deduction.owedUnits).toBe(0);
  });

  it("line facts: lines and units still to fulfil, and every undeductible line (unmapped, null product, bundle)", async () => {
    install(
      seed([
        {
          id: "facts",
          items: [
            { productId: 1, quantity: 3, fulfilledQty: 1 },
            { productId: 2, quantity: 2, fulfilledQty: 2 },
            { noLink: true, quantity: 4 },
            { productId: 3, isMapped: false, quantity: 1 },
            { productId: null, quantity: 1 },
            { bundle: [{ productId: 5, quantity: 2 }], quantity: 1 },
          ],
        },
      ]),
    );
    const res = await get("?orderId=facts");
    expect(res.body.order.lineCount).toBe(5);
    expect(res.body.order.unitCount).toBe(2 + 4 + 1 + 1 + 1);
    expect(res.body.order.undeductibleLineCount).toBe(4);
  });

  it("[FR1 D3] an undeductible line already fulfilled is not counted: the cart has nothing to do for it", async () => {
    install(
      seed([
        {
          id: "facts-done",
          items: [
            { productId: 1, quantity: 2 },
            { noLink: true, quantity: 1, fulfilledQty: 1 },
            { bundle: [{ productId: 5, quantity: 2 }], quantity: 1, fulfilledQty: 1 },
            { noLink: true, quantity: 3, fulfilledQty: 1 },
          ],
        },
      ]),
    );
    const res = await get("?orderId=facts-done");
    // Only the partly fulfilled unmapped line still needs the cart.
    expect(res.body.order.undeductibleLineCount).toBe(1);
    expect(res.body.order.lineCount).toBe(2);
    // The tracking fact still counts every untracked line, fulfilled or not.
    expect(res.body.order.deduction.untrackedLines).toBe(2);
  });

  it("[FR1 A1] a WPC order (the parent mapped as a bundle, its children mapped to the parts), children fulfilled: done, not partly", async () => {
    install(
      seed([
        {
          id: "wpc",
          items: [
            { bundle: [{ productId: 11, quantity: 1 }, { productId: 12, quantity: 2 }], quantity: 1 },
            { productId: 11, quantity: 1, fulfilledQty: 1 },
            { productId: 12, quantity: 2, fulfilledQty: 2 },
          ],
          ledger: [
            { productId: 11, out: 1 },
            { productId: 12, out: 2 },
          ],
        },
      ]),
    );
    const list = await get();
    expect(list.body.counts).toEqual({ toPack: 0, partly: 0, older: 0, unknown: 0 });
    const one = await get("?orderId=wpc");
    expect(one.body.order.bucket).toBe("done");
    expect(one.body.order.deduction).toEqual({
      state: "full",
      reasons: [],
      orderedUnits: 3,
      takenUnits: 3,
      owedUnits: 0,
      elsewhereUnits: 0,
      untrackedLines: 0,
    });
  });

  it("[FR1 A2/A3] an order whose only deduction is a product it never named: partly (not To pack), elsewhere, no row note", async () => {
    install(seed([{ id: "extra-only", items: [{ productId: 1, quantity: 2 }], ledger: [{ productId: 9, out: 1 }] }]));
    const list = await get();
    expect(list.body.counts).toEqual({ toPack: 0, partly: 1, older: 0, unknown: 0 });
    expect(list.body.orders.map((o: any) => [o.id, o.bucket])).toEqual([["extra-only", "partly"]]);
    const one = await get("?orderId=extra-only");
    expect(one.body.order.deduction).toMatchObject({ state: "partly", reasons: ["owed"], elsewhereUnits: 1, owedUnits: 2 });
    expect(one.body.order.elsewhereByProduct).toEqual({});
  });

  it("beforeLinking: dated before 2026-08-14 (UTC)", async () => {
    install(
      seed([
        { id: "before", externalCreatedAt: new Date("2026-08-13T23:59:59.999Z") },
        { id: "after", externalCreatedAt: new Date("2026-08-14T00:00:00.000Z") },
      ]),
    );
    const before = await get("?orderId=before");
    const after = await get("?orderId=after");
    expect(before.body.order.beforeLinking).toBe(true);
    expect(after.body.order.beforeLinking).toBe(false);
  });
});

describe("the search (in memory in the list views; G2s-9, OC-8)", () => {
  it("counts are unchanged by the search", async () => {
    install(seed(mixedQueue()));
    const plain = await get();
    const searched = await get("?search=CD");
    expect(searched.body.counts).toEqual(plain.body.counts);
    expect(ids(searched.body.orders)).toEqual(["partly-old", "partly-new"]);
  });

  it("matches the order number anywhere, case-insensitively, after a trim, without a DB filter", async () => {
    install(seed(mixedQueue()));
    const res = await get(`?search=${encodeURIComponent("  ab-10 ")}`);
    expect(ids(res.body.orders)).toEqual(["pack-mid", "pack-new"]);
    for (const call of db.externalOrder.findMany.mock.calls) {
      expect(JSON.stringify(call[0].where)).not.toContain("orderNumber");
    }
    const older = await get("?view=older&search=0901");
    expect(ids(older.body.orders)).toEqual(["older-a"]);
  });

  it("a blank search filters nothing", async () => {
    install(seed(mixedQueue()));
    const plain = await get();
    const blank = await get("?search=%20%20");
    expect(ids(blank.body.orders)).toEqual(ids(plain.body.orders));
  });
});

// ---------------------------------------------------------------------------
// F3 S1R-a1: the queue starts at deploy (plan A1-1 to A1-5; spec §15.9)
// ---------------------------------------------------------------------------

const FLOOR = new Date(QUEUE_STARTS_AT);
/** An instant `ms` after the floor (before it, when negative). */
const fromFloor = (ms: number) => new Date(FLOOR.getTime() + ms);
const HOUR = 3_600_000;

/** The same read with NO floor, straight through the core, on the same fake database and clock. */
async function unfloored(args: { mode: "to-pack" | "older" | "all" | "order"; orderId?: string }): Promise<any> {
  const reply = await readWorkbenchQueue(prisma as any, { user: MEMBER, now: new Date(), ...args });
  return JSON.parse(JSON.stringify(reply));
}

/** The population read's date shape: both arms of COALESCE(externalCreatedAt, createdAt) after `from`. */
const dateShape = (from: Date) => ({
  OR: [{ externalCreatedAt: { gt: from } }, { externalCreatedAt: null, createdAt: { gt: from } }],
});

const withNote = (definition: string) => `${definition} ${QUEUE_STARTS_NOTE}`;

/** Every side of a floor, on both arms of the date shape, in every bucket the lists hold. */
function floorQueue(): OrderSpec[] {
  const partlyItems = { items: [{ productId: 1, quantity: 5, fulfilledQty: 2 }], ledger: [{ productId: 1, out: 2 }] };
  const refusedItems = { items: [{ productId: 3, quantity: -1 }] };
  return [
    // Before the floor: the externalCreatedAt arm...
    { id: "pre-e-pack", externalCreatedAt: fromFloor(-HOUR) },
    { id: "pre-e-partly", externalCreatedAt: fromFloor(-2 * DAY), ...partlyItems },
    { id: "pre-e-refused", externalCreatedAt: fromFloor(-10 * DAY), ...refusedItems },
    { id: "pre-e-older", externalCreatedAt: fromFloor(-20 * DAY) },
    // ...an external date before it wins over a createdAt after it...
    { id: "pre-e-late-created", externalCreatedAt: fromFloor(-HOUR), createdAt: fromFloor(HOUR) },
    // ...and the null-externalCreatedAt arm, read by createdAt.
    { id: "pre-n-pack", externalCreatedAt: null, createdAt: fromFloor(-HOUR) },
    { id: "pre-n-older", externalCreatedAt: null, createdAt: fromFloor(-30 * DAY) },
    // Exactly at the floor: outside it (`gt`, as the 90-day edge).
    { id: "at-floor", externalCreatedAt: FLOOR },
    { id: "at-floor-n", externalCreatedAt: null, createdAt: FLOOR },
    // After the floor, on both arms.
    { id: "post-e-pack", externalCreatedAt: fromFloor(HOUR) },
    { id: "post-e-early-created", externalCreatedAt: fromFloor(2 * HOUR), createdAt: fromFloor(-40 * DAY) },
    { id: "post-n-pack", externalCreatedAt: null, createdAt: fromFloor(3 * HOUR) },
    { id: "post-e-partly", externalCreatedAt: fromFloor(DAY), ...partlyItems },
    { id: "post-n-refused", externalCreatedAt: null, createdAt: fromFloor(2 * DAY), ...refusedItems },
  ];
}

describe("[F3 S1R-a1] the queue starts at deploy (spec §15.9)", () => {
  it("the suite's clock sits more than 90 days past the floor, so the floor is inert in every case above and below", () => {
    expect(QUEUE_STARTS_AT).toBe("2026-12-02T00:00:00.000Z");
    expect(NOW.getTime() - 90 * DAY).toBeGreaterThan(FLOOR.getTime());
  });

  it("[A1-3] the route passes startsAt = QUEUE_STARTS_AT: while it is the later bound, it IS the population's lower bound, in both list views", async () => {
    jest.setSystemTime(fromFloor(3 * DAY));
    install(seed(floorQueue()));
    await get("?view=to-pack");
    await get("?view=older");
    const idReads = db.externalOrder.findMany.mock.calls.map((c) => c[0]).filter((a) => a.take === QUEUE_ROW_CEILING + 1);
    expect(idReads).toHaveLength(2);
    for (const read of idReads) expect(read.where.AND[1]).toEqual(dateShape(new Date(QUEUE_STARTS_AT)));
  });

  it("a floor 3 days ago: an order dated at or before it is in no list and no count, on both arms; one after it is classified as before", async () => {
    jest.setSystemTime(fromFloor(3 * DAY));
    install(seed(floorQueue()));
    const toPack = await get();
    const older = await get("?view=older");
    const plainToPack = await unfloored({ mode: "to-pack" });
    const plainOlder = await unfloored({ mode: "older" });

    // Without the floor every order is in the 90-day population.
    expect(plainToPack.counts).toEqual({ toPack: 8, partly: 2, older: 2, unknown: 2 });
    expect(ids(plainOlder.orders)).toEqual(["pre-n-older", "pre-e-older"]);

    // With it, only what is dated after it, whatever the arm.
    expect(toPack.status).toBe(200);
    expect(toPack.body.counts).toEqual({ toPack: 3, partly: 1, older: 0, unknown: 1 });
    expect(ids(toPack.body.orders)).toEqual(["post-e-pack", "post-e-early-created", "post-n-pack", "post-e-partly", "post-n-refused"]);
    expect(older.body.orders).toEqual([]);
    expect(older.body.counts).toEqual(toPack.body.counts);

    // Classified as before: the kept rows are exactly the unfloored rows dated after the floor, field for field.
    expect(toPack.body.orders).toEqual(
      plainToPack.orders.filter((row: any) => Date.parse(row.createdAt) > FLOOR.getTime()),
    );
    const byId = Object.fromEntries(toPack.body.orders.map((o: any) => [o.id, o.bucket]));
    expect(byId).toEqual({
      "post-e-pack": "to-pack",
      "post-e-early-created": "to-pack",
      "post-n-pack": "to-pack",
      "post-e-partly": "partly",
      "post-n-refused": "unknown",
    });

    // The floor is inside To pack's 7 days: all four definitions say so.
    expect(toPack.body.definitions).toEqual({
      toPack: withNote(QUEUE_DEFINITIONS.toPack),
      partly: withNote(QUEUE_DEFINITIONS.partly),
      older: withNote(QUEUE_DEFINITIONS.older),
      unknown: withNote(QUEUE_DEFINITIONS.unknown),
    });
    expect(older.body.definitions).toEqual(toPack.body.definitions);
    expect(plainToPack.definitions).toEqual(QUEUE_DEFINITIONS);
  });

  it("a floor 30 days ago: To pack's 7 days are whole; Older, Partly done and Couldn't check start at the floor", async () => {
    jest.setSystemTime(fromFloor(30 * DAY));
    install(
      seed([
        { id: "pre-older", externalCreatedAt: fromFloor(-DAY) },
        { id: "pre-n-older", externalCreatedAt: null, createdAt: fromFloor(-DAY) },
        { id: "pre-partly", externalCreatedAt: fromFloor(-5 * DAY), items: [{ productId: 2, quantity: 3, fulfilledQty: 1 }], ledger: [{ productId: 2, out: 1 }] },
        { id: "post-older", externalCreatedAt: fromFloor(DAY) },
        { id: "post-n-older", externalCreatedAt: null, createdAt: fromFloor(2 * DAY) },
        { id: "post-partly", externalCreatedAt: fromFloor(5 * DAY), items: [{ productId: 2, quantity: 3, fulfilledQty: 1 }], ledger: [{ productId: 2, out: 1 }] },
        { id: "recent", externalCreatedAt: fromFloor(28 * DAY) },
      ]),
    );
    const toPack = await get();
    const older = await get("?view=older");
    expect((await unfloored({ mode: "to-pack" })).counts).toEqual({ toPack: 1, partly: 2, older: 4, unknown: 0 });
    expect(toPack.body.counts).toEqual({ toPack: 1, partly: 1, older: 2, unknown: 0 });
    expect(ids(toPack.body.orders)).toEqual(["post-partly", "recent"]);
    expect(ids(older.body.orders)).toEqual(["post-older", "post-n-older"]);
    expect(toPack.body.definitions).toEqual({
      toPack: QUEUE_DEFINITIONS.toPack,
      partly: withNote(QUEUE_DEFINITIONS.partly),
      older: withNote(QUEUE_DEFINITIONS.older),
      unknown: withNote(QUEUE_DEFINITIONS.unknown),
    });
  });

  it("a floor older than 90 days changes nothing: the reply is the unfloored one, the bound is now - 90 days", async () => {
    // The suite's own clock, 103.5 days past the floor.
    install(
      seed([
        ...mixedQueue(),
        { id: "n-60d", externalCreatedAt: null, createdAt: ago(60 * DAY) },
        // Between the floor and the 90-day edge: still outside (the later bound wins, never the earlier).
        { id: "e-91d", externalCreatedAt: ago(91 * DAY) },
        { id: "n-95d", externalCreatedAt: null, createdAt: ago(95 * DAY) },
      ]),
    );
    expect(ago(95 * DAY).getTime()).toBeGreaterThan(FLOOR.getTime());
    for (const view of ["to-pack", "older"] as const) {
      db.externalOrder.findMany.mockClear();
      const res = await get(`?view=${view}`);
      expect(db.externalOrder.findMany.mock.calls[0][0].where.AND[1]).toEqual(dateShape(ago(90 * DAY)));
      expect(res.body).toEqual(await unfloored({ mode: view }));
      expect(res.body.definitions).toEqual(QUEUE_DEFINITIONS);
      expect(ids(res.body.orders)).not.toContain("e-91d");
      expect(ids(res.body.orders)).not.toContain("n-95d");
    }
    const older = await get("?view=older");
    expect(ids(older.body.orders)).toEqual(["n-60d", "older-b", "older-a"]);
  });

  it("[A1-5] the lookups ignore it: order mode answers for a pre-floor order exactly as without a floor, and Show all still lists it", async () => {
    jest.setSystemTime(fromFloor(3 * DAY));
    install(seed(floorQueue()));
    // The lists, on this clock, leave them out...
    const list = await get();
    for (const id of ["pre-e-partly", "pre-n-pack", "pre-e-refused"]) expect(ids(list.body.orders)).not.toContain(id);
    // ...order mode answers for each, classified as before...
    for (const [id, bucket] of [
      ["pre-e-partly", "partly"],
      ["pre-n-pack", "to-pack"],
      ["pre-e-refused", "unknown"],
      ["pre-n-older", "to-pack"],
    ] as const) {
      const one = await get(`?orderId=${id}`);
      expect(one.status).toBe(200);
      expect(one.body).toEqual(await unfloored({ mode: "order", orderId: id }));
      expect(one.body.order.bucket).toBe(bucket);
    }
    // ...and Show all lists them, page for page, as without a floor.
    const all = await get("?view=all");
    expect(all.body).toEqual(await unfloored({ mode: "all" }));
    expect(ids(all.body.orders)).toEqual(expect.arrayContaining(["pre-e-partly", "pre-n-pack", "pre-e-refused", "pre-n-older", "at-floor"]));
    expect(all.body.orders).toHaveLength(floorQueue().length);
  });

  it("[A1-4] the no-memberships list reply carries the floor's definitions too", async () => {
    jest.setSystemTime(fromFloor(30 * DAY));
    signIn(STRANGER);
    install(seed(floorQueue()));
    const res = await get();
    expect(res.body.scope).toBe("no-memberships");
    expect(res.body.definitions).toEqual({
      toPack: QUEUE_DEFINITIONS.toPack,
      partly: withNote(QUEUE_DEFINITIONS.partly),
      older: withNote(QUEUE_DEFINITIONS.older),
      unknown: withNote(QUEUE_DEFINITIONS.unknown),
    });
  });
});

// ---------------------------------------------------------------------------
// Chunking, statements and truncation
// ---------------------------------------------------------------------------

function bulk(n: number): OrderSpec[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `bulk-${String(i).padStart(4, "0")}`,
    externalCreatedAt: ago((i + 1) * 60_000),
  }));
}

describe("chunking (G1-14) and the statement count (OC-13)", () => {
  it("the chunk is the producer's own bound, 200", () => {
    expect(QUEUE_CHUNK_SIZE).toBe(200);
    expect(QUEUE_CHUNK_SIZE).toBe(MAX_MATCH_ORDERS);
    expect(QUEUE_ROW_CEILING).toBe(1000);
    expect(QUEUE_ALL_PAGE_SIZE).toBe(20);
    expect(QUEUE_BUDGET_MS).toBe(3000);
  });

  it("200 ids: ONE transaction, and exactly these statements", async () => {
    install(seed(bulk(200)));
    const res = await get();
    expect(res.body.counts.toPack).toBe(200);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.userCompany.findMany).toHaveBeenCalledTimes(1);
    expect(db.externalOrder.findMany).toHaveBeenCalledTimes(2); // the ids, then the chunk's rows
    expect(db.externalOrderItem.findMany).toHaveBeenCalledTimes(2); // readOrderItems, and the producer's own (named)
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    expect(db.product.findMany).toHaveBeenCalledTimes(1);
  });

  it("201 ids: TWO transactions of 200 and 1, each with its own statements", async () => {
    install(seed(bulk(201)));
    const res = await get();
    expect(res.body.counts.toPack).toBe(201);
    expect(db.$transaction).toHaveBeenCalledTimes(2);
    expect(rowReads().map((a) => a.where.id.in.length)).toEqual([200, 1]);
    expect(db.externalOrder.findMany).toHaveBeenCalledTimes(3);
    expect(db.externalOrderItem.findMany).toHaveBeenCalledTimes(4);
    expect(db.$queryRaw).toHaveBeenCalledTimes(2);
    expect(db.product.findMany).toHaveBeenCalledTimes(2);
  });

  it("each transaction: maxWait 1000, REPEATABLE READ, and a timeout of the budget left (at least 500)", async () => {
    install(seed(bulk(3)));
    await get();
    await get("?view=all");
    await get("?orderId=bulk-0000");
    expect(db.$transaction).toHaveBeenCalledTimes(3);
    for (const [, options] of db.$transaction.mock.calls) {
      expect(options).toEqual({
        maxWait: 1000,
        timeout: expect.any(Number),
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      });
      expect(options.isolationLevel).toBe("RepeatableRead");
      expect(options.timeout).toBeGreaterThanOrEqual(500);
      expect(options.timeout).toBeLessThanOrEqual(3000);
    }
  });

  it("each chunk reads its rows, then the items, then the matches, inside its transaction", async () => {
    install(seed(bulk(2)));
    await get();
    const txOrder = db.$transaction.mock.invocationCallOrder[0];
    const rowRead = db.externalOrder.findMany.mock.invocationCallOrder[1];
    const itemReads = db.externalOrderItem.findMany.mock.invocationCallOrder;
    const raw = db.$queryRaw.mock.invocationCallOrder[0];
    expect(txOrder).toBeLessThan(rowRead);
    expect(rowRead).toBeLessThan(itemReads[0]);
    expect(itemReads[0]).toBeLessThan(itemReads[1]);
    expect(itemReads[1]).toBeLessThan(raw);
  });
});

describe("truncation (G1-20)", () => {
  it("1,001 eligible: truncated, lower-bound counts, the NEWEST 1,000 kept", async () => {
    install(seed(bulk(1001)));
    const res = await get();
    expect(res.body.truncated).toBe(true);
    expect(res.body.countsAreLowerBounds).toBe(true);
    expect(res.body.counts.toPack).toBe(1000);
    expect(res.body.orders).toHaveLength(1000);
    // bulk-1000 is the oldest (1,001 minutes ago): it is the one that drops.
    expect(ids(res.body.orders)).not.toContain("bulk-1000");
    expect(ids(res.body.orders)).toContain("bulk-0999");
    expect(db.$transaction).toHaveBeenCalledTimes(5);
    // Display order is oldest first.
    expect(res.body.orders[0].id).toBe("bulk-0999");
    expect(res.body.orders[999].id).toBe("bulk-0000");
  });

  it("exactly 1,000 eligible is not truncated", async () => {
    install(seed(bulk(1000)));
    const res = await get();
    expect(res.body.truncated).toBe(false);
    expect(res.body.countsAreLowerBounds).toBe(false);
    expect(res.body.counts.toPack).toBe(1000);
  });
});

// ---------------------------------------------------------------------------
// Show all
// ---------------------------------------------------------------------------

describe("view=all: paging, the cursor and the deduction word", () => {
  it("20 a page, newest first, with the cursor walking to the end", async () => {
    install(seed(bulk(45)));
    const page1 = await get("?view=all");
    expect(page1.body.orders).toHaveLength(20);
    expect(page1.body.orders[0].id).toBe("bulk-0000");
    expect(page1.body.hasMore).toBe(true);
    expect(page1.body.nextCursor).toBe("bulk-0019");
    const first = rowReads()[0];
    expect(first.where).toEqual({ companyId: { in: [CO_A, CO_B] } });
    expect(first.orderBy).toEqual(QUEUE_ORDER);
    expect(first.take).toBe(21);
    expect(first.cursor).toBeUndefined();
    expect(first.skip).toBeUndefined();

    const page2 = await get(`?view=all&cursor=${page1.body.nextCursor}`);
    expect(page2.body.orders[0].id).toBe("bulk-0020");
    expect(page2.body.nextCursor).toBe("bulk-0039");
    const second = rowReads()[1];
    expect(second.cursor).toEqual({ id: "bulk-0019" });
    expect(second.skip).toBe(1);

    const page3 = await get(`?view=all&cursor=${page2.body.nextCursor}`);
    expect(ids(page3.body.orders)).toEqual(["bulk-0040", "bulk-0041", "bulk-0042", "bulk-0043", "bulk-0044"]);
    expect(page3.body.hasMore).toBe(false);
    expect(page3.body.nextCursor).toBeNull();
    // One transaction per page.
    expect(db.$transaction).toHaveBeenCalledTimes(3);
  });

  it("every status and age, each row with its word; cancelled and unpaid read not-eligible (G2s-16)", async () => {
    install(
      seed([
        ...mixedQueue(),
        { id: "cancelled", internalStatus: "cancelled", nativeStatus: "cancelled", externalCreatedAt: ago(2 * DAY) },
        { id: "on-hold", internalStatus: "pending", nativeStatus: "on-hold", externalCreatedAt: ago(2 * DAY) },
        { id: "ancient", externalCreatedAt: ago(400 * DAY) },
      ]),
    );
    const res = await get("?view=all");
    const word = Object.fromEntries(res.body.orders.map((o: any) => [o.id, [o.deductionWord, o.bucket]]));
    expect(word["pack-new"]).toEqual(["not-deducted", "to-pack"]);
    expect(word["partly-new"]).toEqual(["partly", "partly"]);
    expect(word["refused"]).toEqual(["unknown", "unknown"]);
    expect(word["done"]).toEqual(["deducted", "done"]);
    expect(word["cancelled"]).toEqual(["not-eligible", "not-eligible"]);
    expect(word["on-hold"]).toEqual(["not-eligible", "not-eligible"]);
    expect(word["refunded"]).toEqual(["not-eligible", "not-eligible"]);
    expect(word["ancient"]).toEqual(["not-deducted", "to-pack"]);
  });

  it("[FR1 SEC-9] a tie on the date is broken by createdAt, then the id, the same way on every read", async () => {
    const at = ago(DAY);
    install(
      seed([
        { id: "tie-a", externalCreatedAt: at, createdAt: ago(3 * DAY) },
        { id: "tie-b", externalCreatedAt: at, createdAt: ago(2 * DAY) },
        { id: "tie-c", externalCreatedAt: at, createdAt: ago(2 * DAY) },
      ]),
    );
    const res = await get("?view=all");
    expect(ids(res.body.orders)).toEqual(["tie-c", "tie-b", "tie-a"]);
  });

  it("[FR1 SEC-4] a cursor is checked first: it must be an order of the caller's OWN companies", async () => {
    install(seed([...bulk(25), { id: "foreign", companyId: CO_OTHER }]));
    const good = await get("?view=all&cursor=bulk-0019");
    expect(good.status).toBe(200);
    expect(db.externalOrder.findFirst).toHaveBeenCalledWith({
      where: { id: "bulk-0019", companyId: { in: [CO_A, CO_B] } },
      select: { id: true },
    });
    // The check runs inside the page's own transaction, before the page is read.
    expect(db.$transaction.mock.invocationCallOrder[0]).toBeLessThan(
      db.externalOrder.findFirst.mock.invocationCallOrder[0],
    );
    expect(db.externalOrder.findFirst.mock.invocationCallOrder[0]).toBeLessThan(
      db.externalOrder.findMany.mock.invocationCallOrder[0],
    );
  });

  it.each([
    ["a foreign order's id", "foreign"],
    ["an id that does not exist", "no-such-order"],
  ])("[FR1 SEC-4] %s as the cursor: the same 400 'Invalid cursor', and no page is read", async (_label, cursor) => {
    install(seed([...bulk(25), { id: "foreign", companyId: CO_OTHER }]));
    const res = await get(`?view=all&cursor=${cursor}`);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Invalid cursor", code: QUEUE_ERROR_CODES.validation });
    expect(rowReads()).toHaveLength(0);
    expect(db.externalOrderItem.findMany).not.toHaveBeenCalled();
  });

  it("[FR1 SEC-4] an admin's cursor is held to the admin's own memberships too", async () => {
    signIn(ADMIN);
    install(seed([{ id: "foreign", companyId: CO_OTHER }], [{ userId: ADMIN.id, companyId: CO_A }]));
    const res = await get("?view=all&cursor=foreign");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(QUEUE_ERROR_CODES.validation);
  });

  it("the search is a DB contains on the order number, trimmed", async () => {
    install(seed(mixedQueue()));
    const res = await get(`?view=all&search=${encodeURIComponent(" cd- ")}`);
    expect(rowReads()[0].where).toEqual({ companyId: { in: [CO_A, CO_B] }, orderNumber: { contains: "cd-" } });
    expect(ids(res.body.orders)).toEqual(["partly-new", "partly-old"]);
  });
});

// ---------------------------------------------------------------------------
// Order mode
// ---------------------------------------------------------------------------

describe("order mode (G1-25)", () => {
  const ORDER: OrderSpec = {
    id: "one",
    companyId: CO_B,
    integrationId: INT_B,
    internalStatus: "cancelled",
    nativeStatus: "cancelled",
    externalCreatedAt: ago(200 * DAY),
    items: [{ productId: 7, quantity: 3 }],
    ledger: [{ productId: 7, out: 2 }],
  };

  it("a member gets the order, whatever its status or age, with elsewhereByProduct", async () => {
    install(seed([ORDER]));
    const res = await get("?orderId=one");
    expect(res.status).toBe(200);
    expect(res.body.scope).toBe("ok");
    expect(res.body.generatedAt).toBe(NOW.toISOString());
    expect(res.body.order).toMatchObject({
      id: "one",
      store: { integrationId: INT_B, name: "Awake Store" },
      bucket: "not-eligible",
      deduction: { state: "partly", reasons: ["owed"], elsewhereUnits: 2, takenUnits: 2, orderedUnits: 3, owedUnits: 1 },
      elsewhereByProduct: { 7: 2 },
    });
    expect(isQueueOrderReply(res.body)).toBe(true);
    expect(db.userCompany.findFirst).toHaveBeenCalledWith({
      where: { userId: MEMBER.id, companyId: CO_B },
      select: { userId: true },
    });
    // The order is read INSIDE the classification transaction.
    expect(db.$transaction.mock.invocationCallOrder[0]).toBeLessThan(
      db.externalOrder.findUnique.mock.invocationCallOrder[0],
    );
    // Order mode never reads the memberships list.
    expect(db.userCompany.findMany).not.toHaveBeenCalled();
  });

  it("an admin who is not a member gets the order, and no membership is read", async () => {
    signIn(ADMIN);
    install(seed([ORDER]));
    const res = await get("?orderId=one");
    expect(res.status).toBe(200);
    expect(res.body.order.id).toBe("one");
    expect(db.userCompany.findFirst).not.toHaveBeenCalled();
  });

  it("a non-member gets 404, with NO classification call", async () => {
    signIn(STRANGER);
    install(seed([ORDER]));
    const res = await get("?orderId=one");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Order not found", code: QUEUE_ERROR_CODES.notFound });
    expect(db.externalOrderItem.findMany).not.toHaveBeenCalled();
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(db.product.findMany).not.toHaveBeenCalled();
  });

  it("a missing order gets the same 404", async () => {
    install(seed([ORDER]));
    const res = await get("?orderId=nope");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Order not found", code: "NOT_FOUND" });
    expect(db.userCompany.findFirst).not.toHaveBeenCalled();
    expect(db.externalOrderItem.findMany).not.toHaveBeenCalled();
  });

  it("orderId with a search: the search is ignored", async () => {
    install(seed([ORDER]));
    const res = await get("?orderId=one&search=zzz");
    expect(res.status).toBe(200);
    expect(res.body.order.id).toBe("one");
  });
});

// ---------------------------------------------------------------------------
// Validation (OC-8)
// ---------------------------------------------------------------------------

describe("the 400 combinations (OC-8)", () => {
  it.each([
    ["orderId with view", "?orderId=o1&view=to-pack"],
    ["orderId with view=all", "?orderId=o1&view=all"],
    ["orderId with cursor", "?orderId=o1&cursor=c1"],
    ["cursor without view", "?cursor=c1"],
    ["cursor with view=to-pack", "?view=to-pack&cursor=c1"],
    ["cursor with view=older", "?view=older&cursor=c1"],
    ["an unknown view", "?view=done"],
    ["a 101-character search", `?search=${"9".repeat(101)}`],
    ["a 192-character orderId", `?orderId=${"o".repeat(192)}`],
    ["a 192-character cursor", `?view=all&cursor=${"c".repeat(192)}`],
    ["an empty orderId", "?orderId="],
    ["an empty cursor", "?view=all&cursor="],
  ])("%s is a 400 VALIDATION_ERROR, before any read", async (_label, query) => {
    install(seed([{ id: "o1" }]));
    const res = await get(query);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(QUEUE_ERROR_CODES.validation);
    expect(db.userCompany.findMany).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ["unknown params are ignored", "?view=to-pack&page=3&utm=x"],
    ["a 100-character search", `?search=${"9".repeat(100)}`],
    ["view=all with a cursor", "?view=all&cursor=o1"],
    ["a 191-character orderId (a 404, not a 400)", `?orderId=${"o".repeat(191)}`],
  ])("%s is accepted", async (_label, query) => {
    install(seed([{ id: "o1" }]));
    const res = await get(query);
    expect(res.status).not.toBe(400);
  });
});

// ---------------------------------------------------------------------------
// 503 (G1-24, G2s-14, G1-18)
// ---------------------------------------------------------------------------

describe("503 QUEUE_UNAVAILABLE, never an empty list", () => {
  const UNAVAILABLE = { error: "The queue is unavailable right now.", code: "QUEUE_UNAVAILABLE" };

  it("a Prisma error: 503, and the log names only its code", async () => {
    install(seed(bulk(3)));
    db.$transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Transaction API error: SELECT SECRET-SQL-TEXT", {
        code: "P2028",
        clientVersion: "6.18.0",
      }),
    );
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.body).toEqual(UNAVAILABLE);
    expect(errorLines()).toContain("[workbench-queue] unavailable (P2028)");
    expect(errorLines().join("\n")).not.toContain("SECRET-SQL-TEXT");
  });

  it("a RangeError: 503, logged by name", async () => {
    install(seed(bulk(3)));
    db.externalOrderItem.findMany.mockRejectedValue(new RangeError("SECRET-RANGE-DETAIL"));
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.body).toEqual(UNAVAILABLE);
    expect(errorLines()).toContain("[workbench-queue] unavailable (RangeError)");
    expect(errorLines().join("\n")).not.toContain("SECRET-RANGE-DETAIL");
  });

  it("the producer's unit-conversion error (a non-numeric SUM): 503", async () => {
    const data = seed([{ id: "o1", ledger: [{ productId: 1, out: 1 }] }]);
    data.ledger[0].outUnits = "not-a-number";
    install(data);
    const res = await get();
    expect(res.status).toBe(503);
    expect(errorLines()).toContain("[workbench-queue] unavailable (Error)");
  });

  it("order mode fails the same way", async () => {
    install(seed([{ id: "o1" }]));
    db.$queryRaw.mockRejectedValue(new Prisma.PrismaClientUnknownRequestError("SECRET", { clientVersion: "6.18.0" }));
    const res = await get("?orderId=o1");
    expect(res.status).toBe(503);
    expect(res.body).toEqual(UNAVAILABLE);
    expect(errorLines()).toContain("[workbench-queue] unavailable (PrismaClientUnknownRequestError)");
  });

  it("the budget: a hung statement answers 503 at 3 s (fake timers), and the timer is cleared on success", async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate"] });
    install(seed(bulk(3)));
    db.$transaction.mockImplementation(() => new Promise(() => undefined));
    const pending = get();
    await jest.advanceTimersByTimeAsync(QUEUE_BUDGET_MS - 1);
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
    expect(errorLines()).toContain("[workbench-queue] unavailable (QueueBudgetExceeded)");

    // A read that succeeds leaves no timer behind.
    install(seed(bulk(3)));
    const ok = await get();
    expect(ok.status).toBe(200);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("the budget is checked between chunks: past the deadline, the next chunk never starts (G1-18)", async () => {
    install(seed(bulk(201)));
    const realTransaction = db.$transaction.getMockImplementation()!;
    db.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown, options: unknown) => {
      const result = await realTransaction(fn, options);
      jest.setSystemTime(NOW.getTime() + QUEUE_BUDGET_MS + 500);
      return result;
    });
    const res = await get();
    expect(res.status).toBe(503);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(errorLines()).toContain("[workbench-queue] unavailable (QueueBudgetExceeded)");
  });
});

// ---------------------------------------------------------------------------
// PII (G2s-10)
// ---------------------------------------------------------------------------

describe("PII: every reply's key set is the seam's exact allowlist, in all four modes (G2s-10)", () => {
  function expectRow(row: Record<string, unknown>, rowKeys: readonly string[]): void {
    expect(sortedKeys(row)).toEqual(sorted(rowKeys));
    expect(sortedKeys(row.store as object)).toEqual(sorted(QUEUE_STORE_KEYS));
    expect(sortedKeys(row.deduction as object)).toEqual(sorted(QUEUE_DEDUCTION_KEYS));
  }

  function expectNoSecrets(body: unknown): void {
    const text = JSON.stringify(body);
    for (const marker of SECRET_MARKERS) expect(text).not.toContain(marker);
  }

  beforeEach(() => {
    install(seed(mixedQueue()));
  });

  it("to-pack", async () => {
    const { body } = await get();
    expect(sortedKeys(body)).toEqual(sorted(QUEUE_LIST_REPLY_KEYS));
    expect(sortedKeys(body.counts)).toEqual(sorted(QUEUE_COUNTS_KEYS));
    expect(sortedKeys(body.definitions)).toEqual(sorted(QUEUE_DEFINITIONS_KEYS));
    expect(body.orders.length).toBeGreaterThan(0);
    for (const row of body.orders) expectRow(row, QUEUE_ROW_KEYS);
    expectNoSecrets(body);
  });

  it("older", async () => {
    const { body } = await get("?view=older");
    expect(sortedKeys(body)).toEqual(sorted(QUEUE_LIST_REPLY_KEYS));
    expect(body.orders.length).toBeGreaterThan(0);
    for (const row of body.orders) expectRow(row, QUEUE_ROW_KEYS);
    expectNoSecrets(body);
  });

  it("all", async () => {
    const { body } = await get("?view=all");
    expect(sortedKeys(body)).toEqual(sorted(QUEUE_ALL_REPLY_KEYS));
    expect(body.orders.length).toBeGreaterThan(0);
    for (const row of body.orders) expectRow(row, QUEUE_ALL_ROW_KEYS);
    expectNoSecrets(body);
  });

  it("order", async () => {
    const { body } = await get("?orderId=partly-new");
    expect(sortedKeys(body)).toEqual(sorted(QUEUE_ORDER_REPLY_KEYS));
    expectRow(body.order, QUEUE_ORDER_ROW_KEYS);
    expectNoSecrets(body);
  });

  // F3 S1R-a2 FR1 (CR-5): a FILTERED list reply. Its rows and every other key
  // carry no secret, the company id included; the echo is the one place a
  // company id is served, and it is exactly the caller's applied memberships
  // (a non-member named beside them never appears).
  it.each([
    ["to-pack", "?companies=co-other,co-a"],
    ["older", "?view=older&companies=co-other,co-a"],
  ])("%s, filtered: the allowlist, no secret outside the echo (CO_A kept), and the echo is the applied memberships", async (_view, query) => {
    const { status, body } = await get(query);
    expect(status).toBe(200);
    expect(sortedKeys(body)).toEqual(sorted(QUEUE_LIST_REPLY_KEYS));
    expect(sortedKeys(body.companyFilter)).toEqual(sorted(QUEUE_COMPANY_FILTER_KEYS));
    expect(body.orders.length).toBeGreaterThan(0);
    for (const row of body.orders) expectRow(row, QUEUE_ROW_KEYS);
    expect(SECRET_MARKERS).toContain(CO_A);
    expectNoSecrets({ ...body, companyFilter: null });

    // The caller's own memberships that the request named: MEMBER is in co-a and co-b, and asked for co-other and co-a.
    const memberships = (await db.userCompany.findMany.mock.results[0].value) as Array<{ companyId: string }>;
    const applied = memberships.map((m) => m.companyId).filter((id) => ["co-other", CO_A].includes(id)).sort();
    expect(applied).toEqual([CO_A]);
    expect(body.companyFilter).toEqual({ ids: applied, of: 2 });
    expect(JSON.stringify(body)).not.toContain(CO_OTHER);
  });

  it("the fixtures really carry the PII the replies must not (the scan is not vacuous)", async () => {
    await get("?view=all");
    const served = JSON.stringify(await db.externalOrder.findMany.mock.results[0].value);
    for (const marker of SECRET_MARKERS) expect(served).toContain(marker);
  });
});

// ---------------------------------------------------------------------------
// R2-1: the injected client carries every read
// ---------------------------------------------------------------------------

describe("R2-1 — every read of the queue core rides the injected client, never the singleton", () => {
  /** A second fake, with its OWN recording fns over the same in-memory data. */
  function separateClient() {
    const wrap = (fn: Fn) => jest.fn(fn.getMockImplementation());
    const other: Record<string, any> = {
      userCompany: { findMany: wrap(db.userCompany.findMany), findFirst: wrap(db.userCompany.findFirst) },
      externalOrder: { findMany: wrap(db.externalOrder.findMany), findUnique: wrap(db.externalOrder.findUnique) },
      externalOrderItem: { findMany: wrap(db.externalOrderItem.findMany) },
      product: { findMany: wrap(db.product.findMany) },
      $queryRaw: wrap(db.$queryRaw),
    };
    other.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(other));
    return other;
  }

  const singletonFns = () => [
    db.userCompany.findMany,
    db.userCompany.findFirst,
    db.externalOrder.findMany,
    db.externalOrder.findUnique,
    db.externalOrderItem.findMany,
    db.product.findMany,
    db.$queryRaw,
    db.$transaction,
  ];

  it.each([
    ["to-pack", { mode: "to-pack" as const }],
    ["older", { mode: "older" as const }],
    ["all", { mode: "all" as const }],
    ["order (a member: the membership check)", { mode: "order" as const, orderId: "partly-new" }],
  ])("%s: the singleton is never touched", async (_label, args) => {
    install(seed(mixedQueue()));
    const other = separateClient();
    const reply: any = await readWorkbenchQueue(other as any, { user: MEMBER, now: NOW, ...args });
    expect(reply.scope).toBe("ok");
    for (const fn of singletonFns()) expect(fn).not.toHaveBeenCalled();
    // ...and the injected client really did the reading, memberships included.
    expect(other.$transaction).toHaveBeenCalled();
    if (args.mode === "order") expect(other.userCompany.findFirst).toHaveBeenCalledTimes(1);
    else expect(other.userCompany.findMany).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// The order-mode shape guard (R2-2)
// ---------------------------------------------------------------------------

describe("isQueueOrderReply (R2-2)", () => {
  it("accepts the route's own reply and the fixture builder's", async () => {
    install(seed(mixedQueue()));
    for (const id of ["pack-new", "partly-new", "refused", "done", "refunded"]) {
      const { body } = await get(`?orderId=${id}`);
      expect(isQueueOrderReply(body)).toBe(true);
    }
    expect(isQueueOrderReply(makeQueueOrderReply())).toBe(true);
    expect(isQueueOrderReply(makeQueueOrderReply({ elsewhereByProduct: null, bucket: "unknown" }))).toBe(true);
  });

  it("[F3 S1R-a FV-1, FV-6] owedUnits is a count, null, or ABSENT (an S1 server's reply is still an order reply)", () => {
    const withOwed = (owedUnits: unknown) => {
      const reply: any = makeQueueOrderReply();
      reply.order.deduction = { ...reply.order.deduction, owedUnits };
      return reply;
    };
    expect(isQueueOrderReply(withOwed(0))).toBe(true);
    expect(isQueueOrderReply(withOwed(4))).toBe(true);
    expect(isQueueOrderReply(withOwed(null))).toBe(true);
    const s1: any = makeQueueOrderReply();
    delete s1.order.deduction.owedUnits;
    expect("owedUnits" in s1.order.deduction).toBe(false);
    expect(isQueueOrderReply(s1)).toBe(true);
    // An undefined value reads as absent (JSON never carries one).
    expect(isQueueOrderReply(withOwed(undefined))).toBe(true);
  });

  it.each([
    ["null", null],
    ["a string", "ok"],
    ["an empty object", {}],
    ["an error envelope", { error: "The queue is unavailable right now.", code: "QUEUE_UNAVAILABLE" }],
    ["no order", { scope: "ok", generatedAt: "x" }],
    ["a list reply", { scope: "ok", generatedAt: "x", orders: [] }],
    ["scope no-memberships", { ...makeQueueOrderReply(), scope: "no-memberships" }],
    ["no deduction", { ...makeQueueOrderReply(), order: { ...makeQueueOrderReply().order, deduction: undefined } }],
    [
      "an unknown deduction state",
      {
        ...makeQueueOrderReply(),
        order: { ...makeQueueOrderReply().order, deduction: { ...makeQueueOrderReply().order.deduction, state: "most" } },
      },
    ],
    [
      "an unknown reason",
      {
        ...makeQueueOrderReply(),
        order: { ...makeQueueOrderReply().order, deduction: { ...makeQueueOrderReply().order.deduction, reasons: ["gone"] } },
      },
    ],
    [
      "a units string",
      {
        ...makeQueueOrderReply(),
        order: { ...makeQueueOrderReply().order, deduction: { ...makeQueueOrderReply().order.deduction, takenUnits: "2" } },
      },
    ],
    [
      "an owed string",
      {
        ...makeQueueOrderReply(),
        order: { ...makeQueueOrderReply().order, deduction: { ...makeQueueOrderReply().order.deduction, owedUnits: "2" } },
      },
    ],
    [
      "a negative owed figure",
      {
        ...makeQueueOrderReply(),
        order: { ...makeQueueOrderReply().order, deduction: { ...makeQueueOrderReply().order.deduction, owedUnits: -1 } },
      },
    ],
    [
      "a fractional owed figure",
      {
        ...makeQueueOrderReply(),
        order: { ...makeQueueOrderReply().order, deduction: { ...makeQueueOrderReply().order.deduction, owedUnits: 1.5 } },
      },
    ],
    ["no elsewhereByProduct", (() => { const r: any = makeQueueOrderReply(); delete r.order.elsewhereByProduct; return r; })()],
    ["a non-numeric elsewhere key", makeQueueOrderReply({ elsewhereByProduct: { abc: 1 } as any })],
    ["a negative elsewhere value", makeQueueOrderReply({ elsewhereByProduct: { 7: -1 } })],
    ["an unknown bucket", makeQueueOrderReply({ bucket: "lost" as any })],
    ["a negative line count", makeQueueOrderReply({ lineCount: -1 })],
    ["no store name", makeQueueOrderReply({ store: { integrationId: "i" } as any })],
    ["a non-boolean beforeLinking", makeQueueOrderReply({ beforeLinking: "no" as any })],
  ])("rejects %s", (_label, value) => {
    expect(isQueueOrderReply(value)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// F3 S1R-a: the skew pins, server side (plan Invariants "Skew (a)", F6)
// ---------------------------------------------------------------------------

describe("[F3 S1R-a skew (a)] the 828b2fa order guard, frozen verbatim, accepts every S1R order reply", () => {
  it("the real route's reply for every bucket, unknown and not-eligible included", async () => {
    install(
      seed([
        ...mixedQueue(),
        { id: "cancelled", orderNumber: "AB-6001", internalStatus: "cancelled", nativeStatus: "cancelled" },
      ]),
    );
    const buckets = new Set<string>();
    for (const order of [...mixedQueue(), { id: "cancelled" }]) {
      const { status, body } = await get(`?orderId=${order.id}`);
      expect(status).toBe(200);
      // The S1R reply carries what S1 never sent...
      expect(Object.prototype.hasOwnProperty.call(body.order.deduction, "owedUnits")).toBe(true);
      // ...and an S1 tab still reads it as an order reply.
      expect(s1IsQueueOrderReply(body)).toBe(true);
      buckets.add(body.order.bucket);
    }
    expect(Array.from(buckets).sort()).toEqual(["done", "not-eligible", "partly", "to-pack", "unknown"]);
  });

  it("the fixture builder's order reply, with each owedUnits shape the S1R server sends", () => {
    for (const owedUnits of [0, 3, null]) {
      const reply = makeQueueOrderReply({ deduction: { ...makeQueueOrderReply().order.deduction, owedUnits } });
      expect(s1IsQueueOrderReply(reply)).toBe(true);
    }
  });

  it("the frozen guard is the real S1 guard: it still rejects what S1 rejected (not vacuous)", () => {
    expect(s1IsQueueOrderReply(null)).toBe(false);
    expect(s1IsQueueOrderReply({ ...makeQueueOrderReply(), scope: "no-memberships" })).toBe(false);
    expect(s1IsQueueOrderReply(makeQueueOrderReply({ bucket: "lost" as any }))).toBe(false);
    const noTaken: any = makeQueueOrderReply();
    delete noTaken.order.deduction.takenUnits;
    expect(s1IsQueueOrderReply(noTaken)).toBe(false);
  });
});

describe("[F3 S1R-a F6] makeS1ListReply builds the S1 shape the client's rollback pins stand on", () => {
  const PARTLY = makeQueueRow({
    id: "p-1",
    bucket: "partly",
    deduction: { ...makeQueueRow().deduction, state: "partly", reasons: ["owed"], takenUnits: 1, owedUnits: 1 },
  });
  const UNKNOWN = makeQueueRow({
    id: "u-1",
    bucket: "unknown",
    deduction: { ...makeQueueRow().deduction, state: "unknown", reasons: ["match-error"], takenUnits: null, owedUnits: null, elsewhereUnits: null },
  });

  it("no counts.unknown (counted in partly, as S1 did), no definitions.unknown, no owedUnits on any row", () => {
    const orders = [makeQueueRow(), PARTLY, UNKNOWN];
    const s1r = makeQueueListReply({ orders, counts: { toPack: 1, partly: 1, older: 2, unknown: 1 } });
    const s1: any = makeS1ListReply({ orders, counts: { toPack: 1, partly: 1, older: 2, unknown: 1 } });
    expect(s1.counts).toEqual({ toPack: 1, partly: 2, older: 2 });
    expect(Object.keys(s1.definitions).sort()).toEqual(["older", "partly", "toPack"]);
    expect(s1.definitions.toPack).toBe("Paid orders from the last 7 days with no deduction linked to them in this app.");
    for (const row of s1.orders) expect(Object.prototype.hasOwnProperty.call(row.deduction, "owedUnits")).toBe(false);
    // Nothing else moved: the rows are the S1R rows less that one key.
    expect(s1.orders.map((row: any) => row.id)).toEqual(["order-1", "p-1", "u-1"]);
    expect(s1.orders[2].deduction).toEqual({
      state: "unknown",
      reasons: ["match-error"],
      orderedUnits: 2,
      takenUnits: null,
      elsewhereUnits: null,
      untrackedLines: 0,
    });
    // The S1R builder it starts from is untouched (no shared object mutated).
    expect(s1r.orders[1].deduction.owedUnits).toBe(1);
    expect(PARTLY.deduction.owedUnits).toBe(1);
  });

  it("counts from the rows by default, and null for no-memberships", () => {
    const s1: any = makeS1ListReply({ orders: [makeQueueRow(), UNKNOWN] });
    expect(s1.counts).toEqual({ toPack: 1, partly: 1, older: 0 });
    expect((makeS1ListReply({ scope: "no-memberships", counts: null, orders: [] }) as any).counts).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// F3 S1R-a2: each user chooses which of their companies To pack shows
// (plan A2-1 to A2-3, REV 2.1 FV-3, FV-4, FV-8; spec §15.10)
// ---------------------------------------------------------------------------

/** VERBATIM (plan A2-1): the four 400 sentences. None repeats the input. */
const ZERO_IDS = "companies must name at least one company";
const TOO_MANY = "companies must name at most 20 companies";
const TOO_LONG = "each company id must be 1 to 191 characters";
const LIST_ONLY = "companies is only valid with view=to-pack or view=older";

/**
 * The member belongs to co-a and co-b; co-other is a company they are not a
 * member of. Unfiltered To pack: a-pack, a-partly, b-pack, b-unknown; Older:
 * a-older, b-older; x-pack never.
 */
function a2Queue(): OrderSpec[] {
  return [
    { id: "a-pack", companyId: CO_A, externalCreatedAt: ago(1 * DAY) },
    {
      id: "a-partly",
      companyId: CO_A,
      externalCreatedAt: ago(2 * DAY),
      items: [{ productId: 1, quantity: 5, fulfilledQty: 2 }],
      ledger: [{ productId: 1, out: 2 }],
    },
    { id: "a-older", companyId: CO_A, externalCreatedAt: ago(10 * DAY) },
    { id: "b-pack", companyId: CO_B, integrationId: INT_B, externalCreatedAt: ago(1 * DAY + 60_000) },
    // The matcher refuses a negative quantity: unknown (Couldn't check).
    { id: "b-unknown", companyId: CO_B, integrationId: INT_B, externalCreatedAt: ago(3 * DAY), items: [{ productId: 3, quantity: -1 }] },
    { id: "b-older", companyId: CO_B, integrationId: INT_B, externalCreatedAt: ago(20 * DAY) },
    { id: "x-pack", companyId: CO_OTHER, externalCreatedAt: ago(1 * DAY) },
  ];
}

/** Every argument any fake delegate was called with, as one string: a requested id must never appear in it. */
const everyReadArgument = () =>
  JSON.stringify(
    [
      db.userCompany.findMany,
      db.userCompany.findFirst,
      db.externalOrder.findMany,
      db.externalOrder.findUnique,
      db.externalOrder.findFirst,
      db.externalOrderItem.findMany,
      db.product.findMany,
      db.$queryRaw,
    ].map((fn) => fn.mock.calls),
  );

/** The companies every list read was scoped to (the ids read and every chunk's rows). */
const scopesRead = () =>
  db.externalOrder.findMany.mock.calls
    .map((c) => c[0].where?.companyId)
    .filter((scope) => scope !== undefined);

describe("[F3 S1R-a2 A2-1] the companies param: the four 400s, verbatim, before any read", () => {
  const ids21 = Array.from({ length: 21 }, (_, i) => `co-${i}`).join(",");
  const id192 = "c".repeat(192);

  it.each([
    ["an empty value", "?companies=", ZERO_IDS],
    ["only a comma", "?companies=,", ZERO_IDS],
    ["only a space", "?companies=%20", ZERO_IDS],
    ["commas and spaces", "?view=older&companies=%20,%20,", ZERO_IDS],
    ["21 ids", `?companies=${ids21}`, TOO_MANY],
    ["a 192-character id", `?companies=co-a,${id192}`, TOO_LONG],
    ["with view=all", "?view=all&companies=co-a", LIST_ONLY],
    ["with view=all and a cursor", "?view=all&cursor=o1&companies=co-a", LIST_ONLY],
    ["with orderId", "?orderId=o1&companies=co-a", LIST_ONLY],
  ])("%s: 400 %j", async (_label, query, message) => {
    install(seed(a2Queue()));
    const res = await get(query);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: message, code: QUEUE_ERROR_CODES.validation });
    expect(db.userCompany.findMany).not.toHaveBeenCalled();
    expect(db.externalOrder.findMany).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("a raw value over 4,000 characters is Zod's 400 (FV-8 step 1), not one of the four", async () => {
    const res = await get(`?companies=${",".repeat(4001)}`);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(QUEUE_ERROR_CODES.validation);
    expect([ZERO_IDS, TOO_MANY, TOO_LONG, LIST_ONLY]).not.toContain(res.body.error);
    // 4,000 commas pass Zod and reach the parser: zero ids.
    expect((await get(`?companies=${",".repeat(4000)}`)).body.error).toBe(ZERO_IDS);
    expect(db.userCompany.findMany).not.toHaveBeenCalled();
  });

  it("FV-8's precedence: the combination rule, then zero ids, then the count, then the length", async () => {
    expect((await get("?view=all&companies=")).body.error).toBe(LIST_ONLY);
    expect((await get("?orderId=o1&companies=,")).body.error).toBe(LIST_ONLY);
    // 21 ids, one of them too long: the count speaks.
    expect((await get(`?companies=${ids21},${id192}`)).body.error).toBe(TOO_MANY);
    // The older combination rules keep their own sentences ahead of it.
    expect((await get("?orderId=o1&view=to-pack&companies=co-a")).body.error).toBe(
      "orderId cannot be combined with view or cursor",
    );
    expect(db.userCompany.findMany).not.toHaveBeenCalled();
  });

  it("the bounds themselves are accepted: 20 ids, a 191-character id (each matching nothing: every membership, echo null)", async () => {
    install(seed(a2Queue()));
    const ids20 = Array.from({ length: 20 }, (_, i) => `co-${i}`).join(",");
    for (const query of [`?companies=${ids20}`, `?companies=${"c".repeat(191)}`]) {
      const res = await get(query);
      expect(res.status).toBe(200);
      expect(res.body.companyFilter).toBeNull();
      expect(ids(res.body.orders).sort()).toEqual(["a-pack", "a-partly", "b-pack", "b-unknown"]);
    }
  });

  it("split, trim, drop the empties, fold the duplicates, IN THAT ORDER: 21 entries that fold to 1 are accepted", async () => {
    install(seed(a2Queue()));
    const res = await get(`?companies=${Array.from({ length: 21 }, () => "%20co-b%20").join(",")},,`);
    expect(res.status).toBe(200);
    expect(res.body.companyFilter).toEqual({ ids: [CO_B], of: 2 });
    expect(ids(res.body.orders)).toEqual(["b-unknown", "b-pack"]);
  });

  it("a repeated param is last-wins (Object.fromEntries), documented and pinned", async () => {
    install(seed(a2Queue()));
    expect((await get("?companies=co-a&companies=co-b")).body.companyFilter).toEqual({ ids: [CO_B], of: 2 });
    expect((await get("?companies=co-b&companies=co-a")).body.companyFilter).toEqual({ ids: [CO_A], of: 2 });
    expect((await get("?companies=&companies=co-b")).status).toBe(200);
    // The last one is empty: the zero-ids 400, whatever came before it.
    const last = await get("?companies=co-b&companies=");
    expect(last.status).toBe(400);
    expect(last.body.error).toBe(ZERO_IDS);
  });

  it("absent: unchanged, and the echo is null", async () => {
    install(seed(a2Queue()));
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.companyFilter).toBeNull();
    expect(res.body.counts).toEqual({ toPack: 2, partly: 1, older: 2, unknown: 1 });
    expect(ids(res.body.orders)).toEqual(["b-unknown", "a-partly", "b-pack", "a-pack"]);
    expect(scopesRead()[0]).toEqual({ in: [CO_A, CO_B] });
  });
});

describe("[F3 S1R-a2 A2-2, A2-3] the core applies the caller's own memberships that exactly match, and never widens", () => {
  beforeEach(() => install(seed(a2Queue())));

  it("a member subset narrows the list AND the counts, and the echo is the applied set with `of`", async () => {
    const b = await get("?companies=co-b");
    expect(b.status).toBe(200);
    expect(ids(b.body.orders)).toEqual(["b-unknown", "b-pack"]);
    expect(b.body.counts).toEqual({ toPack: 1, partly: 0, older: 1, unknown: 1 });
    expect(b.body.companyFilter).toEqual({ ids: [CO_B], of: 2 });
    // The population itself is narrowed: the ids read names co-b only.
    expect(scopesRead()[0]).toEqual({ in: [CO_B] });

    const older = await get("?view=older&companies=co-a");
    expect(ids(older.body.orders)).toEqual(["a-older"]);
    expect(older.body.counts).toEqual({ toPack: 1, partly: 1, older: 1, unknown: 0 });
    expect(older.body.companyFilter).toEqual({ ids: [CO_A], of: 2 });
  });

  it("FV-4: never normalised. Every membership chosen echoes them all, sorted, with `of` (not null)", async () => {
    const res = await get("?companies=co-b,co-a");
    expect(res.body.companyFilter).toEqual({ ids: [CO_A, CO_B], of: 2 });
    expect(ids(res.body.orders)).toEqual(["b-unknown", "a-partly", "b-pack", "a-pack"]);
  });

  it("a non-member named WITH a member: only the member's orders, and the non-member is never in the echo", async () => {
    const res = await get("?companies=co-other,co-a");
    expect(ids(res.body.orders)).toEqual(["a-partly", "a-pack"]);
    expect(res.body.companyFilter).toEqual({ ids: [CO_A], of: 2 });
    expect(JSON.stringify(res.body)).not.toContain(CO_OTHER);
    expect(everyReadArgument()).not.toContain(CO_OTHER);
  });

  it.each([
    ["a non-member alone", "co-other"],
    ["a company that does not exist", "co-nowhere"],
    ["an upper-cased member id", "CO-A"],
    ["a member id with another case inside", "Co-b"],
  ])("%s: every membership, echo null, and no other company's orders", async (_label, requested) => {
    const res = await get(`?companies=${requested}`);
    expect(res.status).toBe(200);
    expect(res.body.companyFilter).toBeNull();
    expect(ids(res.body.orders)).toEqual(["b-unknown", "a-partly", "b-pack", "a-pack"]);
    expect(res.body.counts).toEqual({ toPack: 2, partly: 1, older: 2, unknown: 1 });
    expect(ids(res.body.orders)).not.toContain("x-pack");
    // No read is keyed by the requested id (OC-9), in any statement.
    expect(everyReadArgument()).not.toContain(requested);
    expect(scopesRead().every((scope) => JSON.stringify(scope) === JSON.stringify({ in: [CO_A, CO_B] }))).toBe(true);
  });

  it("the memberships read is the caller's own, once, never the explicit-company branch (OC-9)", async () => {
    await get("?companies=co-other");
    expect(db.userCompany.findMany).toHaveBeenCalledTimes(1);
    expect(db.userCompany.findMany).toHaveBeenCalledWith({ where: { userId: MEMBER.id }, select: { companyId: true } });
    expect(db.userCompany.findFirst).not.toHaveBeenCalled();
  });

  it("an admin is bound the same: a non-member company gives the admin's own memberships, echo null, never its orders", async () => {
    signIn(ADMIN);
    install(seed(a2Queue(), [{ userId: ADMIN.id, companyId: CO_A }]));
    const res = await get("?companies=co-other");
    expect(res.status).toBe(200);
    expect(res.body.companyFilter).toBeNull();
    expect(ids(res.body.orders)).toEqual(["a-partly", "a-pack"]);
    expect(everyReadArgument()).not.toContain(CO_OTHER);

    const mixed = await get("?companies=co-other,co-a");
    expect(mixed.body.companyFilter).toEqual({ ids: [CO_A], of: 1 });
    expect(ids(mixed.body.orders)).toEqual(["a-partly", "a-pack"]);
  });

  it("an admin with no memberships is no-memberships with a filter too, echo null", async () => {
    signIn(ADMIN);
    install(seed(a2Queue(), []));
    const res = await get("?companies=co-a");
    expect(res.body).toMatchObject({ scope: "no-memberships", counts: null, orders: [], companyFilter: null });
    expect(db.externalOrder.findMany).not.toHaveBeenCalled();
  });

  it("the search still filters in memory under a filter, and the counts stay the filtered queue's", async () => {
    const res = await get("?companies=co-b&search=pack");
    expect(ids(res.body.orders)).toEqual(["b-pack"]);
    expect(res.body.counts).toEqual({ toPack: 1, partly: 0, older: 1, unknown: 1 });
  });

  it("the filtered reply's key set is the seam's allowlist, the echo's too", async () => {
    const res = await get("?companies=co-b");
    expect(sortedKeys(res.body)).toEqual(sorted(QUEUE_LIST_REPLY_KEYS));
    expect(sortedKeys(res.body.companyFilter)).toEqual(sorted(QUEUE_COMPANY_FILTER_KEYS));
  });
});

describe("[F3 S1R-a2 A2-2, FV-8] the core's belts: a filter in all or order mode, or an empty one, is a 400 before any read", () => {
  beforeEach(() => install(seed(a2Queue())));

  const delegates = () => [
    db.userCompany.findMany,
    db.userCompany.findFirst,
    db.externalOrder.findMany,
    db.externalOrder.findUnique,
    db.externalOrder.findFirst,
    db.externalOrderItem.findMany,
    db.product.findMany,
    db.$queryRaw,
    db.$transaction,
  ];

  it.each([
    ["order mode", { mode: "order" as const, orderId: "a-pack", companyFilter: [CO_A] }, LIST_ONLY],
    // Above the order-mode branch: the belt speaks before "orderId is required".
    ["order mode without an orderId", { mode: "order" as const, companyFilter: [CO_A] }, LIST_ONLY],
    ["all", { mode: "all" as const, companyFilter: [CO_A] }, LIST_ONLY],
    ["all, empty", { mode: "all" as const, companyFilter: [] }, LIST_ONLY],
    ["to-pack, empty", { mode: "to-pack" as const, companyFilter: [] }, ZERO_IDS],
    ["older, empty", { mode: "older" as const, companyFilter: [] }, ZERO_IDS],
  ])("%s", async (_label, args, message) => {
    await expect(readWorkbenchQueue(db as any, { user: MEMBER, now: NOW, ...args })).rejects.toMatchObject({
      statusCode: 400,
      code: QUEUE_ERROR_CODES.validation,
      message,
    });
    for (const fn of delegates()) expect(fn).not.toHaveBeenCalled();
  });

  it("the core alone, the filter as asked: the same intersection as through the route", async () => {
    const reply: any = await readWorkbenchQueue(db as any, {
      user: MEMBER,
      now: NOW,
      mode: "to-pack",
      companyFilter: ["co-other", CO_B, "CO-A"],
    });
    expect(reply.companyFilter).toEqual({ ids: [CO_B], of: 2 });
    expect(ids(reply.orders)).toEqual(["b-unknown", "b-pack"]);
    // Without one, the echo is null.
    const plain: any = await readWorkbenchQueue(db as any, { user: MEMBER, now: NOW, mode: "to-pack" });
    expect(plain.companyFilter).toBeNull();
  });
});

describe("[F3 S1R-a2 Skew] the S1 and S1R-a1 list guards, frozen verbatim, accept every a2 list reply", () => {
  it("the real route's filtered, unfiltered and no-memberships replies", async () => {
    install(seed(a2Queue()));
    const replies = [
      (await get()).body,
      (await get("?companies=co-b")).body,
      (await get("?view=older&companies=co-a,co-b")).body,
      (await get("?companies=co-other")).body,
    ];
    signIn(STRANGER);
    replies.push((await get("?companies=co-a")).body);
    expect(replies.map((body) => body.companyFilter)).toEqual([
      null,
      { ids: [CO_B], of: 2 },
      { ids: [CO_A, CO_B], of: 2 },
      null,
      null,
    ]);
    for (const body of replies) {
      expect(s1IsListReply(body)).toBe(true);
      expect(a1IsListReply(body)).toBe(true);
    }
  });

  it("the frozen a1 guard is the real a1 guard: it still rejects what a1 rejected (not vacuous)", () => {
    expect(a1IsListReply({})).toBe(false);
    expect(a1IsListReply({ ...makeQueueListReply(), counts: { toPack: 1, partly: 0, older: 0, unknown: "1" } })).toBe(false);
    expect(a1IsListReply({ ...makeQueueListReply(), definitions: null })).toBe(false);
    expect(a1IsListReply(makeQueueListReply({ orders: [{ ...makeQueueRow(), id: 7 } as any] }))).toBe(false);
  });
});

describe("[F3 S1R-a2 FV-3] the builders: makeQueueListReply's echo defaults to null; the S1 and a1 shapes carry none", () => {
  it("makeQueueListReply: companyFilter null unless a case names it", () => {
    expect(makeQueueListReply().companyFilter).toBeNull();
    expect(makeQueueListReply({ companyFilter: { ids: ["c"], of: 2 } }).companyFilter).toEqual({ ids: ["c"], of: 2 });
  });

  it("makeS1ListReply deletes it, even when the case named one", () => {
    const s1 = makeS1ListReply({ companyFilter: { ids: ["c"], of: 2 } });
    expect(Object.prototype.hasOwnProperty.call(s1, "companyFilter")).toBe(false);
  });

  it("makeA1ListReply is today's reply without it, nothing else moved", () => {
    const orders = [makeQueueRow()];
    const a1: any = makeA1ListReply({ orders, companyFilter: { ids: ["c"], of: 2 } });
    expect(Object.prototype.hasOwnProperty.call(a1, "companyFilter")).toBe(false);
    const { companyFilter: _echo, ...rest } = makeQueueListReply({ orders });
    expect(a1).toEqual(rest);
    expect(a1IsListReply(a1)).toBe(true);
  });
});
