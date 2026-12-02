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
 * expansion's sum (`fromBundle`), and the fulfilled units the same way.
 *
 * BUT ONLY IN THAT SHAPE (F3 S1 FR4, QA-1). A bundle link is not only a WPC
 * parent: the mass-map screen can bundle-map any product, so a kit with no
 * child lines can sit beside a separate line for one of its parts. Per product
 * `p`, with direct(p) and bundled(p) the two sides' sums:
 *   - direct(p) < bundled(p): READ AS no child lines stored, so not the WPC
 *     shape, and the two sides as two purchases: the SUM, for the ordered and
 *     the fulfilled units alike;
 *   - direct(p) >= bundled(p): READ AS the WPC shape (children present, maybe
 *     with a standalone extra): the MAX, as above.
 * The trigger is a HEURISTIC, not a fact (FD4-1): order items carry no parent
 * link, and bundled(p) comes from the app's composition, not WPC's. Two
 * accepted residuals, both pinned:
 *   - a real WPC order whose child line holds FEWER units of a part than the
 *     app's expansion (a customer-lowered optional part; an app composition
 *     that differs from WPC's) reads by the SUM: ordered too high, so it stays
 *     `partly` instead of `full`. That fails toward "not done", but leaves the
 *     WPC parent's "fulfil via Order Details" line in reach (the registered
 *     QA-2 hazard). Measured 2026-11-24 on the dev copy: 0 of 161 WPC part
 *     pairs; the S1 runbook counts it on prod.
 *   - a kit beside a separate line of a part whose units EQUAL the kit's
 *     expansion reads as the WPC shape, by the max, and can read done while
 *     EITHER side is unpacked; above the kit's units, the kit side alone can
 *     hide (FD4-2). The runbook counts non-WPC bundle items on prod.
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
 *   - an ordered product's own ledger units beyond what its line records as
 *     fulfilled, ALL of them (F3 S1 FR3, FD2-1): a hand-added extra of an
 *     ordered product past its ordered units left against this order too;
 *   - every unit of a product the order did not name (`ordered(p) === 0`):
 *     those feed `elsewhereUnits` only, because there is no cart row to note;
 *   - and a tolerance-balanced substitution credits the ordered products it
 *     stood in for (`tolerance.equivalentGroups[].shortfall[]`), capped at what
 *     each still lacks, so the ordered product's cart row says so. The credit
 *     is per product only: the substitute's own units are already in
 *     `elsewhereUnits`, and one deduction is not counted twice.
 *
 * TWO FIGURES, TWO UNITS, NEVER COMPARED (F3 S1 FR3, FD2-1/FD2-2):
 *   - `elsewhereUnits` is a PHYSICAL count: the units that left against this
 *     order beyond what its own lines account for: past min(`fulfilledQty`,
 *     the line's quantity), of whatever product left (one accepted exception:
 *     a pre-stamping fulfil plus a later ledgered Adjust on the same product
 *     reads by max, not sum, so it can under-read; see the max-not-sum note). One 10 mg standing in for two 5 mg is 1. It
 *     feeds the band, the acknowledgement and the queue's figure.
 *   - `elsewhereByProduct` is per ORDERED product, in that line's ordered
 *     units: the same 10 mg notes "2" on the 5 mg row, because two of the 5 mg
 *     line's units are what it stood in for. It feeds the row note only.
 *   FR2 floored the first at the sum of the second; that mixed the two units
 *   and overstated what physically left (FD2-2), and is gone.
 *
 * A ROW NOTE NEVER SHOWS WITHOUT THE BAND (F3 S1 FR2, FD1-1), BY CONSTRUCTION
 * (FR3): `elsewhereByProduct` non-empty means `elsewhereUnits > 0`. A product
 * is noted either for its own ledger units beyond its fulfilled ones (which
 * `elsewhereUnits` counts), or for a credit. A credit lands only from a
 * BALANCED tolerance group, whose other side is a product the matcher read
 * `over` or `extra`: its ledger exceeds what the matcher counts as ordered of
 * it, which is at least `ordered(p)` here (the matcher sums the lines; this
 * module takes the larger side, or outside the WPC shape that same sum), and a
 * fulfil never serves more than a line's quantity (`lib/fulfillment.ts`,
 * `remainingQty`). So that substitute's ledger exceeds its fulfilled units,
 * and it counts in `elsewhereUnits`.
 * The suite's property wrapper checks it on every case. The premise is that a
 * line's `fulfilledQty` never exceeds its `quantity`: the fulfil caps it, but
 * the store sync rewrites `quantity` and never `fulfilledQty`
 * (`lib/external-orders/shared.ts`), so a store-side cut after a fulfil can
 * break it. `beyond` is therefore measured against min(fulfilled, ordered)
 * (orchestrator, FR3), which restores the premise for every shape.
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
  /** Σ over products of ordered(p) (expanded, a WPC bundle's parts counted once; always known). */
  orderedUnits: number;
  /** Σ over ordered products of min(ordered, max(ledger, fulfilled)); null when unknown. */
  takenUnits: number | null;
  /**
   * F3 S1R-a (plan A1, spec §15.4): Σ owed(p), the units still to pack, in
   * inventory units (a kit's parts counted singly). Computed HERE only, in the
   * same loop and by the same rule as the `owed` reason: > 0 exactly when
   * partly carries `owed`; 0 for full; for none, Σ ordered(p) over the
   * products whose kind is non-null (all of `orderedUnits` when every kind is
   * `missing`). Null exactly when unknown.
   */
  owedUnits: number | null;
  /**
   * A PHYSICAL unit count (F3 S1 FR3, FD2-1): Σ over ordered products of
   * beyond(p), the ledger units past min(fulfilled, ordered) for the line, plus
   * every unordered product's ledger units. Never compared with
   * `elsewhereByProduct`, which is in ordered units. Null when unknown.
   */
  elsewhereUnits: number | null;
  /**
   * Ordered products only, each with elsewhereFor(p) > 0, in that line's
   * ORDERED units (the row notes; a credit counts the units stood in for).
   * Null when unknown.
   */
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
  owedUnits: null,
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
 * F3 S1 FR4 (QA-1): one product's ordered and fulfilled units from its two
 * sides. Fewer direct units than the bundles expand to means the bundle's
 * children are not stored as lines (not the WPC shape): two purchases, summed.
 * Otherwise the WPC shape, where the children name the parts again: the max.
 * A side with no line is 0, so it never wins the max and adds nothing to the sum.
 */
function combine(
  direct: number,
  bundled: number,
  directFulfilled: number,
  bundledFulfilled: number,
): { ordered: number; fulfilled: number } {
  if (direct < bundled) return { ordered: direct + bundled, fulfilled: directFulfilled + bundledFulfilled };
  return { ordered: Math.max(direct, bundled), fulfilled: Math.max(directFulfilled, bundledFulfilled) };
}

/**
 * Per product `p`, over the union of the ledger side and the ordered lines,
 * with direct(p) = Σ direct lines.quantity and bundled(p) = Σ bundle-expanded
 * lines.quantity (dF(p) and bF(p) their fulfilledQty sums):
 *
 *   ordered(p)      direct(p) < bundled(p) ? direct(p) + bundled(p) : max(direct(p), bundled(p))
 *   fulfilled(p)    direct(p) < bundled(p) ? dF(p) + bF(p) : max(dF(p), bF(p))
 *   ledger(p)       max(0, perProduct.deducted)
 *   kind(p)         perProduct.kind (after tolerance)
 *   owed(p)         ordered(p) > 0 AND kind(p) !== null AND max(ledger(p), fulfilled(p)) < ordered(p)
 *   owedUnits(p)    ordered(p) > 0 AND kind(p) !== null ? max(0, ordered(p) - max(ledger(p), fulfilled(p))) : 0
 *   beyond(p)       max(0, ledger(p) - min(fulfilled(p), ordered(p)))  (physical units)
 *   elsewhere(p)    ordered(p) > 0 ? max(0, min(ordered(p) - fulfilled(p), beyond(p))) : 0   (ordered units)
 *   credit(p)       Σ the units of p in every balanced tolerance group's shortfall
 *   elsewhereFor(p) min(ordered(p) - fulfilled(p), elsewhere(p) + credit(p)), ordered p only
 *
 *   elsewhereUnits  Σ beyond(p) over ordered p + Σ ledger(p) over p with ordered(p) === 0
 *   owedUnits       Σ owedUnits(p); so > 0 exactly when some owed(p) (F3 S1R-a, A1)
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
    const sides = combine(
      direct.get(productId) ?? 0,
      bundled.get(productId) ?? 0,
      directFulfilled.get(productId) ?? 0,
      bundledFulfilled.get(productId) ?? 0,
    );
    orderedUnits += sides.ordered;
    ordered.set(productId, sides.ordered);
    fulfilled.set(productId, sides.fulfilled);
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
  let owedUnits = 0;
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
    // F3 S1R-a (A1): the figure behind the `owed` reason, by the same rule and
    // the same `takenP`, so the two can never disagree.
    owedUnits += orderedP > 0 && kindP !== null ? Math.max(0, orderedP - takenP) : 0;

    if (orderedP > 0) {
      takenUnits += Math.min(orderedP, takenP);
      // FD2-1: every physical unit past the line's own fulfilled record, an
      // extra past the ordered units included; the row note stays capped at
      // what the line still lacks.
      // Orchestrator (FR3 residual): measured against the SMALLER of the line's
      // fulfilled record and what it now asks for. The store sync rewrites
      // `quantity` and never `fulfilledQty`, so a store-side cut after a fulfil
      // leaves fulfilled > ordered; units past what the line now asks for left
      // against this order all the same. This keeps the count physical and the
      // invariant (a row note implies the band) true by construction.
      const beyondP = Math.max(0, ledgerP - Math.min(fulfilledP, orderedP));
      elsewhereUnits += beyondP;
      const elsewhereP = Math.max(0, Math.min(orderedP - fulfilledP, beyondP));
      const noted = Math.min(orderedP - fulfilledP, elsewhereP + (credit.get(productId) ?? 0));
      if (noted > 0) elsewhereByProduct[productId] = noted;
    } else {
      // Not ordered: a substitute, or a hand-added extra. Every unit of it was
      // deducted outside the order's lines; there is no cart row to note.
      elsewhereUnits += ledgerP;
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
    owedUnits,
    elsewhereUnits,
    elsewhereByProduct,
    untrackedLines,
  };
}
