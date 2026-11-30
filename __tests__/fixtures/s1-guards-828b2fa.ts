/**
 * THE S1 CLIENT GUARDS, FROZEN AT `828b2fa` (facelift F3 S1R-a, plan
 * Invariants "Skew (a)", F6; spec §15.7 "Skew").
 *
 * SOURCE SHA: 828b2fa (main, "Merge F3 S1 (the workbench To pack queue) into
 * main"), the S1 build an open workbench tab may still be running when the S1R
 * server deploys. Each half below is copied VERBATIM from that commit, never
 * edited, so a pin that reads an S1R reply through it reads it exactly as an S1
 * tab would. An S1R reply that fails here would break every open S1 tab.
 *
 *   1. The ORDER-GUARD half (M1): `isDeduction` and `isQueueOrderReply`, with
 *      every helper they call, from `git show 828b2fa:types/workbench-queue.ts`
 *      lines 75-179. Only the type imports above it are this file's own.
 *   2. The LIST-GUARD half (M2): `isRenderableRow`, `isListReply` and
 *      `isAllReply` from `git show 828b2fa:hooks/use-workbench-queue.ts`
 *      lines 46-89, at the marked place at the end.
 *
 * Not a test suite (the root jest config ignores `__tests__/fixtures/`).
 */

import type { DeductionReason, DeductionState } from "@/lib/reconciliation/order-deduction-state";
import type { QueueAllReply, QueueBucket, QueueListReply, QueueOrderReply } from "@/types/workbench-queue";

// ===========================================================================
// 1. The order-guard half: VERBATIM from 828b2fa:types/workbench-queue.ts:75-179
// ===========================================================================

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

// ===========================================================================
// 2. The list-guard half: VERBATIM from 828b2fa:hooks/use-workbench-queue.ts:46-89
//    (added by M2). Between the two marker lines, not one byte is this file's
//    own; the export below them is.
// ===========================================================================

// ---- BEGIN VERBATIM 828b2fa:hooks/use-workbench-queue.ts:46-89 ----
function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** Enough of a row to render it: the fields the list reads without a fallback. */
function isRenderableRow(x: unknown): boolean {
  return (
    isRecord(x) &&
    typeof x.id === "string" &&
    typeof x.orderNumber === "string" &&
    isRecord(x.store) &&
    typeof x.createdAt === "string" &&
    typeof x.lineCount === "number" &&
    typeof x.unitCount === "number" &&
    typeof x.undeductibleLineCount === "number" &&
    isRecord(x.deduction) &&
    Array.isArray(x.deduction.reasons)
  );
}

function isListReply(x: unknown): x is QueueListReply {
  return (
    isRecord(x) &&
    (x.scope === "ok" || x.scope === "no-memberships") &&
    typeof x.generatedAt === "string" &&
    (x.counts === null || isRecord(x.counts)) &&
    isRecord(x.definitions) &&
    typeof x.truncated === "boolean" &&
    Array.isArray(x.orders) &&
    x.orders.every(isRenderableRow)
  );
}

function isAllReply(x: unknown): x is QueueAllReply {
  return (
    isRecord(x) &&
    (x.scope === "ok" || x.scope === "no-memberships") &&
    typeof x.generatedAt === "string" &&
    typeof x.hasMore === "boolean" &&
    (x.nextCursor === null || typeof x.nextCursor === "string") &&
    Array.isArray(x.orders) &&
    x.orders.every(isRenderableRow)
  );
}
// ---- END VERBATIM ----

/** The S1 list and Show all guards, exported for the skew pins (their bodies above are S1's, untouched). */
export { isListReply, isAllReply };
