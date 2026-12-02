/**
 * THE TO PACK QUEUE'S WIRE SHAPES (facelift F3 S1, plan M1-4; OC-5): the seam
 * between the server half (M1: `lib/workbench/queue.ts` and
 * `GET /api/workbench/queue`) and its two consumers (M2's open path, M3's
 * list). FROZEN at M1 close: a consumer that needs another field asks for a
 * plan change, it does not reach into the order.
 *
 * Every reply is built field by field from these types, never by spreading a
 * database row, so no column the queue does not name (the customer's email,
 * the payload, prices, totals) can reach a response. The route suite proves it
 * against PII-laden fixtures in all four modes.
 *
 * Next-free and Prisma-free: the client imports this module. The one runtime
 * export besides the error codes is the order-mode shape guard M2 stands on.
 *
 * F3 S1R-a (plan A2, REV 2.1 FV-1): the wire is ADDITIVE ONLY. It gains
 * `deduction.owedUnits`, `counts.unknown` and `definitions.unknown`. They are
 * REQUIRED on these types, because this server always sets them; an S1 server
 * (rollback skew) does not, so every client guard and reader tolerates them
 * ABSENT at runtime. The S1 guards ignore unknown keys, so an S1 tab reads an
 * S1R reply; `__tests__/fixtures/s1-guards-828b2fa.ts` pins that.
 *
 * F3 S1R-a2 (plan A2-3, REV 2.1 FV-3): the list reply gains `companyFilter`,
 * REQUIRED here by the same rule; the client tolerates it absent (an S1 or
 * S1R-a1 server), and `__tests__/fixtures/s1r-a1-guards-59bcac4.ts` holds the
 * S1R-a1 list guards an a2 reply must still pass. The Show all and order
 * replies are unchanged.
 */

import type { DeductionReason, DeductionState, OrderDeduction } from '@/lib/reconciliation/order-deduction-state';

export type QueueBucket = 'to-pack' | 'partly' | 'unknown' | 'done';
export type DeductionWord = 'deducted' | 'partly' | 'not-deducted' | 'unknown' | 'not-eligible';

export type QueueRow = {
  id: string;
  orderNumber: string;
  store: { integrationId: string; name: string };
  internalStatus: string;
  nativeStatus: string | null;
  customerName: string | null;
  /** ISO of COALESCE(externalCreatedAt, createdAt) (G1-16). */
  createdAt: string;
  /** Lines and units with quantity - fulfilledQty > 0. */
  lineCount: number;
  unitCount: number;
  /** Unmapped lines, links with a null internal product, and bundle lines (G1-21), counted only while quantity - fulfilledQty > 0 (FR1 D3): the workbench cart's limitation, not the tracking fact `untrackedLines`. */
  undeductibleLineCount: number;
  /** 'not-eligible' when the status is not paid; else none -> to-pack, partly -> partly, unknown -> unknown, full -> done. */
  bucket: QueueBucket | 'not-eligible';
  /** The owner's scalars, `owedUnits` included (F3 S1R-a: inside the deduction, not top-level); never the per-product table. */
  deduction: Omit<OrderDeduction, 'elsewhereByProduct'>;
  /** createdAt < ORDER_LINKING_FROM: typed references were not stamped yet. */
  beforeLinking: boolean;
};

export type QueueListReply = {
  scope: 'ok' | 'no-memberships';
  generatedAt: string;
  /**
   * null exactly when scope is 'no-memberships' (G1-4). F3 S1R-a: `partly`
   * counts the partly bucket only, and `unknown` the unknown (Couldn't check)
   * one; an S1 server sends no `unknown` and counts those rows in `partly`.
   */
  counts: { toPack: number; partly: number; older: number; unknown: number } | null;
  /** True exactly when truncated. */
  countsAreLowerBounds: boolean;
  /** The four §15.2 fold definitions (`lib/workbench/to-pack-copy.ts`); an S1 server sends no `unknown`. */
  definitions: { toPack: string; partly: string; older: string; unknown: string };
  truncated: boolean;
  orders: QueueRow[];
  /**
   * F3 S1R-a2 (spec §15.10; plan A2-3, REV 2.1 FV-4): what the company choice
   * narrowed this reply to, in the server's own words. `ids` are the caller's
   * memberships that exactly matched a requested id, sorted ascending; `of` is
   * the caller's membership count. null exactly when no filter was sent or
   * none of it matched (the reply then covers ALL the caller's companies), and
   * on the no-memberships reply. Never normalised: choosing every membership
   * echoes `{ ids: all, of }`. An S1 or S1R-a1 server sends no key at all.
   */
  companyFilter: { ids: string[]; of: number } | null;
};

export type QueueAllReply = {
  scope: 'ok' | 'no-memberships';
  generatedAt: string;
  orders: Array<QueueRow & { deductionWord: DeductionWord }>;
  hasMore: boolean;
  nextCursor: string | null;
};

export type QueueOrderReply = {
  scope: 'ok';
  generatedAt: string;
  order: QueueRow & { elsewhereByProduct: Record<number, number> | null };
};

export const QUEUE_ERROR_CODES = {
  unavailable: 'QUEUE_UNAVAILABLE',
  notFound: 'NOT_FOUND',
  validation: 'VALIDATION_ERROR',
} as const;

// ---------------------------------------------------------------------------
// The order-mode shape guard (plan REV 3, R2-2)
// ---------------------------------------------------------------------------

/** Records, not arrays: `Record<Union, true>` makes a missing or extra member a compile error. */
const BUCKETS: Readonly<Record<QueueBucket | 'not-eligible', true>> = {
  'to-pack': true,
  partly: true,
  unknown: true,
  done: true,
  'not-eligible': true,
};
const STATES: Readonly<Record<DeductionState, true>> = {
  none: true,
  partly: true,
  full: true,
  unknown: true,
};
const REASONS: Readonly<Record<DeductionReason, true>> = {
  owed: true,
  'untracked-lines': true,
  'match-error': true,
  'read-failed': true,
};

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function isCount(x: unknown): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
}

/**
 * `orderedUnits` alone may be negative: an order the matcher REFUSED (a
 * negative quantity on a line is the usual cause) still reports the sum of
 * what its lines say, and that reply is well-formed, not malformed.
 */
function isUnitSum(x: unknown): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x);
}

function isCountOrNull(x: unknown): boolean {
  return x === null || isCount(x);
}

function isStringOrNull(x: unknown): boolean {
  return x === null || typeof x === 'string';
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * F3 S1R-a (plan FV-1, FV-6): `owedUnits` is a count, null (unknown), or
 * ABSENT: an S1 server never sends it, and the order it describes is still
 * well-formed. A reader that needs the figure narrows it at runtime.
 */
function isDeduction(x: unknown): boolean {
  if (!isObject(x)) return false;
  return (
    typeof x.state === 'string' &&
    hasOwn(STATES, x.state) &&
    Array.isArray(x.reasons) &&
    x.reasons.every((r) => typeof r === 'string' && hasOwn(REASONS, r)) &&
    isUnitSum(x.orderedUnits) &&
    isCountOrNull(x.takenUnits) &&
    (x.owedUnits === undefined || isCountOrNull(x.owedUnits)) &&
    isCountOrNull(x.elsewhereUnits) &&
    isCount(x.untrackedLines)
  );
}

function isElsewhereByProduct(x: unknown): boolean {
  if (x === null) return true;
  if (!isObject(x)) return false;
  return Object.entries(x).every(([key, value]) => /^[0-9]+$/.test(key) && isCount(value));
}

/**
 * True when `x` is a usable order-mode reply. M2 builds a cart from
 * `order.deduction` and `order.elsewhereByProduct`, so a reply that parsed as
 * JSON but is not this shape (an error envelope, a proxy's page, a truncated
 * body) must fail here and fall back to the unknown deduction, never be read.
 */
export function isQueueOrderReply(x: unknown): x is QueueOrderReply {
  if (!isObject(x) || x.scope !== 'ok' || typeof x.generatedAt !== 'string') return false;
  const order = x.order;
  if (!isObject(order)) return false;
  const store = order.store;
  return (
    typeof order.id === 'string' &&
    typeof order.orderNumber === 'string' &&
    isObject(store) &&
    typeof store.integrationId === 'string' &&
    typeof store.name === 'string' &&
    typeof order.internalStatus === 'string' &&
    isStringOrNull(order.nativeStatus) &&
    isStringOrNull(order.customerName) &&
    typeof order.createdAt === 'string' &&
    isCount(order.lineCount) &&
    isCount(order.unitCount) &&
    isCount(order.undeductibleLineCount) &&
    typeof order.bucket === 'string' &&
    hasOwn(BUCKETS, order.bucket) &&
    isDeduction(order.deduction) &&
    typeof order.beforeLinking === 'boolean' &&
    isElsewhereByProduct(order.elsewhereByProduct)
  );
}
