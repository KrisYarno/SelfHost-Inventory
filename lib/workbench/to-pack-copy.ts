/**
 * THE TO PACK STRINGS (facelift F3 S1R-a, plan A2/A3 and F6; spec §15.2, REV
 * 2.3, approved by Kris 2026-11-30 with its strings).
 *
 * One module holds the To pack list's words, so a copy change lands once. The
 * server ships the four fold definitions on every list reply (`definitions`);
 * the client reads them from the reply, and keeps its own copy only as the
 * fallback for a server that does not send one yet (rollback skew).
 *
 * The status and acknowledgement sentences stay in `order-status.ts`, and the
 * skipped-line strings in `skipped-lines.ts`: each next to the rule it words.
 *
 * Pure: no React, no Next, no Prisma, no imports. The client imports it.
 */

/**
 * §15.2, verbatim. The plain-word rule: "deduct" becomes "take out of stock",
 * "line" becomes "item", and a link fact is worded "linked". A list-level
 * unknown is always a match error (a read that failed exists only on an
 * opened order), so the Couldn't check definition names no read.
 */
export const QUEUE_DEFINITIONS = Object.freeze({
  toPack: 'Paid orders from the last 7 days. No stock taken out in this app is linked to them yet.',
  partly:
    "Paid orders from the last 90 days with some stock taken out and linked to them, but not all, or with an item that isn't set up, so the app can't tell if they're finished.",
  older: 'Paid orders from 8 to 90 days ago. No stock taken out in this app is linked to them yet.',
  unknown:
    "The app couldn't work out what was taken out for these orders. Check each one before packing, and tell an admin.",
});
