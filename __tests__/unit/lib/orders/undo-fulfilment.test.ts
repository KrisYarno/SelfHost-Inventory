/**
 * @jest-environment node
 *
 * Undo fulfilment M1a (plan 2026-12-07-undo-fulfilment REV 1.4, U-1 as
 * amended by UF-G1R-1, UF-G1R-2, UF-OCR-4, UF-OCR-5, UF-OCR-11; K-7) — THE
 * SHARED HELPER, `deriveUndoFulfilment(tx, args)`, on a FAKE transaction
 * client. The route suite (`__tests__/integration/api/undo-fulfilment-read.test.ts`)
 * covers the scope, the cancelled rule, the budget and the wire; real MySQL is
 * `concurrency-gate/undo-fulfilment-read.test.ts`.
 *
 * THE FAKE IS A CALL-RECORDING IN-MEMORY LEDGER WITH READ DELEGATES ONLY and
 * NO `$transaction`: the helper opens no transaction of its own (UF-G1R-5),
 * and a write would be a TypeError. The row read checks it was sent exactly
 * `undoRowsSql`'s text and then evaluates that SQL's meaning over the fake
 * ledger (the population OR a positive CORRECTION, this order only, time then
 * id, the bound limit), the explain suite's idiom.
 *
 * THE FAKE IGNORES `select` ON PURPOSE: every item it returns carries its
 * `variantName`, SKU and price, so a line name built from anything but `name`
 * shows up here (UF-OCR-11).
 *
 * The ledger is built from WRITER-SHAPED helpers: `fulfil` (SALE rows plus the
 * fulfil route's `EXTERNAL_ORDER_FULFILLMENT` event and its `fulfillment`
 * attempt, under one batch), `unfulfil` (CORRECTION rows plus
 * `EXTERNAL_ORDER_UNFULFILLMENT` under one batch, no attempt), `manualSale` /
 * `adjustRemove` (the workbench's and Adjust's stamped take-outs, a
 * `live-deduct` / `live-adjust` attempt) and `reverse` (the batch reverse's
 * CORRECTION rows under a NEW batch, `INVENTORY_BATCH_REVERSE`, no attempt).
 */

// The unfulfill route's own snapshot parser, REAL, behind a recording wrapper
// (the compiled module's exports cannot be spied on in place).
jest.mock("@/lib/external-orders/bundle-snapshot", () => {
  const actual = jest.requireActual("@/lib/external-orders/bundle-snapshot");
  return { ...actual, resolveBundleComponents: jest.fn(actual.resolveBundleComponents) };
});

import { Prisma } from "@prisma/client";

import { resolveBundleComponents } from "@/lib/external-orders/bundle-snapshot";
import { deductedSideSql, rowWhereSql } from "@/lib/reconciliation/population";
import {
  UNDO_ATTEMPT_SELECT,
  UNDO_AUDIT_SELECT,
  UNDO_COMPLETENESS_SELECT,
  UNDO_ITEM_SELECT,
  UNDO_LOCATION_SELECT,
  UNDO_ORDER_SELECT,
  UNDO_PRODUCT_SELECT,
  UNDO_ROW_LIMIT,
  deriveUndoFulfilment,
  undoRowsSql,
  type UndoReader,
} from "@/lib/orders/undo-fulfilment";

// ---------------------------------------------------------------------------
// The fake ledger
// ---------------------------------------------------------------------------

const ORDER = "o1";
const OTHER_ORDER = "o2";
const L1 = 1;
const L2 = 2;
const T0 = new Date("2026-12-01T09:00:00.000Z").getTime();

type FakeItem = {
  id: string;
  orderId: string;
  name: string;
  variantName: string | null;
  sku: string;
  price: string;
  quantity: number;
  fulfilledQty: number;
  isMapped: boolean;
  productLinkId: string | null;
  bundleComponentSnapshot: unknown;
  productLink: { internalProductId: number | null; isBundle: boolean } | null;
};
type FakeRow = {
  id: number;
  orderRecordId: string | null;
  batchId: string | null;
  productId: number;
  locationId: number | null;
  delta: number;
  logType: string;
  changeTime: Date;
};
type FakeAudit = {
  id: number;
  batchId: string | null;
  actionType: string;
  entityType: string;
  entityId: string | null;
  details: unknown;
};
type FakeAttempt = { id: number; batchId: string; evidence: string | null; attemptedAt: Date };

type Fake = {
  items: FakeItem[];
  rows: FakeRow[];
  audit: FakeAudit[];
  attempts: FakeAttempt[];
  products: Array<{ id: number; name: string; deletedAt: Date | null }>;
  locations: Array<{ id: number; name: string }>;
};

let fake: Fake;
let clock = 0;
const tick = () => new Date(T0 + ++clock * 60_000);

function freshFake(): Fake {
  clock = 0;
  return {
    items: [],
    rows: [],
    audit: [],
    attempts: [],
    products: Array.from({ length: 9 }, (_, i) => ({ id: i + 1, name: `Product ${i + 1}`, deletedAt: null })),
    locations: [
      { id: L1, name: "Main" },
      { id: L2, name: "Overflow" },
    ],
  };
}

type ItemSpec = {
  id: string;
  fulfilledQty: number;
  productId?: number | null;
  isMapped?: boolean;
  noLink?: boolean;
  bundle?: unknown;
  quantity?: number;
  name?: string;
  variantName?: string | null;
};

/** An order line. A single line maps to `productId`; `bundle` makes it a bundle with that raw snapshot. */
function item(spec: ItemSpec): void {
  const isBundle = spec.bundle !== undefined;
  fake.items.push({
    id: spec.id,
    orderId: ORDER,
    name: spec.name ?? `Line ${spec.id}`,
    variantName: spec.variantName === undefined ? "VARIANT-SECRET customer engraving" : spec.variantName,
    sku: "SKU-SECRET",
    price: "99.99",
    quantity: spec.quantity ?? Math.max(spec.fulfilledQty, 1),
    fulfilledQty: spec.fulfilledQty,
    isMapped: spec.isMapped ?? true,
    productLinkId: spec.noLink ? null : `link-${spec.id}`,
    bundleComponentSnapshot: isBundle ? spec.bundle : null,
    productLink: spec.noLink
      ? null
      : { internalProductId: isBundle ? null : spec.productId === undefined ? 1 : spec.productId, isBundle },
  });
}

type Take = { productId: number; locationId: number | null; units: number };

let nextRowId = 100;
let nextAuditId = 500;
let nextAttemptId = 700;

/** Ledger rows stamped to `order`; `null` is a row written before the rows were stamped to an order. */
function rows(batchId: string | null, takes: Take[], logType: string, sign: 1 | -1, order: string | null = ORDER): void {
  const at = tick();
  for (const take of takes) {
    fake.rows.push({
      id: nextRowId++,
      orderRecordId: order,
      batchId,
      productId: take.productId,
      locationId: take.locationId,
      delta: sign * take.units,
      logType,
      changeTime: at,
    });
  }
}

/** An audit event naming this order. The fulfil and unfulfill routes file theirs as `ORDER` events (FR1-2). */
function audit(batchId: string | null, actionType: string): void {
  fake.audit.push({
    id: nextAuditId++,
    batchId,
    actionType,
    entityType: actionType.startsWith("EXTERNAL_ORDER_") ? "ORDER" : "INVENTORY",
    entityId: ORDER,
    details: { orderId: ORDER, batchId },
  });
}

function attempt(batchId: string, evidence: string | null): void {
  fake.attempts.push({ id: nextAttemptId++, batchId, evidence, attemptedAt: tick() });
}

/** The fulfil route: SALE rows, its event and its attempt, under one batch. */
function fulfil(batchId: string, takes: Take[], actionType = "EXTERNAL_ORDER_FULFILLMENT"): void {
  rows(batchId, takes, "SALE", -1);
  audit(batchId, actionType);
  attempt(batchId, "fulfillment");
}

/** The unfulfill route: CORRECTION rows and its event under one batch; no attempt. */
function unfulfil(batchId: string, takes: Take[]): void {
  rows(batchId, takes, "CORRECTION", 1);
  audit(batchId, "EXTERNAL_ORDER_UNFULFILLMENT");
}

/** The workbench's manual leg (deduct-simple, order chip): SALE rows and a selected attempt. */
function manualSale(batchId: string, takes: Take[]): void {
  rows(batchId, takes, "SALE", -1);
  audit(batchId, "INVENTORY_BULK_UPDATE");
  attempt(batchId, "selected");
}

/** A linked hand removal (Adjust → Remove, order chip): ADJUSTMENT rows and a resolved attempt. */
function adjustRemove(batchId: string, takes: Take[]): void {
  rows(batchId, takes, "ADJUSTMENT", -1);
  attempt(batchId, "reference-resolved");
}

/** The batch reverse: CORRECTION rows under its NEW batch, its own event type, no attempt. */
function reverse(newBatchId: string, takes: Take[]): void {
  rows(newBatchId, takes, "CORRECTION", 1);
  audit(newBatchId, "INVENTORY_BATCH_REVERSE");
}

// ---------------------------------------------------------------------------
// The fake client
// ---------------------------------------------------------------------------

const ROWS_SQL_TEXT = undoRowsSql("x", 1).sql;
const isPopulation = (row: FakeRow) =>
  (row.logType === "SALE" || row.logType === "ADJUSTMENT") && row.delta < 0 && row.batchId !== null;
const isPositiveCorrection = (row: FakeRow) => row.logType === "CORRECTION" && row.delta > 0;

/** A read call's argument: the where the fake evaluates, plus what it records and ignores. */
type Args<W> = { where: W; select?: unknown; orderBy?: unknown };

function makeTx() {
  return {
    externalOrderItem: {
      findMany: jest.fn(async ({ where }: Args<{ orderId: string; fulfilledQty: { gt: number } }>) =>
        fake.items
          .filter((i) => i.orderId === where.orderId && i.fulfilledQty > where.fulfilledQty.gt)
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          .map((i) => ({ ...i })),
      ),
    },
    $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
      if (sql.sql !== ROWS_SQL_TEXT) throw new Error("fake $queryRaw: not the undo row SQL");
      const orderId = sql.values[0];
      const limit = sql.values[sql.values.length - 1] as number;
      return fake.rows
        .filter((row) => row.orderRecordId === orderId && (isPopulation(row) || isPositiveCorrection(row)))
        .sort((a, b) => a.changeTime.getTime() - b.changeTime.getTime() || a.id - b.id)
        .slice(0, limit)
        .map((row) => ({ ...row, reasonCode: "REASON-SECRET" }));
    }),
    // Two reads: the batches' evidence (by batch id) and the completeness read (by entity, FR1-2).
    auditLog: {
      findMany: jest.fn(
        async ({
          where,
          take,
        }: Args<{
          batchId?: { in: string[] };
          entityType?: string;
          entityId?: string;
          actionType: { in: string[] };
        }> & { take?: number }) =>
          fake.audit
            .filter(
              (row) =>
                (where.batchId === undefined || (row.batchId !== null && where.batchId.in.includes(row.batchId))) &&
                (where.entityType === undefined ||
                  (row.entityType === where.entityType && row.entityId === where.entityId)) &&
                where.actionType.in.includes(row.actionType),
            )
            .sort((a, b) => a.id - b.id)
            .slice(0, take)
            .map((row) => ({ ...row })),
      ),
    },
    orderAttributionAttempt: {
      findMany: jest.fn(async ({ where }: Args<{ batchId: { in: string[] } }>) =>
        fake.attempts
          .filter((row) => where.batchId.in.includes(row.batchId))
          .sort((a, b) => b.attemptedAt.getTime() - a.attemptedAt.getTime() || b.id - a.id)
          .map((row) => ({ ...row })),
      ),
    },
    product: {
      findMany: jest.fn(async ({ where }: Args<{ id: { in: number[] } }>) =>
        fake.products.filter((p) => where.id.in.includes(p.id)).map((p) => ({ ...p, sku: "SKU-SECRET" })),
      ),
    },
    location: {
      findMany: jest.fn(async ({ where }: Args<{ id: { in: number[] } }>) =>
        fake.locations.filter((l) => where.id.in.includes(l.id)).map((l) => ({ ...l })),
      ),
    },
  };
}

let tx: ReturnType<typeof makeTx>;

async function derive(rowLimit = UNDO_ROW_LIMIT) {
  return deriveUndoFulfilment(tx as unknown as UndoReader, { orderId: ORDER, rowLimit });
}

const single = (itemId: string, productId: number, locationId: number, maxUnits: number) => ({
  itemId,
  lineName: `Line ${itemId}`,
  productId,
  productName: `Product ${productId}`,
  components: null,
  locationId,
  locationName: locationId === L1 ? "Main" : "Overflow",
  maxUnits,
  isBundle: false,
});

const refusedLine = (itemId: string, reason: string) => ({ itemId, lineName: `Line ${itemId}`, reason });

const snapshot = (...components: Array<[productId: number, quantity: number]>) =>
  components.map(([internalProductId, quantity], sortOrder) => ({
    internalProductId,
    internalProductName: `Snapshot name ${internalProductId}`,
    quantity,
    sortOrder,
  }));

const parser = resolveBundleComponents as jest.MockedFunction<typeof resolveBundleComponents>;

beforeEach(() => {
  fake = freshFake();
  tx = makeTx();
  parser.mockClear();
});

// ---------------------------------------------------------------------------
// The SQL and the reads
// ---------------------------------------------------------------------------

describe("the row read", () => {
  it("renders the deducted side's own WHERE for one order, plus the location, oldest first, the limit bound", () => {
    const sql = undoRowsSql("ord-1", 1001);
    const folded = sql.sql.replace(/\s+/g, " ").trim();
    const population = rowWhereSql("l").sql;
    expect(folded).toBe(
      `SELECT l.id, l.batchId, l.productId, l.locationId, l.delta, l.logType FROM inventory_logs l ` +
        `WHERE l.orderRecordId = ? AND ((${population}) OR (l.logType = 'CORRECTION' AND l.delta > 0)) ` +
        `ORDER BY l.changeTime, l.id LIMIT ?`,
    );
    expect(sql.values[0]).toBe("ord-1");
    expect(sql.values[sql.values.length - 1]).toBe(1001);
    // The SAME clause deductedSideSql filters by (one definition of the two sides).
    expect(deductedSideSql(["ord-1"]).sql.replace(/\s+/g, " ")).toContain(
      `((${population}) OR (l.logType = 'CORRECTION' AND l.delta > 0))`,
    );
  });

  it.each([0, -1, 1.5, Number.NaN])("a limit of %p is a RangeError", (limit) => {
    expect(() => undoRowsSql("ord-1", limit)).toThrow(RangeError);
  });

  it("the helper reads the row limit + 1, and refuses a bad row limit before any read", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 1 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 1 }]);
    await derive(7);
    expect(tx.$queryRaw.mock.calls[0][0].values.at(-1)).toBe(8);

    tx = makeTx();
    await expect(derive(0)).rejects.toThrow(RangeError);
    expect(tx.externalOrderItem.findMany).not.toHaveBeenCalled();
  });

  it("a row the driver returns malformed (a non-integer delta) is a RangeError, never a guessed figure", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 1 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 1 }]);
    const real = tx.$queryRaw.getMockImplementation()!;
    tx.$queryRaw.mockImplementation(async (sql: Prisma.Sql) => {
      const out = await real(sql);
      (out[0] as any).delta = "not-a-number";
      return out;
    });
    await expect(derive()).rejects.toThrow(RangeError);
  });
});

describe("the reads: frozen selects passed by identity, ONE of each, no transaction", () => {
  it("the selects are the contract's allowlists, deep-frozen", () => {
    expect(UNDO_ORDER_SELECT).toEqual({
      id: true,
      companyId: true,
      orderNumber: true,
      internalStatus: true,
      nativeStatus: true,
      integration: { select: { name: true } },
    });
    expect(UNDO_ITEM_SELECT).toEqual({
      id: true,
      name: true,
      quantity: true,
      fulfilledQty: true,
      isMapped: true,
      productLinkId: true,
      bundleComponentSnapshot: true,
      productLink: { select: { internalProductId: true, isBundle: true } },
    });
    expect(UNDO_AUDIT_SELECT).toEqual({ batchId: true, actionType: true, entityId: true, details: true });
    expect(UNDO_COMPLETENESS_SELECT).toEqual({ batchId: true });
    expect(UNDO_ATTEMPT_SELECT).toEqual({ batchId: true, evidence: true });
    expect(UNDO_PRODUCT_SELECT).toEqual({ id: true, name: true, deletedAt: true });
    expect(UNDO_LOCATION_SELECT).toEqual({ id: true, name: true });
    for (const select of [
      UNDO_ORDER_SELECT,
      UNDO_ORDER_SELECT.integration,
      UNDO_ITEM_SELECT,
      UNDO_ITEM_SELECT.productLink,
      UNDO_AUDIT_SELECT,
      UNDO_COMPLETENESS_SELECT,
      UNDO_ATTEMPT_SELECT,
      UNDO_PRODUCT_SELECT,
      UNDO_LOCATION_SELECT,
    ]) {
      expect(Object.isFrozen(select)).toBe(true);
    }
    // No customer column on the line projection (UF-OCR-11).
    expect(Object.keys(UNDO_ITEM_SELECT)).not.toContain("variantName");
  });

  it("each read once (the audit table twice: the evidence, then the completeness read, FR1-2), in order, with the contract's where, order and select", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    manualSale("m1", [{ productId: 3, locationId: L1, units: 1 }]);
    await derive();

    for (const fn of [
      tx.externalOrderItem.findMany,
      tx.$queryRaw,
      tx.orderAttributionAttempt.findMany,
      tx.product.findMany,
      tx.location.findMany,
    ]) {
      expect(fn).toHaveBeenCalledTimes(1);
    }
    expect(tx.auditLog.findMany).toHaveBeenCalledTimes(2);
    const order = [
      tx.externalOrderItem.findMany.mock.invocationCallOrder[0],
      tx.$queryRaw.mock.invocationCallOrder[0],
      tx.auditLog.findMany.mock.invocationCallOrder[0],
      tx.orderAttributionAttempt.findMany.mock.invocationCallOrder[0],
      tx.auditLog.findMany.mock.invocationCallOrder[1],
      tx.product.findMany.mock.invocationCallOrder[0],
      tx.location.findMany.mock.invocationCallOrder[0],
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);

    expect(tx.externalOrderItem.findMany).toHaveBeenCalledWith({
      where: { orderId: ORDER, fulfilledQty: { gt: 0 } },
      orderBy: { id: "asc" },
      select: UNDO_ITEM_SELECT,
    });
    expect(tx.externalOrderItem.findMany.mock.calls[0][0].select).toBe(UNDO_ITEM_SELECT);
    expect(tx.auditLog.findMany.mock.calls[0][0]).toEqual({
      where: {
        batchId: { in: ["f1", "m1"] },
        actionType: {
          in: ["EXTERNAL_ORDER_FULFILLMENT", "EXTERNAL_ORDER_PARTIAL_FULFILLMENT", "EXTERNAL_ORDER_UNFULFILLMENT"],
        },
      },
      orderBy: { id: "asc" },
      select: UNDO_AUDIT_SELECT,
    });
    expect(tx.auditLog.findMany.mock.calls[0][0].select).toBe(UNDO_AUDIT_SELECT);
    // FR1-2: the order's own events, by entity, batch ids only, under the row limit.
    expect(tx.auditLog.findMany.mock.calls[1][0]).toEqual({
      where: {
        entityType: "ORDER",
        entityId: ORDER,
        actionType: {
          in: ["EXTERNAL_ORDER_FULFILLMENT", "EXTERNAL_ORDER_PARTIAL_FULFILLMENT", "EXTERNAL_ORDER_UNFULFILLMENT"],
        },
      },
      orderBy: { id: "asc" },
      take: UNDO_ROW_LIMIT + 1,
      select: UNDO_COMPLETENESS_SELECT,
    });
    expect(tx.auditLog.findMany.mock.calls[1][0].select).toBe(UNDO_COMPLETENESS_SELECT);
    expect(tx.orderAttributionAttempt.findMany).toHaveBeenCalledWith({
      where: { batchId: { in: ["f1", "m1"] } },
      orderBy: [{ attemptedAt: "desc" }, { id: "desc" }],
      select: UNDO_ATTEMPT_SELECT,
    });
    expect(tx.orderAttributionAttempt.findMany.mock.calls[0][0].select).toBe(UNDO_ATTEMPT_SELECT);
    // Only the products the lines expect (never the manual leg's 3).
    expect(tx.product.findMany).toHaveBeenCalledWith({ where: { id: { in: [1] } }, select: UNDO_PRODUCT_SELECT });
    expect(tx.product.findMany.mock.calls[0][0].select).toBe(UNDO_PRODUCT_SELECT);
    expect(tx.location.findMany).toHaveBeenCalledWith({ where: { id: { in: [L1] } }, select: UNDO_LOCATION_SELECT });
    expect(tx.location.findMany.mock.calls[0][0].select).toBe(UNDO_LOCATION_SELECT);
    // The helper opens no transaction (UF-G1R-5): the fake has none to open.
    expect((tx as Record<string, unknown>).$transaction).toBeUndefined();
  });

  it("nothing fulfilled and no rows: no audit, attempt, product or location read; an empty, KNOWN manual leg", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 0 });
    expect(await derive()).toEqual({ lines: [], refused: [], manualLeg: { units: 0 } });
    expect(tx.auditLog.findMany).not.toHaveBeenCalled();
    expect(tx.orderAttributionAttempt.findMany).not.toHaveBeenCalled();
    expect(tx.product.findMany).not.toHaveBeenCalled();
    expect(tx.location.findMany).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The derivation (U-1 as amended by REV 1.4)
// ---------------------------------------------------------------------------

describe("single lines", () => {
  it("a single line fulfilled at one location is undoable there, maxUnits = fulfilledQty", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 3, quantity: 5 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 3 }]);
    expect(await derive()).toEqual({ lines: [single("a", 1, L1, 3)], refused: [], manualLeg: { units: 0 } });
  });

  it("a PARTIAL fulfilment event counts as a fulfilment", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2, quantity: 5 });
    fulfil("f1", [{ productId: 1, locationId: L2, units: 2 }], "EXTERNAL_ORDER_PARTIAL_FULFILLMENT");
    expect((await derive()).lines).toEqual([single("a", 1, L2, 2)]);
  });

  it("the toast's unfulfil (fulfil batch + unfulfil batch): net 0 and fulfilledQty 0, so the line is listed nowhere", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 0, quantity: 3 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 3 }]);
    unfulfil("u1", [{ productId: 1, locationId: L1, units: 3 }]);
    expect(await derive()).toEqual({ lines: [], refused: [], manualLeg: { units: 0 } });
  });

  it("a PARTIAL unfulfil: the rest is undoable, maxUnits reduced", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2, quantity: 3 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 3 }]);
    unfulfil("u1", [{ productId: 1, locationId: L1, units: 1 }]);
    expect(await derive()).toEqual({ lines: [single("a", 1, L1, 2)], refused: [], manualLeg: { units: 0 } });
  });

  it("REV 1.4 (UF-G1R-2): unfulfil at L2, then refulfil at L1, is undoable at L1 (the zero net at L2 is ignored)", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L2, units: 2 }]);
    unfulfil("u1", [{ productId: 1, locationId: L2, units: 2 }]);
    fulfil("f2", [{ productId: 1, locationId: L1, units: 2 }]);
    expect(await derive()).toEqual({ lines: [single("a", 1, L1, 2)], refused: [], manualLeg: { units: 0 } });
  });

  it("two fulfils of one product at L1 and L2 are split-location", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 4 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    fulfil("f2", [{ productId: 1, locationId: L2, units: 2 }]);
    expect(await derive()).toEqual({ lines: [], refused: [refusedLine("a", "split-location")], manualLeg: { units: 0 } });
  });

  it("two lines mapped to the same product at one location are both undoable, each with its own maxUnits", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    item({ id: "b", productId: 1, fulfilledQty: 3 });
    fulfil("f1", [
      { productId: 1, locationId: L1, units: 2 },
      { productId: 1, locationId: L1, units: 3 },
    ]);
    expect((await derive()).lines).toEqual([single("a", 1, L1, 2), single("b", 1, L1, 3)]);
  });

  it("a fulfilment evidenced only by its LATEST attempt (a pre-lane batch, no event) still counts", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    rows("f1", [{ productId: 1, locationId: L1, units: 2 }], "SALE", -1);
    attempt("f1", "fulfillment");
    expect((await derive()).lines).toEqual([single("a", 1, L1, 2)]);
  });

  it("an older fulfilment attempt under a NEWER other attempt is not a fulfilment (the latest quantifier)", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    rows("f1", [{ productId: 1, locationId: L1, units: 2 }], "SALE", -1);
    attempt("f1", "fulfillment");
    attempt("f1", "manual");
    expect(await derive()).toEqual({ lines: [], refused: [refusedLine("a", "untraceable")], manualLeg: { units: 2 } });
  });

  it("another order's rows in the same batch are never this order's", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    rows("f1", [{ productId: 1, locationId: L1, units: 9 }], "SALE", -1, OTHER_ORDER);
    expect((await derive()).lines).toEqual([single("a", 1, L1, 2)]);
  });
});

describe("the manual leg (K-7 as amended by UF-G1R-1)", () => {
  it("a manual SALE of the same product as a fulfilled line is never counted as fulfilled; it is the manual leg", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    manualSale("m1", [{ productId: 1, locationId: L1, units: 5 }]);
    expect(await derive()).toEqual({ lines: [single("a", 1, L1, 2)], refused: [], manualLeg: { units: 5 } });
  });

  it("an ADJUSTMENT removal stamped to the order is counted in the manual leg", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    adjustRemove("adj1", [{ productId: 2, locationId: L2, units: 4 }]);
    expect(await derive()).toEqual({ lines: [single("a", 1, L1, 2)], refused: [], manualLeg: { units: 4 } });
  });

  it("a batch reverse of the manual leg (a CORRECTION in a non-unfulfil batch) comes off the manual leg, NEVER off the fulfil net", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    manualSale("m1", [{ productId: 1, locationId: L1, units: 3 }]);
    manualSale("m2", [{ productId: 1, locationId: L1, units: 4 }]);
    reverse("r1", [{ productId: 1, locationId: L1, units: 3 }]);
    expect(await derive()).toEqual({ lines: [single("a", 1, L1, 2)], refused: [], manualLeg: { units: 4 } });
  });

  it("the manual leg is floored at 0 per product, then summed", async () => {
    manualSale("m1", [{ productId: 1, locationId: L1, units: 1 }]);
    reverse("r1", [{ productId: 1, locationId: L1, units: 3 }]);
    adjustRemove("adj1", [{ productId: 2, locationId: L1, units: 2 }]);
    expect(await derive()).toEqual({ lines: [], refused: [], manualLeg: { units: 2 } });
  });

  it("a BATCHLESS positive CORRECTION makes its product untraceable and the manual leg unknown (null, never 0)", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    item({ id: "b", productId: 2, fulfilledQty: 1 });
    fulfil("f1", [
      { productId: 1, locationId: L1, units: 2 },
      { productId: 2, locationId: L1, units: 1 },
    ]);
    rows(null, [{ productId: 1, locationId: L1, units: 1 }], "CORRECTION", 1);
    expect(await derive()).toEqual({
      lines: [single("b", 2, L1, 1)],
      refused: [refusedLine("a", "untraceable")],
      manualLeg: null,
    });
  });
});

describe("refusals", () => {
  it.each([
    ["isMapped false", { isMapped: false, productId: 1 }],
    ["no link at all", { noLink: true }],
    ["a non-bundle link with no product", { productId: null }],
  ])("an unmapped line with fulfilledQty > 0 (%s) is refused unmapped", async (_label, spec) => {
    item({ id: "a", fulfilledQty: 2, ...spec });
    rows("f1", [{ productId: 4, locationId: L1, units: 2 }], "SALE", -1);
    audit("f1", "EXTERNAL_ORDER_FULFILLMENT");
    expect(await derive()).toEqual({ lines: [], refused: [refusedLine("a", "unmapped")], manualLeg: { units: 0 } });
  });

  it("an unmapped line at fulfilledQty 0 is listed nowhere", async () => {
    item({ id: "a", fulfilledQty: 0, isMapped: false });
    expect(await derive()).toEqual({ lines: [], refused: [], manualLeg: { units: 0 } });
  });

  it.each([
    ["a soft-deleted product", (f: Fake) => (f.products[0].deletedAt = new Date("2026-12-03T00:00:00.000Z"))],
    ["a product row that is gone", (f: Fake) => f.products.splice(0, 1)],
  ])("%s is refused deleted-product", async (_label, mutate) => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    mutate(fake);
    expect((await derive()).refused).toEqual([refusedLine("a", "deleted-product")]);
  });

  it("deleted-product outranks split-location", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 1 }]);
    fulfil("f2", [{ productId: 1, locationId: L2, units: 1 }]);
    fake.products[0].deletedAt = new Date("2026-12-03T00:00:00.000Z");
    expect((await derive()).refused).toEqual([refusedLine("a", "deleted-product")]);
  });

  it("split-location outranks untraceable (a negative net beside two positive ones)", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    fulfil("f2", [{ productId: 1, locationId: L2, units: 2 }]);
    unfulfil("u1", [{ productId: 1, locationId: 3, units: 2 }]);
    expect((await derive()).refused).toEqual([refusedLine("a", "split-location")]);
  });

  it("a NULL-location row for the product is untraceable", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 3 });
    fulfil("f1", [
      { productId: 1, locationId: L1, units: 2 },
      { productId: 1, locationId: null, units: 1 },
    ]);
    expect((await derive()).refused).toEqual([refusedLine("a", "untraceable")]);
  });

  it("a gap (net != what the lines expect) is untraceable", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 3 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    expect((await derive()).refused).toEqual([refusedLine("a", "untraceable")]);
  });

  it("an unfulfil put back at a DIFFERENT location than the take-out (a negative net) is untraceable", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 1 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    unfulfil("u1", [{ productId: 1, locationId: L2, units: 1 }]);
    expect((await derive()).refused).toEqual([refusedLine("a", "untraceable")]);
  });

  it("REV 1.4 (UF-OCR-4): a REMAP (fulfilled as product 1, now mapped to 2) folds into untraceable", async () => {
    item({ id: "a", productId: 2, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    expect(await derive()).toEqual({ lines: [], refused: [refusedLine("a", "untraceable")], manualLeg: { units: 0 } });
  });

  it("TRANSFER legs, COUNT rows, positive ADJUSTMENTs and negative CORRECTIONs stamped to the order enter neither side", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    rows("t1", [{ productId: 1, locationId: L1, units: 2 }], "TRANSFER", -1);
    rows("t1", [{ productId: 1, locationId: L2, units: 2 }], "TRANSFER", 1);
    rows("c1", [{ productId: 1, locationId: L2, units: 5 }], "COUNT", -1);
    rows("p1", [{ productId: 1, locationId: L2, units: 5 }], "ADJUSTMENT", 1);
    rows("n1", [{ productId: 1, locationId: L2, units: 5 }], "CORRECTION", -1);
    rows(null, [{ productId: 1, locationId: L2, units: 5 }], "SALE", -1);
    expect(await derive()).toEqual({ lines: [single("a", 1, L1, 2)], refused: [], manualLeg: { units: 0 } });
  });

  it("more than the row limit: EVERY fulfilled line too-large, no lines, the manual leg unknown (never a partial answer)", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 1 });
    item({ id: "b", fulfilledQty: 2, isMapped: false });
    item({ id: "c", productId: 2, fulfilledQty: 0 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 1 }]);
    manualSale("m1", [{ productId: 2, locationId: L1, units: 1 }]);
    manualSale("m2", [{ productId: 2, locationId: L1, units: 1 }]);
    expect(await derive(2)).toEqual({
      lines: [],
      refused: [refusedLine("a", "too-large"), refusedLine("b", "too-large")],
      manualLeg: null,
    });
    // Exactly at the limit is not over it.
    tx = makeTx();
    expect((await derive(3)).lines).toEqual([single("a", 1, L1, 1)]);
  });
});

// FR4-6 (UF-QA-5): the two pins above for the NULL-location and the
// negative-net rules also break the net-equals-expected rule, so removing
// either rule alone leaves them green. These states break ONLY their rule.
describe("isolating pins (FR4-6, UF-QA-5): a state only ONE rule refuses", () => {
  it("the NULL-location rule: a consistent fulfil of 2 at L1 for a line of 2, plus a NULL-location manual-leg row on the SAME product, is untraceable", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    // The workbench's manual leg, stamped to the order, with no location: it is
    // in no fulfil batch, so it enters the manual leg and NO net.
    manualSale("m1", [{ productId: 1, locationId: null, units: 1 }]);
    // Every other rule passes on this state: the product row exists and is not
    // deleted; ONE location (L1) has a net > 0, so not split; no net is
    // negative; that net (2) equals what the line expects (fulfilledQty 2); no
    // batchless positive CORRECTION names it; the order's one fulfil event's
    // batch (f1) is stamped, so the ledger is complete; and the product is
    // expected by a line, so it is no orphan. Only its NULL-location row refuses.
    expect(await derive()).toEqual({ lines: [], refused: [refusedLine("a", "untraceable")], manualLeg: { units: 1 } });

    // Control: the same manual-leg row AT a location leaves the line undoable.
    fake = freshFake();
    tx = makeTx();
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    manualSale("m1", [{ productId: 1, locationId: L1, units: 1 }]);
    expect(await derive()).toEqual({ lines: [single("a", 1, L1, 2)], refused: [], manualLeg: { units: 1 } });
  });

  it("the negative-net rule: a fulfil of 2 at L1 and a put-back of 1 at L2 in an unfulfil batch, with fulfilledQty 2, is untraceable", async () => {
    // SYNTHETIC: the ledger disagrees with fulfilledQty (the put-back did not
    // lower it), as a crafted legacy unfulfil could leave it. The positive net
    // at L1 (2) equals what the line expects, it is the only positive net (not
    // split), the product exists, both events' batches are stamped (complete),
    // there is no NULL location and no batchless CORRECTION: only L2's
    // negative net (-1) refuses.
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    unfulfil("u1", [{ productId: 1, locationId: L2, units: 1 }]);
    expect(await derive()).toEqual({ lines: [], refused: [refusedLine("a", "untraceable")], manualLeg: { units: 0 } });

    // Control: with no put-back the same line is undoable at L1.
    fake = freshFake();
    tx = makeTx();
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    expect(await derive()).toEqual({ lines: [single("a", 1, L1, 2)], refused: [], manualLeg: { units: 0 } });
  });
});

describe("completeness (FR1-2, UF-CR-2): the order's own events must all be in the stamped ledger", () => {
  it("an ORDER fulfil event with NO batch: EVERY fulfilled line untraceable (an unmapped one too), the manual leg as computed, no product or location read", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    item({ id: "b", fulfilledQty: 1, isMapped: false });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    manualSale("m1", [{ productId: 3, locationId: L1, units: 3 }]);
    audit(null, "EXTERNAL_ORDER_FULFILLMENT");
    expect(await derive()).toEqual({
      lines: [],
      refused: [refusedLine("a", "untraceable"), refusedLine("b", "untraceable")],
      manualLeg: { units: 3 },
    });
    expect(tx.product.findMany).not.toHaveBeenCalled();
    expect(tx.location.findMany).not.toHaveBeenCalled();
  });

  it("a pre-stamping history: an unstamped fulfil and its unstamped toast undo at L2, then a stamped refulfil at L1 — refused, though the stamped net alone would offer L1", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2, quantity: 4 });
    // Written before the rows were stamped to the order: the events name it, the rows do not.
    rows("f0", [{ productId: 1, locationId: L2, units: 2 }], "SALE", -1, null);
    audit("f0", "EXTERNAL_ORDER_FULFILLMENT");
    rows("u0", [{ productId: 1, locationId: L2, units: 2 }], "CORRECTION", 1, null);
    audit("u0", "EXTERNAL_ORDER_UNFULFILLMENT");
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    expect(await derive()).toEqual({ lines: [], refused: [refusedLine("a", "untraceable")], manualLeg: { units: 0 } });

    // The same ledger with the old rows stamped is the normal, offered history.
    fake.rows.forEach((row) => (row.orderRecordId = ORDER));
    tx = makeTx();
    expect((await derive()).lines).toEqual([single("a", 1, L1, 2)]);
  });

  it("an unfulfil event whose batch is unstamped refuses too", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    audit("u-old", "EXTERNAL_ORDER_UNFULFILLMENT");
    expect((await derive()).refused).toEqual([refusedLine("a", "untraceable")]);
  });

  it("a normal history (fulfil, the toast's undo, refulfil elsewhere; every event stamped) is unaffected", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L2, units: 2 }]);
    unfulfil("u1", [{ productId: 1, locationId: L2, units: 2 }]);
    fulfil("f2", [{ productId: 1, locationId: L1, units: 2 }]);
    expect(await derive()).toEqual({ lines: [single("a", 1, L1, 2)], refused: [], manualLeg: { units: 0 } });
    expect(await tx.auditLog.findMany.mock.results[1].value).toEqual([
      { id: expect.any(Number), batchId: "f1", actionType: "EXTERNAL_ORDER_FULFILLMENT", entityType: "ORDER", entityId: ORDER, details: expect.anything() },
      { id: expect.any(Number), batchId: "u1", actionType: "EXTERNAL_ORDER_UNFULFILLMENT", entityType: "ORDER", entityId: ORDER, details: expect.anything() },
      { id: expect.any(Number), batchId: "f2", actionType: "EXTERNAL_ORDER_FULFILLMENT", entityType: "ORDER", entityId: ORDER, details: expect.anything() },
    ]);
  });

  it("other event types naming the order (a manual deduction, a batch reverse) are not read by it", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    audit(null, "INVENTORY_BULK_UPDATE");
    audit("r-old", "INVENTORY_BATCH_REVERSE");
    expect((await derive()).lines).toEqual([single("a", 1, L1, 2)]);
  });

  it("more of the order's events than the row limit: every fulfilled line too-large, the manual leg unknown (never a partial check)", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 1 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 1 }]);
    audit("f1", "EXTERNAL_ORDER_FULFILLMENT");
    audit("f1", "EXTERNAL_ORDER_FULFILLMENT");
    expect(await derive(2)).toEqual({ lines: [], refused: [refusedLine("a", "too-large")], manualLeg: null });
    expect(tx.auditLog.findMany.mock.calls[1][0].take).toBe(3);
    // Exactly at the limit is not over it.
    fake.audit.pop();
    tx = makeTx();
    expect((await derive(2)).lines).toEqual([single("a", 1, L1, 1)]);
  });

  it("nothing fulfilled: the completeness read is skipped (no line to refuse)", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 0 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    unfulfil("u1", [{ productId: 1, locationId: L1, units: 2 }]);
    audit(null, "EXTERNAL_ORDER_FULFILLMENT");
    expect(await derive()).toEqual({ lines: [], refused: [], manualLeg: { units: 0 } });
    expect(tx.auditLog.findMany).toHaveBeenCalledTimes(1);
    expect(tx.auditLog.findMany.mock.calls[0][0].where.batchId).toBeDefined();
  });
});

describe("fulfil units no line expects (FR1-3, UF-CR-3 = UF-OCC-5)", () => {
  it("a fulfil batch on a product with no line (pruned by the store sync): the manual leg is unknown, the other line still offered", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [
      { productId: 1, locationId: L1, units: 2 },
      { productId: 4, locationId: L1, units: 3 },
    ]);
    manualSale("m1", [{ productId: 3, locationId: L1, units: 1 }]);
    expect(await derive()).toEqual({ lines: [single("a", 1, L1, 2)], refused: [], manualLeg: null });
  });

  it("a REFUSED line beside a pruned line's orphan keeps the count: the refused row already says not everything can be undone here", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    item({ id: "b", productId: 2, fulfilledQty: 2 });
    fulfil("f1", [
      { productId: 1, locationId: L1, units: 2 },
      { productId: 2, locationId: L1, units: 1 },
      // The pruned line's units: product 4, which no line expects.
      { productId: 4, locationId: L1, units: 3 },
    ]);
    fulfil("f2", [{ productId: 2, locationId: L2, units: 1 }]);
    manualSale("m1", [{ productId: 3, locationId: L1, units: 2 }]);
    expect(await derive()).toEqual({
      lines: [single("a", 1, L1, 2)],
      refused: [refusedLine("b", "split-location")],
      manualLeg: { units: 2 },
    });
  });

  it("a normal order keeps its count", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 2 }]);
    manualSale("m1", [{ productId: 3, locationId: L1, units: 2 }]);
    expect(await derive()).toEqual({ lines: [single("a", 1, L1, 2)], refused: [], manualLeg: { units: 2 } });
  });

  it("a product no line expects whose fulfil was put back in full (a zero net) leaves the count known", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 2 });
    fulfil("f1", [
      { productId: 1, locationId: L1, units: 2 },
      { productId: 4, locationId: L1, units: 3 },
    ]);
    unfulfil("u1", [{ productId: 4, locationId: L1, units: 3 }]);
    expect(await derive()).toEqual({ lines: [single("a", 1, L1, 2)], refused: [], manualLeg: { units: 0 } });
  });

  it("a bundle component's fulfil units are expected by its line: the count stays known", async () => {
    item({ id: "k", fulfilledQty: 1, bundle: snapshot([5, 1]) });
    fulfil("f1", [{ productId: 5, locationId: L1, units: 1 }]);
    manualSale("m1", [{ productId: 3, locationId: L1, units: 4 }]);
    expect((await derive()).manualLeg).toEqual({ units: 4 });
  });
});

describe("bundles (UF-OCR-5, UF-G1R-6)", () => {
  /** Components as [productId, units, perBundle] (FR1-6), every number written out. */
  const bundleLine = (
    itemId: string,
    locationId: number,
    maxUnits: number,
    components: Array<[productId: number, units: number, perBundle: number]>,
  ) => ({
    itemId,
    lineName: `Line ${itemId}`,
    productId: null,
    productName: null,
    components: components.map(([productId, units, perBundle]) => ({
      productId,
      productName: `Product ${productId}`,
      units,
      perBundle,
    })),
    locationId,
    locationName: locationId === L1 ? "Main" : "Overflow",
    maxUnits,
    isBundle: true,
  });

  it("a good snapshot whose components all sit at L1 is undoable there, with its components", async () => {
    item({ id: "k", fulfilledQty: 2, bundle: snapshot([5, 1], [6, 2]) });
    fulfil("f1", [
      { productId: 5, locationId: L1, units: 2 },
      { productId: 6, locationId: L1, units: 4 },
    ]);
    expect(await derive()).toEqual({
      lines: [bundleLine("k", L1, 2, [[5, 2, 1], [6, 4, 2]])],
      refused: [],
      manualLeg: { units: 0 },
    });
  });

  it("components at L1 and L2 are split-location", async () => {
    item({ id: "k", fulfilledQty: 1, bundle: snapshot([5, 1], [6, 2]) });
    fulfil("f1", [
      { productId: 5, locationId: L1, units: 1 },
      { productId: 6, locationId: L2, units: 2 },
    ]);
    expect((await derive()).refused).toEqual([refusedLine("k", "split-location")]);
  });

  it.each([
    ["a null snapshot (no live fallback, even with fulfilment rows)", null],
    ["a malformed snapshot", { not: "an array" }],
    ["a malformed component", [{ internalProductId: "five", quantity: 1 }]],
    ["an empty snapshot", []],
  ])("%s is refused bundle-snapshot", async (_label, raw) => {
    item({ id: "k", fulfilledQty: 1, bundle: raw });
    fulfil("f1", [{ productId: 5, locationId: L1, units: 1 }]);
    expect(await derive()).toEqual({ lines: [], refused: [refusedLine("k", "bundle-snapshot")], manualLeg: { units: 0 } });
  });

  it("FR1-6: perBundle is the snapshot's quantity per bundle (merged when it names a product twice); units = maxUnits x perBundle", async () => {
    item({ id: "k", fulfilledQty: 3, bundle: snapshot([5, 1], [6, 2], [5, 2]) });
    fulfil("f1", [
      { productId: 5, locationId: L1, units: 9 },
      { productId: 6, locationId: L1, units: 6 },
    ]);
    expect((await derive()).lines).toEqual([
      {
        itemId: "k",
        lineName: "Line k",
        productId: null,
        productName: null,
        components: [
          { productId: 5, productName: "Product 5", units: 9, perBundle: 3 },
          { productId: 6, productName: "Product 6", units: 6, perBundle: 2 },
        ],
        locationId: L1,
        locationName: "Main",
        maxUnits: 3,
        isBundle: true,
      },
    ]);
  });

  it("the snapshot is parsed by the unfulfill route's own helper with NO live components handed over", async () => {
    item({ id: "k", fulfilledQty: 1, bundle: snapshot([5, 1]) });
    fulfil("f1", [{ productId: 5, locationId: L1, units: 1 }]);
    await derive();
    expect(parser).toHaveBeenCalledTimes(1);
    expect(parser.mock.calls[0]).toEqual([snapshot([5, 1])]);
  });

  it("DEVIATION (reported): a snapshot quantity of 0 fails the shared snapshot schema (quantity is positive), so it is bundle-snapshot, as the unfulfill route would skip it", async () => {
    item({ id: "k", fulfilledQty: 1, bundle: snapshot([5, 1], [6, 0]) });
    fulfil("f1", [{ productId: 5, locationId: L1, units: 1 }]);
    expect((await derive()).refused).toEqual([refusedLine("k", "bundle-snapshot")]);
  });

  it("the rule itself: a component the parser resolves at quantity 0 expects nothing, so it neither refuses the bundle nor is listed", async () => {
    parser.mockReturnValueOnce({
      ok: true,
      source: "snapshot",
      components: [
        { internalProductId: 5, internalProductName: "x", quantity: 1, sortOrder: 0 },
        { internalProductId: 6, internalProductName: "y", quantity: 0, sortOrder: 1 },
      ],
    });
    item({ id: "k", fulfilledQty: 2, bundle: "parsed by the spy" });
    fulfil("f1", [{ productId: 5, locationId: L1, units: 2 }]);
    expect((await derive()).lines).toEqual([bundleLine("k", L1, 2, [[5, 2, 1]])]);
  });

  it("a component's ZERO net at a second location does not refuse the bundle (unfulfil at L2, refulfil at L1)", async () => {
    item({ id: "k", fulfilledQty: 1, bundle: snapshot([5, 1], [6, 2]) });
    fulfil("f1", [
      { productId: 5, locationId: L2, units: 1 },
      { productId: 6, locationId: L2, units: 2 },
    ]);
    unfulfil("u1", [
      { productId: 5, locationId: L2, units: 1 },
      { productId: 6, locationId: L2, units: 2 },
    ]);
    fulfil("f2", [
      { productId: 5, locationId: L1, units: 1 },
      { productId: 6, locationId: L1, units: 2 },
    ]);
    expect((await derive()).lines).toEqual([bundleLine("k", L1, 1, [[5, 1, 1], [6, 2, 2]])]);
  });

  it("a deleted component refuses the bundle deleted-product; an untraceable one untraceable", async () => {
    item({ id: "k", fulfilledQty: 1, bundle: snapshot([5, 1], [6, 2]) });
    item({ id: "m", fulfilledQty: 1, bundle: snapshot([7, 1], [8, 1]) });
    fulfil("f1", [
      { productId: 5, locationId: L1, units: 1 },
      { productId: 6, locationId: L1, units: 2 },
      { productId: 7, locationId: L1, units: 1 },
    ]);
    fake.products[5].deletedAt = new Date("2026-12-03T00:00:00.000Z");
    expect((await derive()).refused).toEqual([refusedLine("k", "deleted-product"), refusedLine("m", "untraceable")]);
  });

  it("a bundle and a single line sharing a product: both undoable when the shared net is their sum", async () => {
    item({ id: "a", productId: 5, fulfilledQty: 2 });
    item({ id: "k", fulfilledQty: 1, bundle: snapshot([5, 1], [6, 1]) });
    fulfil("f1", [
      { productId: 5, locationId: L1, units: 2 },
      { productId: 5, locationId: L1, units: 1 },
      { productId: 6, locationId: L1, units: 1 },
    ]);
    expect((await derive()).lines).toEqual([single("a", 5, L1, 2), bundleLine("k", L1, 1, [[5, 1, 1], [6, 1, 1]])]);
  });
});

describe("the projection (UF-OCR-11)", () => {
  it("lineName is the item's name only: never its variantName, SKU or price", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 1, name: "TIRZ 30mg", variantName: "VARIANT-SECRET for Jane Doe" });
    item({ id: "b", fulfilledQty: 1, isMapped: false, name: "Unmapped thing", variantName: "VARIANT-SECRET 2" });
    fulfil("f1", [{ productId: 1, locationId: L1, units: 1 }]);
    const result = await derive();
    expect(result.lines.map((l) => l.lineName)).toEqual(["TIRZ 30mg"]);
    expect(result.refused.map((l) => l.lineName)).toEqual(["Unmapped thing"]);
    const text = JSON.stringify(result);
    for (const secret of ["VARIANT-SECRET", "Jane Doe", "SKU-SECRET", "99.99", "REASON-SECRET", "Snapshot name"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("the lines and the refusals follow the order-item order", async () => {
    item({ id: "c", productId: 3, fulfilledQty: 1 });
    item({ id: "a", productId: 1, fulfilledQty: 1 });
    item({ id: "b", fulfilledQty: 1, isMapped: false });
    item({ id: "d", fulfilledQty: 1, isMapped: false });
    fulfil("f1", [
      { productId: 3, locationId: L1, units: 1 },
      { productId: 1, locationId: L2, units: 1 },
    ]);
    const result = await derive();
    expect(result.lines.map((l) => l.itemId)).toEqual(["a", "c"]);
    expect(result.refused.map((l) => l.itemId)).toEqual(["b", "d"]);
  });

  it("a ledger location with no row is a failed read (RangeError), never a blank name", async () => {
    item({ id: "a", productId: 1, fulfilledQty: 1 });
    fulfil("f1", [{ productId: 1, locationId: 9, units: 1 }]);
    await expect(derive()).rejects.toThrow(RangeError);
  });
});
