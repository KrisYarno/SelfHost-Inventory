/**
 * THE UNDO FULFILMENT READ'S WIRE SHAPE (plan 2026-12-07-undo-fulfilment REV
 * 1.4, U-1 as amended by UF-G1R-1, UF-G1R-2, UF-OCR-4, UF-OCR-5, UF-OCR-10 and
 * UF-OCR-11): the seam between the server half (M1a: `lib/orders/undo-fulfilment.ts`
 * and `GET /api/orders/[orderId]/undo-fulfilment`) and the Undo fulfilment
 * dialog (M2/M3), and, through `UndoDerivation`, the unfulfill route's ledger
 * check (M1b, U-9).
 *
 * What the dialog may put back for ONE store order: which fulfilled lines,
 * how many units each, and at which ONE location; which lines it may not, and
 * why; and how many units were taken out for the order outside the fulfilment.
 *
 * Every reply is built field by field from these types, never by spreading a
 * database row, so no column the read does not name (a customer field, a SKU,
 * a price, a payload, the item's `variantName`, a company id) can reach a
 * response. `lineName` is the order item's `name` ONLY (UF-OCR-11).
 *
 * Next-free and Prisma-free: the client imports this module. Besides the
 * error codes, the runtime export is the shape guard the dialog stands on.
 */

/** Why a fulfilled line cannot be put back here (copy by class, plan "Copy"). */
export type UndoRefusalReason =
  | 'split-location'
  | 'unmapped'
  | 'untraceable'
  | 'deleted-product'
  | 'bundle-snapshot'
  | 'too-large';

/** One component of a bundle line: its product and the units the line's `maxUnits` puts back. */
export type UndoComponent = {
  productId: number;
  productName: string;
  /** The line's `maxUnits` x the snapshot's component quantity. */
  units: number;
  /**
   * FR1-6 (UF-OCC-6a): the snapshot's quantity of this product per ONE bundle
   * (summed when the snapshot names the product twice), so the dialog can
   * count a partial undo's units: `units` = `maxUnits` x `perBundle`.
   */
  perBundle: number;
};

/** A fulfilled line the dialog may put back. */
export type UndoLine = {
  itemId: string;
  /** The order item's `name` only, never its `variantName` (UF-OCR-11). */
  lineName: string;
  /** null for a bundle. */
  productId: number | null;
  /** null for a bundle. */
  productName: string | null;
  /** Bundles only; null for a single-product line. */
  components: UndoComponent[] | null;
  /** The ONE location every unit of the line (every component, for a bundle) was taken out at. */
  locationId: number;
  locationName: string;
  /** The line's `fulfilledQty` (bundle units for a bundle). */
  maxUnits: number;
  isBundle: boolean;
};

/** A fulfilled line the dialog shows but never sends (U-2). */
export type UndoRefusedLine = {
  itemId: string;
  lineName: string;
  reason: UndoRefusalReason;
};

export type UndoFulfilmentReply = {
  scope: 'ok';
  generatedAt: string;
  /** The server's canonical order id (never the id as typed in the request). */
  orderId: string;
  orderNumber: string;
  /** The integration's name. */
  storeName: string;
  /** K-5: when true, `lines` and `refused` are empty and `manualLeg` is null. */
  cancelled: boolean;
  /** In order-item order. Lines with nothing fulfilled appear nowhere. */
  lines: UndoLine[];
  /** In order-item order. */
  refused: UndoRefusedLine[];
  /**
   * K-7 as amended by UF-G1R-1: units taken out for the order outside the
   * fulfilment, net of their put-backs. null when it cannot be counted (a
   * batchless put-back, an over-large ledger, or a cancelled order), never 0
   * for unknown.
   */
  manualLeg: { units: number } | null;
};

/** What the shared helper works out (`deriveUndoFulfilment`), for the read and for M1b's route check. */
export type UndoDerivation = Pick<UndoFulfilmentReply, 'lines' | 'refused' | 'manualLeg'>;

export const UNDO_FULFILMENT_ERROR_CODES = {
  unavailable: 'UNDO_READ_UNAVAILABLE',
  notFound: 'NOT_FOUND',
  validation: 'VALIDATION_ERROR',
} as const;

// ---------------------------------------------------------------------------
// The shape guard (UF-OCR-10, like `isExplainReply`)
// ---------------------------------------------------------------------------

/** A Record, not an array: `Record<Union, true>` makes a missing or extra member a compile error. */
const REASONS: Readonly<Record<UndoRefusalReason, true>> = {
  'split-location': true,
  unmapped: true,
  untraceable: true,
  'deleted-product': true,
  'bundle-snapshot': true,
  'too-large': true,
};

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function isCount(x: unknown): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
}

function isPositive(x: unknown): x is number {
  return isCount(x) && x > 0;
}

function isComponent(x: unknown): boolean {
  if (!isObject(x)) return false;
  return (
    isPositive(x.productId) &&
    typeof x.productName === 'string' &&
    isPositive(x.units) &&
    isPositive(x.perBundle)
  );
}

function isLine(x: unknown): boolean {
  if (!isObject(x)) return false;
  if (
    typeof x.itemId !== 'string' ||
    typeof x.lineName !== 'string' ||
    !isPositive(x.locationId) ||
    typeof x.locationName !== 'string' ||
    !isPositive(x.maxUnits) ||
    typeof x.isBundle !== 'boolean'
  ) {
    return false;
  }
  if (x.isBundle) {
    return (
      x.productId === null &&
      x.productName === null &&
      Array.isArray(x.components) &&
      x.components.length > 0 &&
      x.components.every(isComponent)
    );
  }
  return isPositive(x.productId) && typeof x.productName === 'string' && x.components === null;
}

function isRefusedLine(x: unknown): boolean {
  if (!isObject(x)) return false;
  return (
    typeof x.itemId === 'string' &&
    typeof x.lineName === 'string' &&
    typeof x.reason === 'string' &&
    hasOwn(REASONS, x.reason)
  );
}

/**
 * True when `x` is a usable undo-fulfilment reply. Unknown keys are ignored.
 * A refusal reason this client does not know fails the guard (fail closed:
 * a line is never shown with a guessed reason). A bundle line must carry
 * `productId: null`, `productName: null` and at least one component, each
 * with a positive integer `perBundle` (FR1-6); a single line a product and
 * `components: null`. Anything else that parsed as JSON but is not this shape
 * (an error envelope, a proxy's page, a truncated body, an older server's 404)
 * fails here and is never read.
 */
export function isUndoFulfilmentReply(x: unknown): x is UndoFulfilmentReply {
  if (!isObject(x) || x.scope !== 'ok') return false;
  const manualLeg = x.manualLeg;
  return (
    typeof x.generatedAt === 'string' &&
    typeof x.orderId === 'string' &&
    typeof x.orderNumber === 'string' &&
    typeof x.storeName === 'string' &&
    typeof x.cancelled === 'boolean' &&
    Array.isArray(x.lines) &&
    x.lines.every(isLine) &&
    Array.isArray(x.refused) &&
    x.refused.every(isRefusedLine) &&
    (manualLeg === null || (isObject(manualLeg) && isCount(manualLeg.units)))
  );
}
