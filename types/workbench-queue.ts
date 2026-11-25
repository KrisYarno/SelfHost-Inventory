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
  deduction: Omit<OrderDeduction, 'elsewhereByProduct'>;
  /** createdAt < ORDER_LINKING_FROM: typed references were not stamped yet. */
  beforeLinking: boolean;
};

export type QueueListReply = {
  scope: 'ok' | 'no-memberships';
  generatedAt: string;
  /** null exactly when scope is 'no-memberships' (G1-4). */
  counts: { toPack: number; partly: number; older: number } | null;
  /** True exactly when truncated. */
  countsAreLowerBounds: boolean;
  definitions: { toPack: string; partly: string; older: string };
  truncated: boolean;
  orders: QueueRow[];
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

function isDeduction(x: unknown): boolean {
  if (!isObject(x)) return false;
  return (
    typeof x.state === 'string' &&
    hasOwn(STATES, x.state) &&
    Array.isArray(x.reasons) &&
    x.reasons.every((r) => typeof r === 'string' && hasOwn(REASONS, r)) &&
    isUnitSum(x.orderedUnits) &&
    isCountOrNull(x.takenUnits) &&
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
