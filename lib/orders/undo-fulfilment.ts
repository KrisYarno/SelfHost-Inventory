/**
 * THE UNDO FULFILMENT READ (plan 2026-12-07-undo-fulfilment REV 1.4: U-1 as
 * amended by UF-G1R-1, UF-G1R-2, UF-G1R-4, UF-G1R-5, UF-OCR-4, UF-OCR-5 and
 * UF-OCR-11; K-5, K-7).
 *
 * For ONE store order: which fulfilled lines can be put back, how many units
 * each, and at which ONE location, worked out from the stock ledger; which
 * lines cannot, and why; and how many units were taken out for the order
 * outside the fulfilment. Server-only by convention: only the route imports
 * the read, and the unfulfill route (M1b, U-9) the shared helper.
 *
 * TWO ENTRY POINTS.
 *   - `deriveUndoFulfilment(tx, args)` is THE shared helper. It takes a
 *     transaction client and opens no transaction and no budget of its own (the
 *     `ItemReader` pattern, `lib/reconciliation/items.ts`). It assumes the
 *     scope check already happened. The read wraps it in its budgeted snapshot;
 *     M1b calls it inside the order lock, so the read and the route's check
 *     can never disagree about what is undoable.
 *   - `readUndoFulfilment(client, args, opts)` is the route's core: the scope,
 *     the cancelled rule, then the helper, in ONE REPEATABLE READ transaction
 *     under the workbench reads' 3 s budget (`read-budget.ts`), exactly as the
 *     explain read (`lib/workbench/explain.ts`). Over budget, or any failure
 *     that is not an `AppError`, answers 503 `UNDO_READ_UNAVAILABLE`, logged as
 *     `[undo-fulfilment] unavailable (<code or name>)`.
 *
 * THE CLIENT IS INJECTED. This module never imports the singleton, and the
 * parser scan in `queue-source-scans.test.ts` holds that. READ-ONLY: no
 * statement here writes; the same scan holds it.
 *
 * THE SCOPE FIRST: the order by id, then, for a non-admin, a membership of its
 * company. A missing order and a foreign one are the SAME 404
 * (`'Order not found'`, `NOT_FOUND`), before any other read, and no message
 * reflects the input. After it, every read and the reply use the server's own
 * `record.id`.
 *
 * CANCELLED (K-5, UF-G1R-4): `internalStatus === 'cancelled'` OR the completion
 * gate (`orderGate`) says cancelled. Then the reply carries no lines, no
 * refusals and no manual leg, and nothing is derived.
 *
 * THE DERIVATION (U-1 as amended), per order:
 *   1. LINES. The items with `fulfilledQty > 0` only. Unmapped (`isMapped`
 *      false, no link, or a non-bundle link with no product) is refused
 *      `unmapped`. A single line expects `fulfilledQty` units of its product. A
 *      bundle line reads `bundleComponentSnapshot` DIRECTLY through the same
 *      parser the unfulfill route uses (`resolveBundleComponents`), with NO
 *      live fallback: missing, malformed or empty is refused `bundle-snapshot`;
 *      otherwise it expects `fulfilledQty x quantity` of each component.
 *   2. ROWS. ONE raw read, the explain read's shape plus the location: this
 *      order's population rows (`rowWhereSql`) and positive CORRECTION rows.
 *      TRANSFER legs enter neither side. More than the row limit refuses every
 *      fulfilled line `too-large`, with no lines and an unknown manual leg,
 *      never a partial answer.
 *   3. BATCH EVIDENCE. ONE audit read (the fulfilment types and the
 *      unfulfilment) and ONE attempt read for the batches found. A FULFIL batch
 *      is `fulfillmentFact(batchEvidence(audit, rows), latest)`, the one
 *      spelling (`lib/reconciliation/population.ts`); an UNFULFIL batch carries
 *      an `EXTERNAL_ORDER_UNFULFILLMENT` event (the unfulfill route writes its
 *      CORRECTION rows and that event under ONE minted batch id).
 *   3b. COMPLETENESS (FR1-2, UF-CR-2), when anything is fulfilled: ONE audit
 *      read of the order's OWN fulfil and unfulfil events, by entity
 *      (`entityType: 'ORDER'`, `entityId` = the record id, as both routes
 *      write them), batch ids only, under the same limit. An event with no
 *      batch, or whose batch is not among step 2's rows (a history written
 *      before the rows were stamped to the order), means the ledger does not
 *      hold the whole history: EVERY fulfilled line is refused `untraceable`,
 *      the manual leg as computed. Every event counts: both routes record one
 *      only when they wrote at least one stamped row in the same transaction.
 *   4. NETS per (product, location): out = -delta of the population rows in
 *      fulfil batches; back = delta of the positive CORRECTION rows in unfulfil
 *      batches; net = out - back.
 *   5. A PRODUCT IS UNDOABLE only when every net is >= 0, exactly ONE location
 *      has a net > 0 (zero nets are ignored: the unfulfil-then-refulfil-
 *      elsewhere repair, UF-G1R-2), that net equals what the fulfilled lines
 *      expect of it, the product row exists and is not deleted, no stamped row
 *      for it has a NULL location, and no batchless positive CORRECTION names it.
 *   6. A LINE: a single line is undoable when its product is; a bundle line
 *      when every component is AND they all sit at the same ONE location. A
 *      component expecting 0 units neither refuses the bundle nor is listed.
 *      The refusal is the FIRST of: `unmapped`, `bundle-snapshot`,
 *      `deleted-product`, `split-location` (2+ locations with a net > 0, or a
 *      bundle's components at different locations), then `untraceable` for
 *      everything else (a gap, a negative, a NULL location, a batchless
 *      put-back; a remap folds here too, UF-OCR-4).
 *   7. THE MANUAL LEG (K-7, UF-G1R-1): per product, the population rows in
 *      batches WITHOUT fulfilment evidence (SALE and ADJUSTMENT) minus the
 *      positive CORRECTION rows NOT in unfulfil batches, floored at 0, summed.
 *      Any batchless positive CORRECTION makes it `null` (unknown, never 0),
 *      and so does a product with a net > 0 that NO fulfilled line expects
 *      when NO fulfilled line is refused (FR1-3: see `orphanedFulfilUnits`).
 *   A bundle line's components carry `perBundle`, the snapshot's quantity per
 *   bundle (FR1-6), beside `units` = `maxUnits` x `perBundle`.
 *
 * THE PROJECTION: every select is a deep-frozen module constant, and the reply
 * is built field by field. `lineName` is the item's `name`, never its
 * `variantName` (customer data, `lib/reconciliation/items.ts`); nothing here
 * returns a customer field, SKU, price, payload, audit or attempt detail, or
 * company id.
 */

import { Prisma, type PrismaClient } from '@prisma/client';

import { AppError } from '@/lib/error-handling';
import { resolveBundleComponents } from '@/lib/external-orders/bundle-snapshot';
import { deepFreeze } from '@/lib/reconciliation/pii';
import {
  FULFILLMENT_ACTION_TYPE_LIST,
  batchEvidence,
  fulfillmentFact,
  rowWhereSql,
} from '@/lib/reconciliation/population';
import { orderGate } from '@/lib/workbench/order-status';
import { runWithinBudget, transactionOptions } from '@/lib/workbench/read-budget';
import {
  UNDO_FULFILMENT_ERROR_CODES,
  type UndoComponent,
  type UndoDerivation,
  type UndoFulfilmentReply,
  type UndoLine,
  type UndoRefusalReason,
  type UndoRefusedLine,
} from '@/types/undo-fulfilment';

// ---------------------------------------------------------------------------
// The contract's numbers and projections
// ---------------------------------------------------------------------------

/** More rows than this refuses every fulfilled line `too-large`, never a partial answer. */
export const UNDO_ROW_LIMIT = 1000;

/** The unfulfill route's put-back event: its CORRECTION rows carry the event's batch id. */
export const UNFULFILMENT_ACTION_TYPE = 'EXTERNAL_ORDER_UNFULFILLMENT';

/** The scope read: the scope, the cancelled rule's two statuses, and what the reply names. */
export const UNDO_ORDER_SELECT = deepFreeze({
  id: true,
  companyId: true,
  orderNumber: true,
  internalStatus: true,
  nativeStatus: true,
  integration: { select: { name: true } },
} as const);

/** The membership check's projection. */
export const UNDO_MEMBERSHIP_SELECT = deepFreeze({ userId: true } as const);

/**
 * The lines: `name` (the line's label) and never `variantName`, `sku`,
 * `price` or an external id. The snapshot is read directly; the link's live
 * components are not selected at all, so no live fallback is possible.
 */
export const UNDO_ITEM_SELECT = deepFreeze({
  id: true,
  name: true,
  quantity: true,
  fulfilledQty: true,
  isMapped: true,
  productLinkId: true,
  bundleComponentSnapshot: true,
  productLink: { select: { internalProductId: true, isBundle: true } },
} as const);

/** The batches' fulfilment and unfulfilment events: what `batchEvidence` reads. Never returned. */
export const UNDO_AUDIT_SELECT = deepFreeze({
  batchId: true,
  actionType: true,
  entityId: true,
  details: true,
} as const);

/** The order's own fulfil and unfulfil events (step 3b): only their batch ids. Never returned. */
export const UNDO_COMPLETENESS_SELECT = deepFreeze({ batchId: true } as const);

/** The batches' attempts: the latest one's evidence is the fulfilment fact's second half. */
export const UNDO_ATTEMPT_SELECT = deepFreeze({ batchId: true, evidence: true } as const);

/** The products the lines expect: the name, and whether the row is deleted. */
export const UNDO_PRODUCT_SELECT = deepFreeze({ id: true, name: true, deletedAt: true } as const);

/** The locations the undoable lines name. */
export const UNDO_LOCATION_SELECT = deepFreeze({ id: true, name: true } as const);

/**
 * The shared helper's client: a transaction client (or anything shaped like
 * one), narrowed to what it reads.
 */
export type UndoReader = Pick<
  Prisma.TransactionClient,
  'externalOrderItem' | 'auditLog' | 'orderAttributionAttempt' | 'product' | 'location' | '$queryRaw'
>;

export type DeriveUndoFulfilmentArgs = {
  /** The server's own order record id (scope already checked). */
  orderId: string;
  rowLimit: number;
};

export type ReadUndoFulfilmentArgs = {
  orderId: string;
  user: { id: number; isAdmin: boolean };
  now: Date;
};

// ---------------------------------------------------------------------------
// The rows
// ---------------------------------------------------------------------------

/**
 * THE ROW READ: this order's population rows plus its positive CORRECTION
 * rows, in `deductedSideSql`'s own spelling (the explain read's, with the
 * location), oldest first with a total tie-break. `limit` is the caller's
 * (the row limit + 1, so an overflow is seen). Every value is BOUND.
 * Exported for the unit SQL pin.
 */
export function undoRowsSql(orderId: string, limit: number): Prisma.Sql {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError('undoRowsSql: limit must be a positive integer');
  }
  return Prisma.sql`
    SELECT l.id, l.batchId, l.productId, l.locationId, l.delta, l.logType
    FROM inventory_logs l
    WHERE l.orderRecordId = ${orderId}
      AND ((${rowWhereSql('l')}) OR (l.logType = 'CORRECTION' AND l.delta > 0))
    ORDER BY l.changeTime, l.id
    LIMIT ${limit}
  `;
}

/** A row exactly as the driver returns it; checked and converted below. */
type RawUndoRow = {
  id: unknown;
  batchId: unknown;
  productId: unknown;
  locationId: unknown;
  delta: unknown;
  logType: unknown;
};

type LedgerRow = {
  id: number;
  batchId: string | null;
  productId: number;
  locationId: number | null;
  delta: number;
  logType: string;
};

/** An INT column: a safe integer (or a bigint inside that range), else the read failed. */
function toInt(value: unknown): number {
  const n = typeof value === 'bigint' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n)) {
    throw new RangeError('undo-fulfilment: a ledger column is not an integer');
  }
  return n;
}

function toLedgerRow(raw: RawUndoRow): LedgerRow {
  if (raw.batchId !== null && typeof raw.batchId !== 'string') {
    throw new RangeError('undo-fulfilment: a ledger row has a malformed batch id');
  }
  if (typeof raw.logType !== 'string') {
    throw new RangeError('undo-fulfilment: a ledger row has no log type');
  }
  return {
    id: toInt(raw.id),
    batchId: raw.batchId,
    productId: toInt(raw.productId),
    locationId: raw.locationId === null ? null : toInt(raw.locationId),
    delta: toInt(raw.delta),
    logType: raw.logType,
  };
}

/**
 * The row read returns only two kinds of row: a positive CORRECTION (a
 * put-back) or a population row (a take-out). The population's conjuncts are
 * NOT re-spelled here: whatever is not the CORRECTION arm is the population arm.
 */
function isBackRow(row: LedgerRow): boolean {
  return row.logType === 'CORRECTION';
}

// ---------------------------------------------------------------------------
// The lines
// ---------------------------------------------------------------------------

type ItemRow = {
  id: string;
  name: string;
  fulfilledQty: number;
  isMapped: boolean;
  bundleComponentSnapshot: Prisma.JsonValue;
  productLink: { internalProductId: number | null; isBundle: boolean } | null;
};

/** A component of a bundle line: its product, its quantity per bundle, and the units the whole line expects of it. */
type Expectation = { productId: number; perBundle: number; units: number };

type Draft =
  | { kind: 'refused'; item: ItemRow; reason: UndoRefusalReason }
  | { kind: 'single'; item: ItemRow; productId: number }
  | { kind: 'bundle'; item: ItemRow; components: Expectation[] };

/**
 * One fulfilled item into a draft line (step 1). The bundle branch matches the
 * unfulfill route's (`isMapped && productLink.isBundle`), and its snapshot goes
 * through the route's own parser with NO live components handed over, so a
 * missing snapshot is `empty`, never a live composition.
 */
function draftOf(item: ItemRow): Draft {
  const link = item.productLink;
  if (!item.isMapped || link === null) return { kind: 'refused', item, reason: 'unmapped' };
  if (link.isBundle) {
    const resolved = resolveBundleComponents(item.bundleComponentSnapshot);
    if (!resolved.ok || resolved.components.length === 0) {
      return { kind: 'refused', item, reason: 'bundle-snapshot' };
    }
    // Merged by product, in the snapshot's order of first appearance. A
    // component expecting 0 units expects nothing: it neither refuses the
    // bundle nor is listed (step 6). The snapshot schema's quantities are
    // positive today, so this guards the rule rather than a live shape.
    // `perBundle` is the merged snapshot quantity (FR1-6); `units` follows from it.
    const byProduct = new Map<number, number>();
    for (const component of resolved.components) {
      byProduct.set(component.internalProductId, (byProduct.get(component.internalProductId) ?? 0) + component.quantity);
    }
    const components = Array.from(byProduct.entries(), ([productId, perBundle]) => ({
      productId,
      perBundle,
      units: item.fulfilledQty * perBundle,
    })).filter((component) => component.units > 0);
    // Nothing expected anywhere: no location to name, so nothing is traceable.
    if (components.length === 0) return { kind: 'refused', item, reason: 'untraceable' };
    return { kind: 'bundle', item, components };
  }
  if (link.internalProductId === null) return { kind: 'refused', item, reason: 'unmapped' };
  return { kind: 'single', item, productId: link.internalProductId };
}

// ---------------------------------------------------------------------------
// The per-product ledger
// ---------------------------------------------------------------------------

type ProductLedger = {
  /** locationId -> fulfil out minus unfulfil back. */
  nets: Map<number, number>;
  /** A stamped row for this product has no location. */
  nullLocation: boolean;
  /** A batchless positive CORRECTION names this product. */
  batchlessCorrection: boolean;
  /** Population rows in batches without fulfilment evidence (K-7). */
  manualOut: number;
  /** Positive CORRECTION rows not in unfulfil batches (K-7). */
  manualBack: number;
};

function ledgerOf(byProduct: Map<number, ProductLedger>, productId: number): ProductLedger {
  let ledger = byProduct.get(productId);
  if (ledger === undefined) {
    ledger = { nets: new Map(), nullLocation: false, batchlessCorrection: false, manualOut: 0, manualBack: 0 };
    byProduct.set(productId, ledger);
  }
  return ledger;
}

function addNet(ledger: ProductLedger, locationId: number, units: number): void {
  ledger.nets.set(locationId, (ledger.nets.get(locationId) ?? 0) + units);
}

/** Steps 4 and 7: every row into its product's nets or manual leg. */
function ledgerByProduct(
  rows: readonly LedgerRow[],
  fulfilBatches: ReadonlySet<string>,
  unfulfilBatches: ReadonlySet<string>,
): Map<number, ProductLedger> {
  const byProduct = new Map<number, ProductLedger>();
  for (const row of rows) {
    const ledger = ledgerOf(byProduct, row.productId);
    if (row.locationId === null) ledger.nullLocation = true;
    if (isBackRow(row)) {
      if (row.batchId === null) {
        // In neither side: a put-back nobody can tie to an act.
        ledger.batchlessCorrection = true;
      } else if (unfulfilBatches.has(row.batchId)) {
        if (row.locationId !== null) addNet(ledger, row.locationId, -row.delta);
      } else {
        ledger.manualBack += row.delta;
      }
    } else if (row.batchId !== null && fulfilBatches.has(row.batchId)) {
      if (row.locationId !== null) addNet(ledger, row.locationId, -row.delta);
    } else {
      ledger.manualOut -= row.delta;
    }
  }
  return byProduct;
}

/**
 * FR1-3 (UF-CR-3 = UF-OCC-5): a product with a net > 0 at any location that NO
 * fulfilled line expects. Its fulfil units sit in no line and in no count.
 *
 * It makes the manual leg unknown ("Other take-outs for this order couldn't be
 * counted.") ONLY when the reply refuses no line: the case is a line the store
 * sync pruned or replaced (`lib/external-orders/shared.ts`, the stale-item
 * cleanup), where nothing else in the dialog would say that units are still
 * out. When a line IS refused (unlinked, remapped and so untraceable, a bundle
 * whose snapshot cannot be read, ...), that refused row already says not
 * everything can be undone here, and the counted manual leg stands: a second
 * sentence on top would be noise (the orchestrator's ruling on FR1-3).
 */
function orphanedFulfilUnits(ledger: Map<number, ProductLedger>, expected: ReadonlyMap<number, number>): boolean {
  return Array.from(ledger.entries()).some(
    ([productId, entry]) => !expected.has(productId) && Array.from(entry.nets.values()).some((net) => net > 0),
  );
}

type ProductVerdict =
  | { ok: true; locationId: number }
  | { ok: false; reason: 'deleted-product' | 'split-location' | 'untraceable' };

const refuse = (reason: 'deleted-product' | 'split-location' | 'untraceable'): ProductVerdict => ({ ok: false, reason });

/** Step 5, first match: deleted, then split, then everything else untraceable. */
function productVerdict(
  expected: number,
  ledger: ProductLedger | undefined,
  product: { deletedAt: Date | null } | undefined,
): ProductVerdict {
  if (product === undefined || product.deletedAt !== null) return refuse('deleted-product');
  if (ledger === undefined) return refuse('untraceable');
  const nets = Array.from(ledger.nets.entries());
  const positive = nets.filter(([, net]) => net > 0);
  if (positive.length >= 2) return refuse('split-location');
  if (
    positive.length !== 1 ||
    nets.some(([, net]) => net < 0) ||
    positive[0][1] !== expected ||
    ledger.nullLocation ||
    ledger.batchlessCorrection
  ) {
    return refuse('untraceable');
  }
  return { ok: true, locationId: positive[0][0] };
}

/** The refusal priority (step 6): the earlier reason wins. */
const REASON_PRIORITY: readonly UndoRefusalReason[] = [
  'unmapped',
  'bundle-snapshot',
  'deleted-product',
  'split-location',
  'untraceable',
  'too-large',
];

function firstReason(reasons: readonly UndoRefusalReason[]): UndoRefusalReason {
  let best: UndoRefusalReason = reasons[0];
  for (const reason of reasons) {
    if (REASON_PRIORITY.indexOf(reason) < REASON_PRIORITY.indexOf(best)) best = reason;
  }
  return best;
}

// ---------------------------------------------------------------------------
// THE SHARED HELPER
// ---------------------------------------------------------------------------

/**
 * THE DERIVATION (see the header): what of ONE order's fulfilment can be put
 * back, at which location. Opens no transaction and no budget; assumes the
 * scope check already happened, and that `args.orderId` is the server's own
 * record id.
 *
 * For M1b (U-9): a bundle line's `productId` is null and its components carry
 * the products; the unfulfill route's bundle branch reads the item's snapshot,
 * never the body's `productId`, so a caller sends `components[0].productId`
 * there (UF-OCR-5).
 */
export async function deriveUndoFulfilment(tx: UndoReader, args: DeriveUndoFulfilmentArgs): Promise<UndoDerivation> {
  const { orderId, rowLimit } = args;
  if (!Number.isSafeInteger(rowLimit) || rowLimit < 1) {
    throw new RangeError('undo-fulfilment: the row limit must be a positive integer');
  }

  // 1. The lines: only what was fulfilled.
  const items: ItemRow[] = await tx.externalOrderItem.findMany({
    where: { orderId, fulfilledQty: { gt: 0 } },
    orderBy: { id: 'asc' },
    select: UNDO_ITEM_SELECT,
  });

  /** Every fulfilled line refused for ONE reason: an over-large ledger, or an incomplete one (3b). */
  const refuseAll = (reason: UndoRefusalReason, manualLeg: UndoDerivation['manualLeg']): UndoDerivation => ({
    lines: [],
    refused: items.map((item) => ({ itemId: item.id, lineName: item.name, reason })),
    manualLeg,
  });

  // 2. The rows; one more than the limit, so an overflow is seen.
  const raw = await tx.$queryRaw<RawUndoRow[]>(undoRowsSql(orderId, rowLimit + 1));
  // Never a partial answer: every fulfilled line is refused, and the manual leg is unknown.
  if (raw.length > rowLimit) return refuseAll('too-large', null);
  const rows = raw.map(toLedgerRow);

  // 3. The batches' evidence: ONE audit read and ONE attempt read.
  const batchIds = Array.from(new Set(rows.flatMap((row) => (row.batchId === null ? [] : [row.batchId]))));
  const fulfilBatches = new Set<string>();
  const unfulfilBatches = new Set<string>();
  if (batchIds.length > 0) {
    const auditRows = await tx.auditLog.findMany({
      where: {
        batchId: { in: batchIds },
        actionType: { in: [...FULFILLMENT_ACTION_TYPE_LIST, UNFULFILMENT_ACTION_TYPE] },
      },
      orderBy: { id: 'asc' },
      select: UNDO_AUDIT_SELECT,
    });
    const fulfilmentAudit = new Map<string, Array<{ actionType: string; entityId: string | null; details: unknown }>>();
    for (const row of auditRows) {
      if (row.batchId === null) continue;
      if (row.actionType === UNFULFILMENT_ACTION_TYPE) {
        unfulfilBatches.add(row.batchId);
        continue;
      }
      const event = { actionType: row.actionType, entityId: row.entityId, details: row.details };
      const list = fulfilmentAudit.get(row.batchId);
      if (list === undefined) fulfilmentAudit.set(row.batchId, [event]);
      else list.push(event);
    }
    const attempts = await tx.orderAttributionAttempt.findMany({
      where: { batchId: { in: batchIds } },
      orderBy: [{ attemptedAt: 'desc' }, { id: 'desc' }],
      select: UNDO_ATTEMPT_SELECT,
    });
    // Newest first: the first row seen per batch is its latest.
    const latestByBatch = new Map<string, { evidence: string | null }>();
    for (const attempt of attempts) {
      if (!latestByBatch.has(attempt.batchId)) latestByBatch.set(attempt.batchId, { evidence: attempt.evidence });
    }
    // Each batch's population rows (this order's), as `batchEvidence` reads them.
    const populationByBatch = new Map<string, LedgerRow[]>(batchIds.map((batchId) => [batchId, []]));
    for (const row of rows) {
      if (row.batchId !== null && !isBackRow(row)) populationByBatch.get(row.batchId)?.push(row);
    }
    populationByBatch.forEach((populationRows, batchId) => {
      const evidence = batchEvidence(fulfilmentAudit.get(batchId) ?? [], populationRows);
      if (fulfillmentFact(evidence, latestByBatch.get(batchId))) fulfilBatches.add(batchId);
    });
  }

  // 3b. Completeness (FR1-2): the order's own fulfil and unfulfil events, by
  // entity. Skipped when nothing is fulfilled: there is no line to refuse.
  let incomplete = false;
  if (items.length > 0) {
    const events = await tx.auditLog.findMany({
      where: {
        entityType: 'ORDER',
        entityId: orderId,
        actionType: { in: [...FULFILLMENT_ACTION_TYPE_LIST, UNFULFILMENT_ACTION_TYPE] },
      },
      orderBy: { id: 'asc' },
      take: rowLimit + 1,
      select: UNDO_COMPLETENESS_SELECT,
    });
    // Over the limit is the row read's answer: never a partial check.
    if (events.length > rowLimit) return refuseAll('too-large', null);
    const stamped = new Set(batchIds);
    incomplete = events.some((event) => event.batchId === null || !stamped.has(event.batchId));
  }

  // 4 and 7. The nets and the manual leg.
  const ledger = ledgerByProduct(rows, fulfilBatches, unfulfilBatches);
  const batchless = Array.from(ledger.values()).some((entry) => entry.batchlessCorrection);
  let manualUnits = 0;
  ledger.forEach((entry) => {
    manualUnits += Math.max(0, entry.manualOut - entry.manualBack);
  });

  // What the fulfilled lines expect, per product: Σ over every line using it.
  const drafts = items.map(draftOf);
  const expected = new Map<number, number>();
  const addExpected = (productId: number, units: number) =>
    expected.set(productId, (expected.get(productId) ?? 0) + units);
  for (const draft of drafts) {
    if (draft.kind === 'single') addExpected(draft.productId, draft.item.fulfilledQty);
    else if (draft.kind === 'bundle') for (const c of draft.components) addExpected(c.productId, c.units);
  }

  // The manual leg as counted; FR1-3 can still make it unknown once the refusals are known (step 6).
  const countedManualLeg = batchless ? null : { units: manualUnits };

  // 3b's verdict: an incomplete history offers nothing, and names no product or
  // location. Every fulfilled line is refused, so FR1-3 leaves the count as is.
  if (incomplete) return refuseAll('untraceable', countedManualLeg);

  // 8. The product names (and the deleted check): ONE read.
  const productIds = Array.from(expected.keys()).sort((a, b) => a - b);
  const products = new Map<number, { name: string; deletedAt: Date | null }>();
  if (productIds.length > 0) {
    const found = await tx.product.findMany({ where: { id: { in: productIds } }, select: UNDO_PRODUCT_SELECT });
    for (const product of found) products.set(product.id, { name: product.name, deletedAt: product.deletedAt });
  }

  // 5. An expected product's verdict.
  const verdictOf = (productId: number): ProductVerdict =>
    productVerdict(expected.get(productId) ?? 0, ledger.get(productId), products.get(productId));

  // 6. Each line's verdict, before the location names.
  type Undoable = { draft: Exclude<Draft, { kind: 'refused' }>; locationId: number };
  const undoable: Undoable[] = [];
  const refusedByItem = new Map<string, UndoRefusalReason>();
  for (const draft of drafts) {
    if (draft.kind === 'refused') {
      refusedByItem.set(draft.item.id, draft.reason);
      continue;
    }
    if (draft.kind === 'single') {
      const verdict = verdictOf(draft.productId);
      if (verdict.ok) undoable.push({ draft, locationId: verdict.locationId });
      else refusedByItem.set(draft.item.id, verdict.reason);
      continue;
    }
    // A bundle: every component undoable, then all at the ONE same location.
    const reasons: UndoRefusalReason[] = [];
    const locations = new Set<number>();
    for (const component of draft.components) {
      const verdict = verdictOf(component.productId);
      if (verdict.ok) locations.add(verdict.locationId);
      else reasons.push(verdict.reason);
    }
    if (reasons.length > 0) refusedByItem.set(draft.item.id, firstReason(reasons));
    else if (locations.size !== 1) refusedByItem.set(draft.item.id, 'split-location');
    else undoable.push({ draft, locationId: Array.from(locations)[0] });
  }

  // 8. The location names: ONE read.
  const locationIds = Array.from(new Set(undoable.map((u) => u.locationId))).sort((a, b) => a - b);
  const locationNames = new Map<number, string>();
  if (locationIds.length > 0) {
    const found = await tx.location.findMany({ where: { id: { in: locationIds } }, select: UNDO_LOCATION_SELECT });
    for (const location of found) locationNames.set(location.id, location.name);
  }

  const nameOf = (productId: number): string => {
    const product = products.get(productId);
    // An undoable product's row was read just above: a miss is a failed read, not a blank.
    if (product === undefined) throw new RangeError('undo-fulfilment: an undoable product has no row');
    return product.name;
  };
  const lineByItem = new Map<string, UndoLine>();
  for (const { draft, locationId } of undoable) {
    const locationName = locationNames.get(locationId);
    // inventory_logs.locationId has a foreign key: a missing location is a failed read.
    if (locationName === undefined) throw new RangeError('undo-fulfilment: a ledger location has no row');
    // Built field by field: the item's `name` only, never its `variantName`.
    const common = { itemId: draft.item.id, lineName: draft.item.name, locationId, locationName, maxUnits: draft.item.fulfilledQty };
    lineByItem.set(
      draft.item.id,
      draft.kind === 'bundle'
        ? {
            ...common,
            productId: null,
            productName: null,
            components: draft.components.map(
              (c): UndoComponent => ({
                productId: c.productId,
                productName: nameOf(c.productId),
                units: c.units,
                perBundle: c.perBundle,
              }),
            ),
            isBundle: true,
          }
        : {
            ...common,
            productId: draft.productId,
            productName: nameOf(draft.productId),
            components: null,
            isBundle: false,
          },
    );
  }

  // In order-item order, both lists.
  const lines: UndoLine[] = [];
  const refused: UndoRefusedLine[] = [];
  for (const item of items) {
    const line = lineByItem.get(item.id);
    if (line !== undefined) lines.push(line);
    const reason = refusedByItem.get(item.id);
    if (reason !== undefined) refused.push({ itemId: item.id, lineName: item.name, reason });
  }
  // FR1-3: orphaned fulfil units make the manual leg unknown only when no line is refused.
  const manualLeg = refused.length === 0 && orphanedFulfilUnits(ledger, expected) ? null : countedManualLeg;
  return { lines, refused, manualLeg };
}

// ---------------------------------------------------------------------------
// The read
// ---------------------------------------------------------------------------

function orderNotFound(): AppError {
  return new AppError('Order not found', UNDO_FULFILMENT_ERROR_CODES.notFound, 404);
}

/**
 * GET /api/orders/[orderId]/undo-fulfilment's core. `opts.rowLimit` is for
 * the suites only: the route never passes it, so the limit is `UNDO_ROW_LIMIT`.
 */
export async function readUndoFulfilment(
  client: PrismaClient,
  args: ReadUndoFulfilmentArgs,
  opts: { rowLimit?: number } = {},
): Promise<UndoFulfilmentReply> {
  return runWithinBudget((deadline) => runRead(client, args, opts.rowLimit ?? UNDO_ROW_LIMIT, deadline), {
    logPrefix: '[undo-fulfilment]',
    error: () => new AppError('Undo details are unavailable right now.', UNDO_FULFILMENT_ERROR_CODES.unavailable, 503),
  });
}

async function runRead(
  client: PrismaClient,
  args: ReadUndoFulfilmentArgs,
  rowLimit: number,
  deadline: number,
): Promise<UndoFulfilmentReply> {
  if (!Number.isSafeInteger(rowLimit) || rowLimit < 1) {
    throw new RangeError('undo-fulfilment: the row limit must be a positive integer');
  }
  const generatedAt = args.now.toISOString();

  return client.$transaction(async (tx) => {
    // The scope, before any other read. Missing and foreign are one 404.
    const record = await tx.externalOrder.findUnique({
      where: { id: args.orderId },
      select: UNDO_ORDER_SELECT,
    });
    if (record === null) throw orderNotFound();
    if (!args.user.isAdmin) {
      const membership = await tx.userCompany.findFirst({
        where: { userId: args.user.id, companyId: record.companyId },
        select: UNDO_MEMBERSHIP_SELECT,
      });
      if (membership === null) throw orderNotFound();
    }
    // From here on, the server's own id.
    const orderId = record.id;
    const header = {
      scope: 'ok' as const,
      generatedAt,
      orderId,
      orderNumber: record.orderNumber,
      storeName: record.integration.name,
    };

    // K-5 (UF-G1R-4): a cancelled order derives nothing.
    const cancelled =
      record.internalStatus === 'cancelled' ||
      orderGate({ internalStatus: record.internalStatus, nativeStatus: record.nativeStatus }) === 'cancelled';
    if (cancelled) {
      return { ...header, cancelled: true, lines: [], refused: [], manualLeg: null };
    }

    const derived = await deriveUndoFulfilment(tx, { orderId, rowLimit });
    return {
      ...header,
      cancelled: false,
      lines: derived.lines,
      refused: derived.refused,
      manualLeg: derived.manualLeg,
    };
  }, transactionOptions(deadline));
}
