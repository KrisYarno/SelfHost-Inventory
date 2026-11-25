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
 * A BUNDLE AND ITS OWN CHILD LINES ARE ONE ORDER, NOT TWO (F3 S1 FR1, OC-1).
 * A WooCommerce Product Bundles order stores the parent line AND one child
 * line per part; on the dev copy 48 of 69 such orders map the parent to an
 * `isBundle` link and the children to the parts, so `items.ts` expands the
 * parent into the parts and the children name them again. Summed, a correctly
 * packed bundle order reads as half packed for 90 days. So per product the
 * ordered units are the LARGER of the direct lines' sum and the bundle
 * expansion's sum (`fromBundle`), and the fulfilled units the same way. The
 * known residual of max over sum, pinned as an accepted reading: an order with
 * a bundle AND a separate line for one of its parts, outside the
 * parent-plus-children shape, reads the part's ordered units as the max, not
 * the sum (no bundle-linked line exists outside those orders on the copy).
 *
 * WHAT COUNTS AS "SOMETHING WAS DEDUCTED" (F3 S1 FR1, SEC-1; reverses R2-4):
 *   - any fulfilled unit on ANY stored line, unmapped lines included
 *     (`rawFulfilledUnits`, the caller's sum: fulfil can serve an unmapped line
 *     with an override product, `lib/fulfillment.ts:777-783`, and `items.lines`
 *     never carries an unmapped line);
 *   - or a ledger deduction of ANY product stamped to the order, ordered or
 *     not. The workbench's own flow makes the unordered shape: a packer who
 *     adds a substitute by hand to a store order's cart deducts a product the
 *     order never named. Reading that order as `none` puts it back in To pack
 *     as untouched, and invites a second deduction for the same order. So it
 *     reads `partly` (the ordered product is still owed), never `none`.
 * Owed and untracked lines still decide partly against full.
 *
 * "DEDUCTED ELSEWHERE" RAISES ON SUBSTITUTES AND EXTRAS TOO (F3 S1 FR1, CR1-1):
 *   - an ordered product's own ledger units beyond what was fulfilled
 *     (`elsewhere(p)`, below);
 *   - every unit of a product the order did not name (`ordered(p) === 0`):
 *     those feed `elsewhereUnits` only, because there is no cart row to note;
 *   - and a tolerance-balanced substitution credits the ordered products it
 *     stood in for (`tolerance.equivalentGroups[].shortfall[]`), capped at what
 *     each still lacks, so the ordered product's cart row says so. The credit
 *     is per product only: an unordered substitute's own units are already in
 *     `elsewhereUnits`, and one deduction is not counted twice.
 *   - A ROW NOTE NEVER SHOWS WITHOUT THE BAND (F3 S1 FR2, FD1-1): when the
 *     substitute is itself an ORDERED product (2 x 5 mg and 1 x 10 mg ordered,
 *     the 10 mg fulfilled and one more 10 mg deducted), its extra unit is in
 *     no term above, yet the 5 mg is credited. The band and the
 *     acknowledgement read `elsewhereUnits` alone, so it is never less than
 *     the noted units: `elsewhereByProduct` non-empty means `elsewhereUnits > 0`.
 *
 * THE MATCHER'S TOLERANCE IS HONOURED, NOT RE-SPELLED: a product is owed only
 * while its kind AFTER tolerance is non-null, so a balanced substitution (two
 * 5 mg ordered, one 10 mg deducted) owes nothing. Its shortfall list is read
 * as the matcher wrote it, never recomputed.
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
  /** Σ over products of ordered(p) (expanded, bundles counted once; always known). */
  orderedUnits: number;
  /** Σ over ordered products of min(ordered, max(ledger, fulfilled)); null when unknown. */
  takenUnits: number | null;
  /**
   * Σ over ordered products of elsewhere(p), plus every unordered product's
   * ledger units, and never less than Σ elsewhereByProduct (FD1-1); null when unknown.
   */
  elsewhereUnits: number | null;
  /** Ordered products only, each with elsewhereFor(p) > 0; null when unknown. */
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

/** The larger of the sides that are present; a side with no line is not a 0 that wins. */
function larger(direct: number | undefined, bundled: number | undefined): number {
  if (direct === undefined) return bundled ?? 0;
  if (bundled === undefined) return direct;
  return Math.max(direct, bundled);
}

/**
 * Per product `p`, over the union of the ledger side and the ordered lines:
 *
 *   ordered(p)      max(Σ direct lines.quantity, Σ bundle-expanded lines.quantity)
 *   fulfilled(p)    max(Σ direct lines.fulfilledQty, Σ bundle-expanded lines.fulfilledQty)
 *   ledger(p)       max(0, perProduct.deducted)
 *   kind(p)         perProduct.kind (after tolerance)
 *   owed(p)         ordered(p) > 0 AND kind(p) !== null AND max(ledger(p), fulfilled(p)) < ordered(p)
 *   elsewhere(p)    ordered(p) > 0 ? max(0, min(ordered(p) - fulfilled(p), ledger(p) - fulfilled(p))) : 0
 *   credit(p)       Σ the units of p in every balanced tolerance group's shortfall
 *   elsewhereFor(p) min(ordered(p) - fulfilled(p), elsewhere(p) + credit(p)), ordered p only
 *
 *   elsewhereUnits  max(Σ elsewhere(p) over ordered p + Σ ledger(p) over p with ordered(p) === 0,
 *                       Σ elsewhereFor(p))
 *
 * State: `undefined` match -> unknown (`match-error`). Otherwise
 *   any = rawFulfilledUnits > 0 OR some p has ledger(p) > 0;
 *   !any -> none; any AND (some owed(p) OR untracked lines) -> partly;
 *   otherwise full.
 */
export function orderDeductionState(
  match: OrderMatch | undefined,
  items: OrderItems,
  facts: OrderDeductionFacts,
): OrderDeduction {
  const direct = new Map<number, number>();
  const bundled = new Map<number, number>();
  const directFulfilled = new Map<number, number>();
  const bundledFulfilled = new Map<number, number>();
  for (const line of items.lines) {
    addTo(line.fromBundle ? bundled : direct, line.productId, line.quantity);
    addTo(line.fromBundle ? bundledFulfilled : directFulfilled, line.productId, line.fulfilledQty);
  }
  let orderedUnits = 0;
  const ordered = new Map<number, number>();
  const fulfilled = new Map<number, number>();
  for (const productId of Array.from(new Set([...Array.from(direct.keys()), ...Array.from(bundled.keys())]))) {
    const orderedP = larger(direct.get(productId), bundled.get(productId));
    orderedUnits += orderedP;
    ordered.set(productId, orderedP);
    fulfilled.set(productId, larger(directFulfilled.get(productId), bundledFulfilled.get(productId)));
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

  // The ordered products a balanced substitution stood in for, by the units
  // the matcher's tolerance found short (its own report, not re-derived).
  const credit = new Map<number, number>();
  for (const group of match.tolerance?.equivalentGroups ?? []) {
    for (const short of group.shortfall) addTo(credit, short.productId, short.units);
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

    if (ledgerP > 0) something = true;
    if (orderedP > 0 && kindP !== null && takenP < orderedP) owedAny = true;

    if (orderedP > 0) {
      takenUnits += Math.min(orderedP, takenP);
      const elsewhereP = Math.max(0, Math.min(orderedP - fulfilledP, ledgerP - fulfilledP));
      elsewhereUnits += elsewhereP;
      const noted = Math.min(orderedP - fulfilledP, elsewhereP + (credit.get(productId) ?? 0));
      if (noted > 0) elsewhereByProduct[productId] = noted;
    } else {
      // Not ordered: a substitute, or a hand-added extra. Every unit of it was
      // deducted outside the order's lines; there is no cart row to note.
      elsewhereUnits += ledgerP;
    }
  }

  // FD1-1: the floor that keeps a row note from showing without the band and
  // the acknowledgement (an ORDERED substitute's credit is in no term above).
  let notedUnits = 0;
  for (const units of Object.values(elsewhereByProduct)) notedUnits += units;
  elsewhereUnits = Math.max(elsewhereUnits, notedUnits);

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
