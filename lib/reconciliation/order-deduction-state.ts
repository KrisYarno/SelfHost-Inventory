/**
 * "DEDUCTED HERE", SAID ONCE (facelift F3 S1, plan M1-3; spec REV 2.2 §3.2).
 *
 * The To pack queue, the open path and the completion dialog all ask the same
 * question of one order: has this app already taken stock out for it, all of
 * it, some of it, or none? This module is the only place that answers it. It
 * is PURE: one `OrderMatch` (the producer's ledger side, after the matcher's
 * tolerance), one `OrderItems` (the expanded ordered side) and the order's raw
 * fulfilled units in, one `OrderDeduction` out. No Prisma, no I/O, no clock.
 *
 * TWO SOURCES, both needed (F3-G2s-2):
 *   - the order-linked ledger, netted per product by the producer
 *     (`perProduct[].deducted`, out minus corrected; negative after an
 *     overrun, read here as 0);
 *   - `fulfilledQty` on the order's lines, bundle-expanded by `items.ts`, which
 *     covers fulfils made before the ledger was stamped.
 * A product's taken units are the LARGER of the two, never their sum: a fulfil
 * writes both, so adding them would count it twice. The known cost, pinned: a
 * pre-stamping fulfil plus a later ledgered Adjust on the same product reads as
 * the max, not the sum.
 *
 * WHAT COUNTS AS "SOMETHING WAS DEDUCTED" (plan REV 4, M1 ruling A):
 *   - any fulfilled unit on ANY stored line, unmapped lines included
 *     (`rawFulfilledUnits`, the caller's sum: fulfil can serve an unmapped line
 *     with an override product, `lib/fulfillment.ts:777-783`, and `items.lines`
 *     never carries an unmapped line);
 *   - or a ledger deduction of a product that is ordered, OR that the matcher's
 *     tolerance absorbed (its kind is null after tolerance), OR on an order with
 *     an untracked line (the deduction may stand in for that line).
 * Only an unrelated extra on an order with NO untracked line leaves the order
 * `none` (R2-4). An extra never counts as "deducted elsewhere" either (G1-6).
 *
 * THE MATCHER'S TOLERANCE IS HONOURED, NOT RE-SPELLED: a product is owed only
 * while its kind AFTER tolerance is non-null, so a balanced substitution (two
 * 5 mg ordered, one 10 mg deducted) owes nothing.
 *
 * FORBIDDEN READS (spec I9): the order's class and its gross deducted total are
 * never read here. The class is the admin surface's vocabulary, and the gross
 * total ignores corrections; the queue keys on the per-product facts alone. A
 * parser-based scan in this module's suite holds the line.
 *
 * Next-free, Prisma-free and textually write-free, like the rest of this
 * directory.
 */

import type { OrderItems, OrderMatch } from './match';

export type DeductionState = 'none' | 'partly' | 'full' | 'unknown';
export type DeductionReason = 'owed' | 'untracked-lines' | 'match-error' | 'read-failed';

export type OrderDeduction = {
  state: DeductionState;
  /** [] for none and full; for partly, `owed` then `untracked-lines`; for unknown, its one reason. */
  reasons: DeductionReason[];
  /** Σ items.lines[].quantity (expanded; always known). */
  orderedUnits: number;
  /** Σ over ordered products of min(ordered, max(ledger, fulfilled)); null when unknown. */
  takenUnits: number | null;
  /** Σ over products of elsewhere(p); null when unknown. */
  elsewhereUnits: number | null;
  /** Only the products with elsewhere(p) > 0; null when unknown. */
  elsewhereByProduct: Record<number, number> | null;
  /** items.unmappedLines + items.unresolvableBundleLines. */
  untrackedLines: number;
};

/**
 * The answer when the question could not be asked: the matcher refused the
 * order (`match-error`), or the read that would have carried the answer failed
 * (`read-failed`, the client's fallback). Every unit figure that would need the
 * ledger is null, never 0: "nothing deducted" is a claim, and unknown is not it.
 */
export const UNKNOWN_DEDUCTION = (
  reason: 'match-error' | 'read-failed',
  orderedUnits = 0,
): OrderDeduction => ({
  state: 'unknown',
  reasons: [reason],
  orderedUnits,
  takenUnits: null,
  elsewhereUnits: null,
  elsewhereByProduct: null,
  untrackedLines: 0,
});

function addTo(map: Map<number, number>, key: number, value: number): void {
  map.set(key, (map.get(key) ?? 0) + value);
}

/** What the caller knows about the order that `OrderItems` cannot carry. */
export type OrderDeductionFacts = {
  /** Σ fulfilledQty over ALL the order's stored items, unmapped lines included (unexpanded). */
  rawFulfilledUnits: number;
};

/**
 * Per product `p`, over the union of the ledger side and the ordered lines:
 *
 *   ordered(p)    Σ lines.quantity
 *   fulfilled(p)  Σ lines.fulfilledQty (bundle-expanded)
 *   ledger(p)     max(0, perProduct.deducted)
 *   kind(p)       perProduct.kind (after tolerance)
 *   owed(p)       ordered(p) > 0 AND kind(p) !== null AND max(ledger(p), fulfilled(p)) < ordered(p)
 *   elsewhere(p)  ordered(p) > 0 ? max(0, min(ordered(p) - fulfilled(p), ledger(p) - fulfilled(p))) : 0
 *
 * State: `undefined` match -> unknown (`match-error`). Otherwise
 *   any = rawFulfilledUnits > 0 OR some p has ledger(p) > 0 AND
 *         (ordered(p) > 0 OR kind(p) === null OR untrackedLines > 0);
 *   !any -> none; any AND (some owed(p) OR untracked lines) -> partly;
 *   otherwise full.
 */
export function orderDeductionState(
  match: OrderMatch | undefined,
  items: OrderItems,
  facts: OrderDeductionFacts,
): OrderDeduction {
  let orderedUnits = 0;
  const ordered = new Map<number, number>();
  const fulfilled = new Map<number, number>();
  for (const line of items.lines) {
    orderedUnits += line.quantity;
    addTo(ordered, line.productId, line.quantity);
    addTo(fulfilled, line.productId, line.fulfilledQty);
  }
  const untrackedLines = items.unmappedLines + items.unresolvableBundleLines;

  if (match === undefined) {
    // The items read succeeded, so the untracked count is known even here.
    return { ...UNKNOWN_DEDUCTION('match-error', orderedUnits), untrackedLines };
  }

  const ledger = new Map<number, number>();
  const kinds = new Map<number, string | null>();
  for (const product of match.perProduct) {
    ledger.set(product.productId, Math.max(0, product.deducted));
    kinds.set(product.productId, product.kind);
  }

  const productIds = Array.from(new Set([...Array.from(ordered.keys()), ...Array.from(ledger.keys())])).sort(
    (a, b) => a - b,
  );

  let something = facts.rawFulfilledUnits > 0;
  let owedAny = false;
  let takenUnits = 0;
  let elsewhereUnits = 0;
  const elsewhereByProduct: Record<number, number> = {};

  for (const productId of productIds) {
    const orderedP = ordered.get(productId) ?? 0;
    const fulfilledP = fulfilled.get(productId) ?? 0;
    const ledgerP = ledger.get(productId) ?? 0;
    // Fail closed (orchestrator, M1 spot-check): an ORDERED product the matcher
    // did not report reads as still owed ('missing'), never as balanced. The
    // matcher reports every product on either side, so this is a belt — but a
    // silent `null` here would read an unreported line as packed.
    const kindP = kinds.has(productId) ? (kinds.get(productId) ?? null) : orderedP > 0 ? 'missing' : null;
    const takenP = Math.max(ledgerP, fulfilledP);

    if (ledgerP > 0 && (orderedP > 0 || kindP === null || untrackedLines > 0)) something = true;
    if (orderedP > 0 && kindP !== null && takenP < orderedP) owedAny = true;
    if (orderedP > 0) takenUnits += Math.min(orderedP, takenP);

    const elsewhereP =
      orderedP > 0 ? Math.max(0, Math.min(orderedP - fulfilledP, ledgerP - fulfilledP)) : 0;
    if (elsewhereP > 0) {
      elsewhereUnits += elsewhereP;
      elsewhereByProduct[productId] = elsewhereP;
    }
  }

  const reasons: DeductionReason[] = [];
  let state: DeductionState;
  if (!something) {
    state = 'none';
  } else if (owedAny || untrackedLines > 0) {
    state = 'partly';
    if (owedAny) reasons.push('owed');
    if (untrackedLines > 0) reasons.push('untracked-lines');
  } else {
    state = 'full';
  }

  return {
    state,
    reasons,
    orderedUnits,
    takenUnits,
    elsewhereUnits,
    elsewhereByProduct,
    untrackedLines,
  };
}
