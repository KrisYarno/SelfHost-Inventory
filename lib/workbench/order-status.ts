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
 * A NATIVE STATUS WITH NO RULE IS NOT "UNPAID" (F3 S1 FR4, QA-3).
 * `deriveInternalStatus` maps every Woo status it does not know to internal
 * `pending`, so internal `pending` under an unruled native status (`shipped`,
 * `draft`, `partially-refunded`) is no evidence the order is unpaid. The gate
 * says `unknown-status` and names the word Woo shows instead; "This order isn't
 * paid yet." stays for `UNPAID_NATIVE`. The eligibility rule is unchanged:
 * such an order is still not eligible, so it is never in To pack, only in
 * Show all.
 *
 * `out-delivery` and `ready-pickup` are PAID (Kris 2026-11-24). Both come from
 * the Local Delivery and Store Pickup plugin, which places them after
 * `processing`. Its `ldsp-queued` sits before processing, so it is unpaid.
 *
 * THE QUEUE'S DATES live here too (F3 S1R-a1, spec §15.9): the order-linking
 * day, the list population's floor and the two windows, so the queue
 * (`queue.ts`) and the fold definitions (`to-pack-copy.ts`) share one owner
 * for every date rule.
 *
 * Every comparison is lowercased. Pure and Next-free: no imports at all.
 */

/** Kris 2026-11-24 (the ldsp plugin): custom statuses that come after `processing`. */
export const PAID_CUSTOM_STATUSES = ['ready-pickup', 'out-delivery'] as const;

/** b8fed3d: typed references are stamped onto ledger rows from this day (UTC). */
export const ORDER_LINKING_FROM = '2026-08-14';

/** Kris 2026-12-01, "start at deploy" (spec §15.9): the To pack lists and counts read only orders dated after this. */
export const QUEUE_STARTS_AT = '2026-12-02T00:00:00.000Z';

/** Kris 2026-12-01 (spec §15.9): `QUEUE_STARTS_AT`'s UTC day, as the fold definitions word it. */
export const QUEUE_STARTS_LABEL = '2 December 2026';

/** One day, in ms: the queue's day arithmetic (`now - N * DAY_MS`). */
export const DAY_MS = 86_400_000;
/** To pack's window: the last 7 days (Kris, round 3). Older holds 8 to 90. */
export const RECENT_DAYS = 7;
/** The list population's window: the last 90 days. */
export const WINDOW_DAYS = 90;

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

/** VERBATIM (F3 S1R-a, spec §15.2 "Cancelled refusal"): the plain-word rule, "deduct" is "take out". */
export const CANCELLED_SENTENCE = "This order was cancelled. There's nothing to take out.";
/** VERBATIM (spec §15.2 "Unpaid acknowledgement", unchanged). */
export const UNPAID_ACK = "This order isn't paid yet.";

/**
 * VERBATIM (F3 S1 FR4, QA-3; F3 S1R-a, spec §15.2 "Unknown status
 * acknowledgement"): the acknowledgement for a native status with no rule, by
 * its word.
 */
export function unknownStatusAck(word: string): string {
  return `Woo shows this order as "${word}". Check it in Woo before packing.`;
}

/** The completion gate's answers. */
export type OrderGate = 'cancelled' | 'unpaid' | 'unknown-status' | 'ok';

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
 *     `unknown-status` (FR4, QA-3: the sync's catch-all, not a payment fact),
 *     anything else -> `ok`.
 * An EMPTY native status is not a word Woo showed (the schema makes it
 * non-null; only an older selection shape hands over none), so there is no
 * status to name: internal `pending` keeps the unpaid gate there, as before.
 */
export function orderGate(s: StatusPair): OrderGate {
  const native = lower(s.nativeStatus);
  if (CANCELLED_NATIVE_SET.has(native)) return 'cancelled';
  if (UNPAID_NATIVE_SET.has(native)) return 'unpaid';
  if (PAID_NATIVE_SET.has(native)) return 'ok';
  const internal = lower(s.internalStatus);
  if (internal === 'cancelled') return 'cancelled';
  if (internal === 'pending') return native === '' ? 'unpaid' : 'unknown-status';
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
  ['checkout-draft', 'Checkout draft'], // FD4-3: distinct from an unruled native 'draft' ("Draft")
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
