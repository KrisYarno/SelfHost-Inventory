/**
 * concurrency-gate/f3-workbench-explain.test.ts — THE ORDER EXPLAIN READ ON REAL
 * MYSQL (facelift F3 S1R-b, plan B-10 as amended by REV 2 R2-14(d)).
 *
 * The route suite (`__tests__/integration/api/f3-workbench-explain.test.ts`)
 * fakes Prisma and evaluates the row SQL's meaning in memory, so it proves the
 * core's logic and its projection, never the SQL. This file is the ONLY
 * real-database proof of the explain read:
 *
 *   - THE PARITY PIN (B-4): on one order carrying a cart, an adjust, a fulfil,
 *     a put-back, an admin-linked batch, a derived batch, a declined attempt's
 *     batch and a batchless put-back, beside every decoy the plan lists (a
 *     positive ADJUSTMENT, a negative CORRECTION, a COUNT, a STOCK_IN, a
 *     batchless SALE with delta < 0 and a TRANSFER pair, all stamped to the
 *     order) and a second order's rows in the SAME batch ids, the movements'
 *     per-product Σout / Σback EQUAL `deductedSideSql`'s `outUnits` /
 *     `correctedUnits` in both directions (the same product set, the same
 *     figures), with `truncated` false. The decoys are in neither.
 *   - THE PATH TABLE (B-6, FV-4) on real audit and attempt rows: each seeded
 *     batch's path and source, including another order's attempt on a shared
 *     batch counting as no attempt.
 *   - THE SCOPE (B-3): a member of another company gets the same 404 as a
 *     missing order; an admin with no memberships reads it; a differently-cased
 *     id answers with the canonical id (the table's `utf8mb4_unicode_ci`
 *     collation matches it; R2-7).
 *   - WRITE-FREE (B-9): `CHECKSUM TABLE` of `inventory_logs`, `audit_logs`,
 *     `order_attribution_attempts`, `external_orders` and `product_locations`
 *     is unchanged across every read this file makes.
 *
 * NOTHING HERE WRITES THROUGH THE APP. `readOrderExplain` is read-only; the
 * fixture goes in by direct `createMany` on this file's own client (no route)
 * and comes out in `afterAll` in FK order.
 *
 * THE BELT (the queue file's ritual, plan REV 3 R2-1). The explain core reads
 * only through the client it is handed, which here is `openClient()` (bound to
 * the throwaway database by `state.ts`'s refusal belt). `beforeAll` sets
 * `DATABASE_URL` from the harness state and calls `jest.resetModules()` BEFORE
 * the first app import, every app import is dynamic, and BOTH the injected
 * client and the `@/lib/prisma` singleton must answer `SELECT DATABASE()` with
 * the gate's database before a single row is written. It fails closed
 * otherwise.
 *
 * ISOLATION: users 9401-9404 and products 9401-9406 (no other gate file names
 * any 94xx id, grepped 2026-12-02), and every company, integration, order,
 * batch and transfer id prefixed `f3x-`. The ledger rows carry the gate's two
 * locations and this file's products only, and are deleted by product id; the
 * audit and attempt rows by their `f3x-` batch ids. No table-wide count another
 * gate file pins (`concurrency.test.ts`, `concurrency-4.test.ts`) is moved by
 * the time this file ends; the last test proves the residue is zero.
 *
 * AUTHORED IN M1, RUN BY THE ORCHESTRATOR (the disposable-fixture gate).
 */

import type { PrismaClient } from "@prisma/client";

import { openClient } from "./clients";
import { LOCATION_MAIN, LOCATION_SECOND } from "./seed";
import { GATE_DB_NAME, gateDatabaseUrl } from "./state";
import {
  EXPLAIN_MOVED_BY_KEYS,
  EXPLAIN_MOVEMENT_KEYS,
  EXPLAIN_PRODUCT_KEYS,
  EXPLAIN_REPLY_KEYS,
} from "../__tests__/fixtures/workbench-explain";

type ExplainModule = typeof import("@/lib/workbench/explain");
type PopulationModule = typeof import("@/lib/reconciliation/population");
type PiiModule = typeof import("@/lib/reconciliation/pii");

let explain: ExplainModule;
let population: PopulationModule;
let pii: PiiModule;
let client: PrismaClient;
let singleton: PrismaClient;

// --------------------------------------------------------------------------
// The fixture
// --------------------------------------------------------------------------

const NOW = new Date("2026-12-02T12:00:00.000Z");
const HOUR = 3_600_000;
/** The i-th moment of the fixture's day, oldest first. */
const T = (i: number) => new Date(NOW.getTime() - (24 - i) * HOUR);

const COMPANY = "f3x-company";
const COMPANY_X = "f3x-company-x";
const COMPANY_IDS = [COMPANY, COMPANY_X];
const INT = "f3x-int";
const INT_X = "f3x-int-x";
const INTEGRATION_IDS = [INT, INT_X];

const ORDER = "f3x-order";
/** A second order of the same company whose rows sit in the SAME batch ids. */
const ORDER_2 = "f3x-order-2";
const ORDER_IDS = [ORDER, ORDER_2];

/** Belongs to COMPANY; moves stock and reads. */
const MEMBER = { id: 9401, isAdmin: false };
/** Belongs to COMPANY_X only. */
const FOREIGN = { id: 9402, isAdmin: false };
/** No memberships at all. */
const ADMIN = { id: 9403, isAdmin: true };
/** Belongs to COMPANY; moves stock. */
const PACKER = { id: 9404, isAdmin: false };
const USER_IDS = [MEMBER.id, FOREIGN.id, ADMIN.id, PACKER.id];
const username = (id: number) => `f3x-user-${id}`;

const P = { a: 9401, b: 9402, c: 9403, d: 9404, e: 9405, transfer: 9406 } as const;
const PRODUCT_IDS: number[] = Object.values(P);
const productName = (id: number) => `F3X product ${id}`;

/** Seeded so the projection has something to leave out. */
const PII_MARKERS = [
  "f3x-customer-secret",
  "f3x-payload-secret",
  "f3x-audit-details-secret",
  "f3x-attempt-details-secret",
  "@concurrency.invalid",
  "f3x-store-url-secret",
];

const B = {
  cart: "f3x-b-cart",
  adjust: "f3x-b-adjust",
  fulfil: "f3x-b-fulfil",
  putBack: "f3x-b-putback",
  manual: "f3x-b-manual",
  derived: "f3x-b-derived",
  declined: "f3x-b-declined",
} as const;

type LedgerSpec = {
  order: string | null;
  batchId: string | null;
  productId: number;
  delta: number;
  logType: "SALE" | "ADJUSTMENT" | "CORRECTION" | "COUNT" | "STOCK_IN" | "TRANSFER";
  userId: number | null;
  at: Date;
  locationId?: number;
  transferId?: string;
};

const LEDGER: LedgerSpec[] = [
  // The counted rows of ORDER.
  { order: ORDER, batchId: B.cart, productId: P.a, delta: -2, logType: "SALE", userId: MEMBER.id, at: T(1) },
  { order: ORDER, batchId: B.adjust, productId: P.b, delta: -1, logType: "ADJUSTMENT", userId: PACKER.id, at: T(2) },
  { order: ORDER, batchId: B.fulfil, productId: P.a, delta: -3, logType: "SALE", userId: MEMBER.id, at: T(3) },
  { order: ORDER, batchId: B.fulfil, productId: P.c, delta: -1, logType: "SALE", userId: MEMBER.id, at: T(3) },
  { order: ORDER, batchId: B.putBack, productId: P.a, delta: 1, logType: "CORRECTION", userId: MEMBER.id, at: T(4) },
  { order: ORDER, batchId: B.manual, productId: P.d, delta: -2, logType: "ADJUSTMENT", userId: PACKER.id, at: T(5) },
  { order: ORDER, batchId: B.derived, productId: P.e, delta: -1, logType: "SALE", userId: null, at: T(6) },
  { order: ORDER, batchId: B.declined, productId: P.e, delta: -1, logType: "ADJUSTMENT", userId: MEMBER.id, at: T(7) },
  { order: ORDER, batchId: null, productId: P.b, delta: 1, logType: "CORRECTION", userId: PACKER.id, at: T(8) },
  // The decoys, stamped to ORDER: neither side counts any of them.
  { order: ORDER, batchId: "f3x-d-posadj", productId: P.a, delta: 5, logType: "ADJUSTMENT", userId: MEMBER.id, at: T(9) },
  { order: ORDER, batchId: "f3x-d-negcorr", productId: P.a, delta: -1, logType: "CORRECTION", userId: MEMBER.id, at: T(10) },
  { order: ORDER, batchId: "f3x-d-count", productId: P.b, delta: -2, logType: "COUNT", userId: MEMBER.id, at: T(11) },
  { order: ORDER, batchId: "f3x-d-stockin", productId: P.b, delta: 3, logType: "STOCK_IN", userId: MEMBER.id, at: T(12) },
  { order: ORDER, batchId: null, productId: P.c, delta: -4, logType: "SALE", userId: MEMBER.id, at: T(13) },
  {
    order: ORDER,
    batchId: "f3x-d-transfer",
    productId: P.transfer,
    delta: -2,
    logType: "TRANSFER",
    userId: MEMBER.id,
    at: T(14),
    locationId: LOCATION_MAIN,
    transferId: "f3x-transfer-1",
  },
  {
    order: ORDER,
    batchId: "f3x-d-transfer",
    productId: P.transfer,
    delta: 2,
    logType: "TRANSFER",
    userId: MEMBER.id,
    at: T(14),
    locationId: LOCATION_SECOND,
    transferId: "f3x-transfer-1",
  },
  // ORDER_2's rows in the SAME batch ids: never ORDER's.
  { order: ORDER_2, batchId: B.cart, productId: P.a, delta: -7, logType: "SALE", userId: PACKER.id, at: T(1) },
  { order: ORDER_2, batchId: B.adjust, productId: P.b, delta: -2, logType: "ADJUSTMENT", userId: PACKER.id, at: T(2) },
  { order: ORDER_2, batchId: B.putBack, productId: P.a, delta: 3, logType: "CORRECTION", userId: PACKER.id, at: T(4) },
  // Unstamped rows of a seeded batch: neither order's.
  { order: null, batchId: B.cart, productId: P.c, delta: -9, logType: "SALE", userId: MEMBER.id, at: T(1) },
];

type AttemptSpec = {
  batchId: string;
  source: string;
  outcome: "attributed" | "declined" | "none";
  evidence: string | null;
  reason: string | null;
  orderRecordId: string | null;
  at: Date;
};

const ATTEMPTS: AttemptSpec[] = [
  { batchId: B.cart, source: "live-deduct", outcome: "attributed", evidence: "selected", reason: null, orderRecordId: ORDER, at: T(1) },
  {
    batchId: B.adjust,
    source: "live-adjust",
    outcome: "attributed",
    evidence: "reference-resolved",
    reason: null,
    orderRecordId: ORDER,
    at: T(2),
  },
  {
    batchId: B.fulfil,
    source: "fulfillment",
    outcome: "attributed",
    evidence: "fulfillment",
    reason: null,
    orderRecordId: ORDER,
    at: T(3),
  },
  // The manual batch: a live-adjust that found no order, then an admin linked it.
  {
    batchId: B.manual,
    source: "live-adjust",
    outcome: "none",
    evidence: null,
    reason: "no-reference-typed",
    orderRecordId: null,
    at: T(5),
  },
  {
    batchId: B.manual,
    source: "manual",
    outcome: "attributed",
    evidence: "manual",
    reason: null,
    orderRecordId: ORDER,
    at: new Date(T(5).getTime() + 60_000),
  },
  // FV-4: a declined attempt is no attempt.
  { batchId: B.declined, source: "live-adjust", outcome: "declined", evidence: null, reason: "unmatched", orderRecordId: null, at: T(7) },
];

async function seedFixture(): Promise<void> {
  await client.user.createMany({
    data: USER_IDS.map((id) => ({
      id,
      username: username(id),
      email: `f3x-user-${id}@concurrency.invalid`,
      isAdmin: id === ADMIN.id,
      isApproved: true,
      defaultLocationId: LOCATION_MAIN,
    })),
  });
  await client.company.createMany({
    data: [
      { id: COMPANY, name: "F3X Company", slug: "f3x-company" },
      { id: COMPANY_X, name: "F3X Company X", slug: "f3x-company-x" },
    ],
  });
  await client.userCompany.createMany({
    data: [
      { userId: MEMBER.id, companyId: COMPANY },
      { userId: PACKER.id, companyId: COMPANY },
      { userId: FOREIGN.id, companyId: COMPANY_X },
    ],
  });
  await client.integration.createMany({
    data: [
      { id: INT, companyId: COMPANY, platform: "WOOCOMMERCE", name: "F3X Store", storeUrl: "https://f3x-store-url-secret.invalid" },
      { id: INT_X, companyId: COMPANY_X, platform: "WOOCOMMERCE", name: "F3X Store X", storeUrl: "https://f3x-store-url-secret.invalid" },
    ],
  });
  // `lowStockThreshold` has NO default since lane 3, so every row names it (the
  // queue file's `productRestoreData` shape).
  await client.product.createMany({
    data: PRODUCT_IDS.map((id) => ({
      id,
      name: productName(id),
      baseName: null,
      unit: null,
      numericValue: null,
      location: LOCATION_MAIN,
      costPrice: null,
      retailPrice: null,
      lowStockThreshold: null,
    })),
  });
  await client.externalOrder.createMany({
    data: ORDER_IDS.map((id, index) => ({
      id,
      companyId: COMPANY,
      integrationId: INT,
      externalId: `ext-${id}`,
      orderNumber: `F3X-${1001 + index}`,
      internalStatus: "processing",
      nativeStatus: "processing",
      total: "12.34",
      rawPayload: { marker: "f3x-payload-secret" },
      customerName: "F3X Customer",
      customerEmail: "f3x-customer-secret@concurrency.invalid",
      externalCreatedAt: T(0),
      createdAt: T(0),
    })),
  });
  // Every row names the same keys (one INSERT shape); ids follow this order.
  await client.inventory_logs.createMany({
    data: LEDGER.map((row) => ({
      userId: row.userId,
      productId: row.productId,
      delta: row.delta,
      changeTime: row.at,
      locationId: row.locationId ?? LOCATION_MAIN,
      logType: row.logType,
      transferId: row.transferId ?? null,
      batchId: row.batchId,
      orderRecordId: row.order,
    })),
  });
  // The fulfil batch's own event, with details that must never reach a reply.
  await client.auditLog.createMany({
    data: [
      {
        userId: MEMBER.id,
        companyId: COMPANY,
        actionType: "EXTERNAL_ORDER_FULFILLMENT",
        entityType: "ExternalOrder",
        entityId: ORDER,
        batchId: B.fulfil,
        action: "f3x fulfil",
        details: { orderId: ORDER, marker: "f3x-audit-details-secret" },
      },
      // Another type under the cart batch: not a fulfilment.
      {
        userId: MEMBER.id,
        companyId: COMPANY,
        actionType: "INVENTORY_DEDUCT",
        entityType: "Product",
        entityId: String(P.a),
        batchId: B.cart,
        action: "f3x deduct",
        details: { marker: "f3x-audit-details-secret" },
      },
    ],
  });
  await client.orderAttributionAttempt.createMany({
    data: ATTEMPTS.map((attempt) => ({
      batchId: attempt.batchId,
      outcome: attempt.outcome,
      evidence: attempt.evidence,
      reason: attempt.reason,
      orderRecordId: attempt.orderRecordId,
      source: attempt.source,
      actorUserId: attempt.source === "manual" ? ADMIN.id : MEMBER.id,
      details: { marker: "f3x-attempt-details-secret" },
      attemptedAt: attempt.at,
    })),
  });
}

/** FK order. Every statement names this file's ids only. Idempotent. */
async function removeFixture(): Promise<void> {
  await client.inventory_logs.deleteMany({ where: { productId: { in: PRODUCT_IDS } } });
  await client.orderAttributionAttempt.deleteMany({ where: { batchId: { startsWith: "f3x-" } } });
  await client.auditLog.deleteMany({ where: { batchId: { startsWith: "f3x-" } } });
  await client.externalOrder.deleteMany({ where: { id: { startsWith: "f3x-" } } });
  await client.integration.deleteMany({ where: { id: { in: INTEGRATION_IDS } } });
  await client.userCompany.deleteMany({ where: { userId: { in: USER_IDS } } });
  await client.user.deleteMany({ where: { id: { in: USER_IDS } } });
  await client.product.deleteMany({ where: { id: { in: PRODUCT_IDS } } });
  await client.company.deleteMany({ where: { id: { in: COMPANY_IDS } } });
}

// --------------------------------------------------------------------------

beforeAll(async () => {
  // In order, for a reason: the singleton binds DATABASE_URL at construction,
  // so the URL is set and the registry cleared BEFORE the first app import.
  process.env.DATABASE_URL = gateDatabaseUrl();
  jest.resetModules();

  explain = await import("@/lib/workbench/explain");
  population = await import("@/lib/reconciliation/population");
  pii = await import("@/lib/reconciliation/pii");
  singleton = (await import("@/lib/prisma")).default;
  client = openClient();

  // FAIL CLOSED, before a single write.
  for (const [label, candidate] of [
    ["the injected client", client],
    ["the @/lib/prisma singleton", singleton],
  ] as const) {
    const rows = await candidate.$queryRawUnsafe<{ db: string | null }[]>("SELECT DATABASE() AS db");
    if (rows[0]?.db !== GATE_DB_NAME) {
      throw new Error(
        `${label} connected to "${rows[0]?.db}" instead of "${GATE_DB_NAME}" — refusing to seed or ` +
          "read the explain read against anything but the throwaway container",
      );
    }
  }

  await removeFixture();
  await seedFixture();
});

afterAll(async () => {
  try {
    if (client) await removeFixture();
  } finally {
    if (client) await client.$disconnect();
    if (singleton) await singleton.$disconnect();
  }
});

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------

const read = (user: { id: number; isAdmin: boolean }, orderId: string) =>
  explain.readOrderExplain(client, { user, orderId, now: NOW });

/** The reply as the wire carries it. */
const wire = (reply: unknown): any => JSON.parse(JSON.stringify(reply));
const sorted = (keys: readonly string[]) => [...keys].sort();

/** The five tables a read must never touch, by MySQL's own CHECKSUM TABLE. */
const CHECKSUMMED_TABLES = [
  "inventory_logs",
  "audit_logs",
  "order_attribution_attempts",
  "external_orders",
  "product_locations",
];

async function checksums(): Promise<Record<string, string>> {
  // CHECKSUM TABLE answers (Table, Checksum), but the raw client does not
  // key a non-SELECT statement's columns by those names, so the two values are
  // read by POSITION. A missing value still fails loudly (never a vacuous pass).
  const rows = await client.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `CHECKSUM TABLE ${CHECKSUMMED_TABLES.join(", ")}`,
  );
  const out: Record<string, string> = {};
  for (const row of rows) {
    const [table, checksum] = Object.values(row);
    if (typeof table !== "string" || checksum === null || checksum === undefined) {
      throw new Error(`no checksum in a CHECKSUM TABLE row with ${Object.keys(row).length} columns`);
    }
    out[table] = String(checksum);
  }
  expect(Object.keys(out)).toHaveLength(CHECKSUMMED_TABLES.length);
  return out;
}

type Figures = Record<number, { out: number; back: number }>;

/** Per product, Σout / Σback across the reply's movements. */
function explainFigures(reply: { movements: Array<{ products: Array<{ productId: number; out: number; back: number }> }> }): Figures {
  const figures: Figures = {};
  for (const movement of reply.movements) {
    for (const product of movement.products) {
      const f = (figures[product.productId] ??= { out: 0, back: 0 });
      f.out += product.out;
      f.back += product.back;
    }
  }
  return figures;
}

/** Per product, `deductedSideSql`'s two sums for one order, on the real database. */
async function deductedSideFigures(orderId: string): Promise<Figures> {
  const rows = await client.$queryRaw<Array<{ orderRecordId: string; productId: unknown; outUnits: unknown; correctedUnits: unknown }>>(
    population.deductedSideSql([orderId]),
  );
  const figures: Figures = {};
  for (const row of rows) {
    const out = Number(String(row.outUnits));
    const back = Number(String(row.correctedUnits));
    expect(Number.isFinite(out) && Number.isFinite(back)).toBe(true);
    figures[Number(row.productId)] = { out, back };
  }
  return figures;
}

// --------------------------------------------------------------------------

describe("the order explain read on real MySQL (plan B-10, R2-14(d))", () => {
  jest.setTimeout(120_000);

  let before: Record<string, string>;

  test("the baseline checksums are taken before any read", async () => {
    before = await checksums();
  });

  test("the parity pin: per product, the movements equal deductedSideSql in both directions (B-4)", async () => {
    for (const [orderId, expected] of [
      [
        ORDER,
        {
          [P.a]: { out: 5, back: 1 },
          [P.b]: { out: 1, back: 1 },
          [P.c]: { out: 1, back: 0 },
          [P.d]: { out: 2, back: 0 },
          [P.e]: { out: 2, back: 0 },
        },
      ],
      [
        ORDER_2,
        {
          [P.a]: { out: 7, back: 3 },
          [P.b]: { out: 2, back: 0 },
        },
      ],
    ] as const) {
      const reply = wire(await read(MEMBER, orderId));
      expect(reply.truncated).toBe(false);
      const fromExplain = explainFigures(reply);
      const fromSide = await deductedSideFigures(orderId);
      // Not vacuous: both sides say what the fixture says...
      expect(fromSide).toEqual(expected);
      // ...and they agree, the same product set and the same figures.
      expect(fromExplain).toEqual(fromSide);
      // The TRANSFER pair's product is in neither.
      expect(fromExplain[P.transfer]).toBeUndefined();
    }
  });

  test("the movements: one per batch, the batchless put-back last, each with its path (B-5, B-6, R2-8, FV-4)", async () => {
    const reply = wire(await read(MEMBER, ORDER));
    expect(reply.orderId).toBe(ORDER);
    expect(reply.movements.map((m: any) => [m.batchId, m.at, m.path, m.pathSource, m.movedBy, m.movedByUnavailable])).toEqual([
      [B.cart, T(1).toISOString(), "cart", "recorded", { username: username(MEMBER.id) }, null],
      [B.adjust, T(2).toISOString(), "adjust", "recorded", { username: username(PACKER.id) }, null],
      [B.fulfil, T(3).toISOString(), "fulfil", "recorded", { username: username(MEMBER.id) }, null],
      [B.putBack, T(4).toISOString(), "put-back", "recorded", { username: username(MEMBER.id) }, null],
      [B.manual, T(5).toISOString(), "admin-linked", "recorded", { username: username(PACKER.id) }, null],
      [B.derived, T(6).toISOString(), "cart", "derived", null, "not-recorded"],
      [B.declined, T(7).toISOString(), "adjust", "derived", { username: username(MEMBER.id) }, null],
      [null, T(8).toISOString(), "put-back", "derived", { username: username(PACKER.id) }, null],
    ]);
    // The fulfil batch's two products, in productId order, named.
    expect(reply.movements[2].products).toEqual([
      { productId: P.a, name: productName(P.a), out: 3, back: 0 },
      { productId: P.c, name: productName(P.c), out: 1, back: 0 },
    ]);
    // The shared cart batch holds only ORDER's row (not ORDER_2's, not the unstamped one).
    expect(reply.movements[0].products).toEqual([{ productId: P.a, name: productName(P.a), out: 2, back: 0 }]);
    // No decoy batch is a movement.
    for (const movement of reply.movements) expect(String(movement.batchId)).not.toMatch(/^f3x-d-/);
  });

  test("FV-4 on a shared batch: ORDER's attempt is no attempt for ORDER_2", async () => {
    const reply = wire(await read(MEMBER, ORDER_2));
    expect(reply.movements.map((m: any) => [m.batchId, m.path, m.pathSource])).toEqual([
      [B.cart, "cart", "derived"],
      [B.adjust, "adjust", "derived"],
      [B.putBack, "put-back", "recorded"],
    ]);
  });

  test("the key-walk on a real reply: the exact keys, no forbidden key, no seeded secret (B-8)", async () => {
    const reply = wire(await read(MEMBER, ORDER));
    expect(sorted(Object.keys(reply))).toEqual(sorted(EXPLAIN_REPLY_KEYS));
    for (const movement of reply.movements) {
      expect(sorted(Object.keys(movement))).toEqual(sorted(EXPLAIN_MOVEMENT_KEYS));
      if (movement.movedBy !== null) expect(sorted(Object.keys(movement.movedBy))).toEqual(sorted(EXPLAIN_MOVED_BY_KEYS));
      for (const product of movement.products) expect(sorted(Object.keys(product))).toEqual(sorted(EXPLAIN_PRODUCT_KEYS));
    }
    expect(() => pii.assertNoPiiKeys(reply)).not.toThrow();
    const text = JSON.stringify(reply);
    for (const marker of PII_MARKERS) expect(text).not.toContain(marker);
    expect(text).not.toContain(COMPANY);
  });

  test("the scope: a foreign member and a missing order get the SAME 404; an admin reads it; a cased id answers canonically (B-3, R2-7)", async () => {
    const notFound = { statusCode: 404, code: "NOT_FOUND", message: "Order not found" };
    await expect(read(FOREIGN, ORDER)).rejects.toMatchObject(notFound);
    await expect(read(MEMBER, "f3x-no-such-order")).rejects.toMatchObject(notFound);

    const member = wire(await read(MEMBER, ORDER));
    expect(wire(await read(ADMIN, ORDER))).toEqual(member);

    // utf8mb4_unicode_ci matches the upper-cased id; the reply names the row's own id.
    const cased = wire(await read(MEMBER, ORDER.toUpperCase()));
    expect(cased.orderId).toBe(ORDER);
    expect(cased).toEqual(member);
  });

  test("an overflow on real rows: truncated and no movements (R2-9)", async () => {
    const reply = wire(await explain.readOrderExplain(client, { user: MEMBER, orderId: ORDER, now: NOW }, { rowLimit: 3 }));
    expect(reply).toEqual({ scope: "ok", generatedAt: NOW.toISOString(), orderId: ORDER, truncated: true, movements: [] });
  });

  test("write-free: the five tables' checksums are unchanged by every read above (B-9)", async () => {
    expect(before).toBeDefined();
    expect(await checksums()).toEqual(before);
  });

  test("the fixture leaves nothing behind (no table-wide count another file pins can move)", async () => {
    await removeFixture();
    const residue = await Promise.all([
      client.inventory_logs.count({ where: { productId: { in: PRODUCT_IDS } } }),
      client.orderAttributionAttempt.count({ where: { batchId: { startsWith: "f3x-" } } }),
      client.auditLog.count({ where: { batchId: { startsWith: "f3x-" } } }),
      client.externalOrder.count({ where: { id: { startsWith: "f3x-" } } }),
      client.integration.count({ where: { id: { in: INTEGRATION_IDS } } }),
      client.userCompany.count({ where: { userId: { in: USER_IDS } } }),
      client.user.count({ where: { id: { in: USER_IDS } } }),
      client.product.count({ where: { id: { in: PRODUCT_IDS } } }),
      client.company.count({ where: { id: { in: COMPANY_IDS } } }),
    ]);
    expect(residue).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });
});
