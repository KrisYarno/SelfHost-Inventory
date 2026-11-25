/**
 * THE ORDER STATUS RULES (facelift F3 S1, plan M1-1; G1-23, G2s-6, G2s-13).
 *
 * One owner for "is this store order paid", "is it cancelled" and "what word
 * does its status get". The queue route classifies with them, the To pack rows
 * print the word, and the page and the completion dialog gate on them, so a
 * status rule that changes changes everywhere at once.
 *
 * THE NATIVE STATUS WINS, EVERYWHERE (plan REV 3, R2-9; F3 S1 FR1, CR1-3).
 * `internalStatus` is derived from the native one when an order syncs
 * (`lib/external-orders/shared.ts` `deriveInternalStatus`), but rows exist
 * where the two disagree (the dev copy has internal `pending` with native
 * `processing` twice). The native status is what the store says now, so a
 * paid, cancelled or unpaid native status decides, in both the eligibility
 * rule and the completion gate; only a native status this module has no rule
 * for falls back to the internal one. Both drift shapes are pinned: native
 * `processing` over internal `cancelled` is paid, and native `on-hold` over
 * internal `processing` is unpaid.
 *
 * `out-delivery` and `ready-pickup` are PAID (Kris 2026-11-24). Both come from
 * the Local Delivery and Store Pickup plugin, which places them after
 * `processing`. Its `ldsp-queued` sits before processing, so it is unpaid.
 *
 * Every comparison is lowercased. Pure and Next-free: no imports at all.
 */

/** Kris 2026-11-24 (the ldsp plugin): custom statuses that come after `processing`. */
export const PAID_CUSTOM_STATUSES = ['ready-pickup', 'out-delivery'] as const;

/** b8fed3d: typed references are stamped onto ledger rows from this day (UTC). */
export const ORDER_LINKING_FROM = '2026-08-14';

/** `nativeStatus` is non-null in the schema (`ExternalOrder.nativeStatus`). */
export type StatusPair = { internalStatus: string; nativeStatus: string };

/** Native statuses that mean paid. They win over the internal status. */
export const PAID_NATIVE = ['processing', 'completed', ...PAID_CUSTOM_STATUSES] as const;

/** Native statuses that mean the order will never ship (Woo's cancel and soft-delete states). */
export const CANCELLED_NATIVE = ['cancelled', 'refunded', 'failed', 'trash', 'trashed'] as const;

/** Native statuses that mean not paid yet (`ldsp-queued` sits before processing). They win too. */
export const UNPAID_NATIVE = ['pending', 'on-hold', 'checkout-draft', 'awaiting-payment', 'ldsp-queued'] as const;

/** The internal statuses `deriveInternalStatus` gives a paid order. */
const PAID_INTERNAL: ReadonlySet<string> = new Set(['processing', 'fulfilled']);

const PAID_NATIVE_SET: ReadonlySet<string> = new Set(PAID_NATIVE);
const CANCELLED_NATIVE_SET: ReadonlySet<string> = new Set(CANCELLED_NATIVE);
const UNPAID_NATIVE_SET: ReadonlySet<string> = new Set(UNPAID_NATIVE);

export const CANCELLED_SENTENCE = 'This order was cancelled in Woo: nothing to deduct.';
export const UNPAID_ACK = "This order isn't paid yet.";

/**
 * Lowercased, and tolerant of a missing value at runtime: the type says
 * non-null, but a caller holding an older store shape can still hand over
 * `undefined`, and that must read as "no rule", never throw.
 */
function lower(value: string | null | undefined): string {
  return (value ?? '').toLowerCase();
}

/**
 * Paid, by precedence: a native status in `PAID_NATIVE` is paid; a native
 * status in `CANCELLED_NATIVE` or `UNPAID_NATIVE` is not; anything else is
 * paid when the internal status is `processing` or `fulfilled`.
 */
export function isEligibleStatus(s: StatusPair): boolean {
  const native = lower(s.nativeStatus);
  if (PAID_NATIVE_SET.has(native)) return true;
  if (CANCELLED_NATIVE_SET.has(native) || UNPAID_NATIVE_SET.has(native)) return false;
  return PAID_INTERNAL.has(lower(s.internalStatus));
}

/**
 * The completion gate, by the same precedence:
 *   - a native status in `CANCELLED_NATIVE` -> `cancelled`;
 *   - a native status in `UNPAID_NATIVE` -> `unpaid`;
 *   - a native status in `PAID_NATIVE` -> `ok`;
 *   - otherwise the internal status: `cancelled` -> `cancelled`, `pending` ->
 *     `unpaid`, anything else -> `ok`.
 */
export function orderGate(s: StatusPair): 'cancelled' | 'unpaid' | 'ok' {
  const native = lower(s.nativeStatus);
  if (CANCELLED_NATIVE_SET.has(native)) return 'cancelled';
  if (UNPAID_NATIVE_SET.has(native)) return 'unpaid';
  if (PAID_NATIVE_SET.has(native)) return 'ok';
  const internal = lower(s.internalStatus);
  if (internal === 'cancelled') return 'cancelled';
  if (internal === 'pending') return 'unpaid';
  return 'ok';
}

/**
 * The status words, by native status. A Map, not an object literal: a native
 * status that happens to spell an Object.prototype key (`constructor`) must
 * fall through to the generic rule, never return a function.
 */
const STATUS_WORDS: ReadonlyMap<string, string> = new Map([
  ['processing', 'Processing'],
  ['completed', 'Completed in Woo'],
  ['on-hold', 'On hold'],
  ['pending', 'Pending payment'],
  ['checkout-draft', 'Draft'],
  ['ldsp-queued', 'Queued'],
  ['ready-pickup', 'Ready for pickup'],
  ['out-delivery', 'Out for delivery'],
  ['cancelled', 'Cancelled'],
  ['refunded', 'Refunded'],
  ['failed', 'Failed'],
  ['trash', 'Deleted in Woo'],
  ['trashed', 'Deleted in Woo'],
]);

/**
 * The word a row prints for its status. A native status with no entry above
 * reads as itself, hyphens as spaces and the first letter capitalised
 * (`awaiting-payment` -> "Awaiting payment").
 */
export function statusWord(s: StatusPair): string {
  const native = lower(s.nativeStatus);
  const known = STATUS_WORDS.get(native);
  if (known !== undefined) return known;
  const spaced = native.replace(/-/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
