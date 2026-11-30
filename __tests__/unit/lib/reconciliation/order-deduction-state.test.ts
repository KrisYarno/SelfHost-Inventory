/**
 * @jest-environment node
 *
 * Facelift F3 S1, plan M1-3 — `orderDeductionState`, the ONE owner of
 * "deducted here" (spec REV 2.2 §3.2).
 *
 * The match side of every case is built by the REAL matcher (`matchOrder`),
 * never by hand, so "kind after tolerance" is the matcher's own answer and a
 * fixture cannot invent a kind the matcher would never return.
 *
 * F3 S1R-a (plan A1, F1, FV-8): the module also owns `owedUnits`, the units
 * still to pack. The property wrapper checks the owed rule BY STATE on every
 * case (partly: > 0 exactly when `owed` is a reason; full: 0; none: every
 * ordered unit whose kind is non-null; unknown exactly when null), and an
 * inversion fixture proves that check bites.
 *
 * Then a parser-based source scan (spec I9; lessons 23 and 28): the module
 * never reads the order's class or its gross deducted total. TypeScript's own
 * parser reads the source, so a comment that names either is not a read, and
 * inline inversion fixtures prove the scan bites on every spelling it claims.
 */

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

import {
  matchOrder,
  type DeductedProduct,
  type OrderItems,
  type OrderMatch,
  type OrderedLine,
  type ProductFacts,
} from "@/lib/reconciliation/match";
import {
  UNKNOWN_DEDUCTION,
  orderDeductionState as realOrderDeductionState,
  type OrderDeduction,
} from "@/lib/reconciliation/order-deduction-state";

// ---------------------------------------------------------------------------
// [FR2 FD1-1] THE PROPERTY, checked on every case: a row note implies the band
// ---------------------------------------------------------------------------

/**
 * A result that notes a product (`elsewhereByProduct` has a key) with no
 * `elsewhereUnits` would show the row note with no band and no
 * acknowledgement: those read `elsewhereUnits` alone.
 */
const notesWithoutBand = (d: OrderDeduction): boolean =>
  d.elsewhereByProduct !== null && Object.keys(d.elsewhereByProduct).length > 0 && !((d.elsewhereUnits ?? 0) > 0);

// ---------------------------------------------------------------------------
// [F3 S1R-a F1] THE OWED RULE, by state, checked on every case
// ---------------------------------------------------------------------------

/**
 * ordered(p), spelled again from the module's doc (not imported): per product,
 * the direct lines' sum d and the bundle expansion's sum b; d < b is two
 * purchases (the sum), otherwise the WPC shape (the max).
 */
function orderedByProduct(items: OrderItems): Map<number, number> {
  const direct = new Map<number, number>();
  const bundled = new Map<number, number>();
  for (const l of items.lines) {
    const side = l.fromBundle ? bundled : direct;
    side.set(l.productId, (side.get(l.productId) ?? 0) + l.quantity);
  }
  const ordered = new Map<number, number>();
  for (const productId of Array.from(new Set([...Array.from(direct.keys()), ...Array.from(bundled.keys())]))) {
    const d = direct.get(productId) ?? 0;
    const b = bundled.get(productId) ?? 0;
    ordered.set(productId, d < b ? d + b : Math.max(d, b));
  }
  return ordered;
}

/**
 * What `none` owes (plan F1): Σ ordered(p) over the ordered products whose
 * kind after tolerance is non-null (an ordered product the matcher did not
 * report reads `missing`, the module's fail-closed belt).
 */
function noneOwedOf(match: OrderMatch | undefined, items: OrderItems): number {
  const kinds = new Map((match?.perProduct ?? []).map((p) => [p.productId, p.kind] as const));
  let owed = 0;
  orderedByProduct(items).forEach((ordered, productId) => {
    const kind = kinds.has(productId) ? (kinds.get(productId) ?? null) : "missing";
    if (ordered > 0 && kind !== null) owed += ordered;
  });
  return owed;
}

/** The owed rule a result breaks, or null (plan F1, superseding REV 1's one biconditional). */
function owedRuleBroken(d: OrderDeduction, noneOwed: number): string | null {
  if ((d.owedUnits === null) !== (d.state === "unknown")) return "owedUnits is null exactly when unknown";
  switch (d.state) {
    case "partly":
      return ((d.owedUnits ?? 0) > 0) === d.reasons.includes("owed") ? null : "partly: owedUnits > 0 iff reasons has owed";
    case "full":
      return d.owedUnits === 0 ? null : "full: owedUnits is 0";
    case "none":
      return d.owedUnits === noneOwed ? null : "none: owedUnits is the ordered units with a non-null kind";
    case "unknown":
      return null;
  }
}

/**
 * Every case in this suite calls the module through here, so each one checks
 * both properties on its own result (a filtered run included). The inversion
 * cases at the end prove each check bites.
 */
function orderDeductionState(...args: Parameters<typeof realOrderDeductionState>): OrderDeduction {
  const result = realOrderDeductionState(...args);
  expect(notesWithoutBand(result)).toBe(false);
  expect(owedRuleBroken(result, noneOwedOf(args[0], args[1]))).toBeNull();
  return result;
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const line = (productId: number, quantity: number, fulfilledQty = 0, fromBundle = false): OrderedLine => ({
  productId,
  quantity,
  fulfilledQty,
  fromBundle,
  itemId: `item-${productId}-${quantity}`,
});

const itemsOf = (lines: OrderedLine[], extra: Partial<OrderItems> = {}): OrderItems => ({
  lines,
  unmappedLines: 0,
  unmappedUnits: 0,
  bundleLines: 0,
  unresolvableBundleLines: 0,
  ...extra,
});

const out = (productId: number, units: number, corrected = 0): DeductedProduct => ({
  productId,
  out: units,
  corrected,
});

/** Undecomposable facts: no tolerance can apply. */
const plain = (productId: number): ProductFacts => ({
  productId,
  productName: `Product ${productId}`,
  baseName: null,
  unit: null,
  hundredths: null,
});

/** The tolerance family: the same peptide in 5 mg and 10 mg. */
const MG5 = 501;
const MG10 = 502;
const OTHER = 503;
const FAMILY: ProductFacts[] = [
  { productId: MG5, productName: "BPC-157 5mg", baseName: "BPC-157", unit: "mg", hundredths: 500 },
  { productId: MG10, productName: "BPC-157 10mg", baseName: "BPC-157", unit: "mg", hundredths: 1000 },
  plain(OTHER),
];

function matched(items: OrderItems, deducted: DeductedProduct[], products?: ProductFacts[]): OrderMatch {
  const ids = new Set<number>([...items.lines.map((l) => l.productId), ...deducted.map((d) => d.productId)]);
  return matchOrder({ items, deducted, products: products ?? Array.from(ids).map(plain) });
}

/**
 * The raw fulfilled units the queue core sums over EVERY stored line (plan
 * REV 4, ruling A). For a mapped, non-bundle line that is its own fulfilledQty;
 * a case with a bundle line or a fulfilled UNMAPPED line passes its own figure.
 */
const rawOf = (items: OrderItems): number =>
  items.lines.filter((l) => !l.fromBundle).reduce((sum, l) => sum + l.fulfilledQty, 0);

const factsOf = (rawFulfilledUnits: number) => ({ rawFulfilledUnits });

function stateOf(
  items: OrderItems,
  deducted: DeductedProduct[],
  opts: { products?: ProductFacts[]; raw?: number } = {},
): OrderDeduction {
  return orderDeductionState(matched(items, deducted, opts.products), items, factsOf(opts.raw ?? rawOf(items)));
}

// ---------------------------------------------------------------------------
// The cases (plan M1-3, one each)
// ---------------------------------------------------------------------------

describe("orderDeductionState — the plan's cases", () => {
  it("none: an ordered line with nothing fulfilled and nothing on the ledger", () => {
    const items = itemsOf([line(1, 3)]);
    expect(stateOf(items, [])).toEqual({
      state: "none",
      reasons: [],
      orderedUnits: 3,
      takenUnits: 0,
      // [F3 S1R-a F1] every kind is `missing`, so none owes all of orderedUnits.
      owedUnits: 3,
      elsewhereUnits: 0,
      elsewhereByProduct: {},
      untrackedLines: 0,
    });
  });

  it("partly via a short fulfil: 2 of 5 units taken (G1-5)", () => {
    const items = itemsOf([line(1, 5, 2)]);
    const result = stateOf(items, [out(1, 2)]);
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed"]);
    expect(result.takenUnits).toBe(2);
    expect(result.orderedUnits).toBe(5);
    expect(result.owedUnits).toBe(3);
    expect(result.elsewhereUnits).toBe(0);
  });

  it("full via a fulfil: fulfilledQty and the ledger agree", () => {
    const items = itemsOf([line(1, 3, 3), line(2, 1, 1)]);
    expect(stateOf(items, [out(1, 3), out(2, 1)])).toEqual({
      state: "full",
      reasons: [],
      orderedUnits: 4,
      takenUnits: 4,
      owedUnits: 0,
      elsewhereUnits: 0,
      elsewhereByProduct: {},
      untrackedLines: 0,
    });
  });

  it("full via a pre-stamping fulfil: fulfilledQty only, no ledger rows", () => {
    const items = itemsOf([line(1, 3, 3)]);
    const match = matched(items, []);
    // The matcher sees nothing deducted and calls the product missing; the
    // fulfilled units are what say it was taken.
    expect(match.perProduct[0].kind).toBe("missing");
    const result = orderDeductionState(match, items, factsOf(3));
    expect(result.state).toBe("full");
    expect(result.takenUnits).toBe(3);
    // [F3 S1R-a A1] owed reads max(ledger, fulfilled): the fulfil alone covers it.
    expect(result.owedUnits).toBe(0);
    expect(result.elsewhereUnits).toBe(0);
  });

  it("full via tolerance: 2 x 5 mg ordered, 1 x 10 mg deducted, beside a deducted line", () => {
    // The 5 mg line was packed as one 10 mg (a manual cart or Adjust stamped to
    // the order: no fulfilledQty), and the order's other line was fulfilled.
    const items = itemsOf([line(MG5, 2), line(OTHER, 1, 1)]);
    const match = matched(items, [out(MG10, 1), out(OTHER, 1)], FAMILY);
    expect(match.perProduct.find((p) => p.productId === MG5)?.kind).toBeNull();
    expect(match.perProduct.find((p) => p.productId === MG10)?.kind).toBeNull();
    const result = orderDeductionState(match, items, factsOf(1));
    expect(result.state).toBe("full");
    expect(result.reasons).toEqual([]);
    // takenUnits counts ordered products only: the 5 mg line's own units were never taken.
    expect(result.takenUnits).toBe(1);
    // [F3 S1R-a F1] the tolerance substitute, balanced: the 5 mg's kind is null, so it owes nothing.
    expect(result.owedUnits).toBe(0);
    // [FR1 A3] The substitute is a deduction outside the order's lines: its unit
    // counts, and the 5 mg it stood in for is credited (full is view-only, so
    // no band shows; the queue still says it). [FR3 FD2-1] elsewhereUnits is
    // the physical count, one 10 mg; the note stays in ordered units (2 x 5 mg).
    expect(result.elsewhereUnits).toBe(1);
    expect(result.elsewhereByProduct).toEqual({ [MG5]: 2 });
  });

  it("[R4] tolerance in its single-line form: 2 x 5 mg ordered, ONLY 1 x 10 mg deducted: full", () => {
    // The substitute is not an ordered product, but the matcher's tolerance
    // absorbed it (its kind is null after tolerance), so it counts (ruling A).
    const items = itemsOf([line(MG5, 2)]);
    const match = matched(items, [out(MG10, 1)], FAMILY);
    expect(match.perProduct.every((p) => p.kind === null)).toBe(true);
    expect(orderDeductionState(match, items, factsOf(0))).toEqual({
      state: "full",
      reasons: [],
      orderedUnits: 2,
      // Ordered products only: the 5 mg's own units were never taken.
      takenUnits: 0,
      // [F3 S1R-a F1] balanced by the matcher's tolerance (kind null): nothing owed,
      // although takenUnits is 0. Owed is not orderedUnits - takenUnits.
      owedUnits: 0,
      // [FR1 A3] the substitute's unit, and the 5 mg line it stood in for.
      // [FR3 FD2-1] a physical count: the one 10 mg (FR2's floor made it 2).
      elsewhereUnits: 1,
      elsewhereByProduct: { [MG5]: 2 },
      untrackedLines: 0,
    });
  });

  it("[FR1 A2] a substitute the tolerance cannot absorb (outside the family) still counts: partly, owed", () => {
    // Same shape, but the deducted product is outside the family, so tolerance
    // cannot absorb it: its kind stays `extra`, and the 5 mg line stays owed.
    // It is still a deduction stamped to this order, so the order is not `none`
    // (SEC-1 reverses R2-4): it is elsewhere, with no row to note.
    const items = itemsOf([line(MG5, 2)]);
    const match = matched(items, [out(OTHER, 1)], FAMILY);
    expect(match.perProduct.find((p) => p.productId === OTHER)?.kind).toBe("extra");
    const result = orderDeductionState(match, items, factsOf(0));
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed"]);
    expect(result.elsewhereUnits).toBe(1);
    expect(result.elsewhereByProduct).toEqual({});
  });

  it("elsewhere via an Adjust of 2 on a 3-unit line", () => {
    const items = itemsOf([line(1, 3)]);
    const result = stateOf(items, [out(1, 2)]);
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed"]);
    expect(result.elsewhereUnits).toBe(2);
    expect(result.elsewhereByProduct).toEqual({ 1: 2 });
    expect(result.takenUnits).toBe(2);
  });

  it("[FR1 A3] a hand-added product that was not ordered, on a full order: elsewhere, with no row to note", () => {
    // CR1-1 reverses G1-6: the extra unit was deducted outside the order's
    // lines, so it counts toward elsewhereUnits; it has no cart row, so it never
    // gets an elsewhereByProduct key. Full stays full (view-only: no band).
    const items = itemsOf([line(1, 2, 2)]);
    const result = stateOf(items, [out(1, 2), out(9, 1)]);
    expect(result.state).toBe("full");
    expect(result.elsewhereUnits).toBe(1);
    expect(result.elsewhereByProduct).toEqual({});
    expect(result.takenUnits).toBe(2);
  });

  it("[FR1 A2] an unrelated extra only, no untracked lines: partly, owed (SEC-1 reverses R2-4)", () => {
    // The order's ONLY stamped deduction is a product it never asked for: the
    // workbench's own hand-added-substitute shape. Reading it `none` would put
    // the order back in To pack untouched and invite a second deduction.
    const items = itemsOf([line(1, 2)]);
    const result = stateOf(items, [out(9, 1)]);
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed"]);
    expect(result.takenUnits).toBe(0);
    // Elsewhere (the band and the acknowledgement), with no row note.
    expect(result.elsewhereUnits).toBe(1);
    expect(result.elsewhereByProduct).toEqual({});
  });

  it("[R4] the same extra on an order WITH an untracked line counts: partly, untracked", () => {
    // The deduction may stand in for the line the app cannot track (ruling A).
    const items = itemsOf([line(1, 2)], { unmappedLines: 1, unmappedUnits: 1 });
    const result = stateOf(items, [out(9, 1)]);
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed", "untracked-lines"]);
    // [FR1 A3] and it was deducted outside the order's lines.
    expect(result.elsewhereUnits).toBe(1);
    expect(result.elsewhereByProduct).toEqual({});
  });

  it("an overrun on an ordered product next to a fully deducted one: partly (G1-7)", () => {
    const items = itemsOf([line(1, 2, 2), line(2, 1)]);
    // Product 2: one out, two corrected back — net -1, an overrun.
    const match = matched(items, [out(1, 2), out(2, 1, 2)]);
    expect(match.perProduct.find((p) => p.productId === 2)?.kind).toBe("overrun");
    const result = orderDeductionState(match, items, factsOf(2));
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed"]);
    expect(result.takenUnits).toBe(2);
  });

  it("an overrun only, with no fulfilled units: none", () => {
    const items = itemsOf([line(1, 1)]);
    const result = stateOf(items, [out(1, 1, 2)]);
    expect(result.state).toBe("none");
    expect(result.takenUnits).toBe(0);
    expect(result.elsewhereUnits).toBe(0);
  });

  it("one unmapped line with everything else deducted: partly, untracked (Kris)", () => {
    const items = itemsOf([line(1, 2, 2)], { unmappedLines: 1, unmappedUnits: 1 });
    expect(stateOf(items, [out(1, 2)])).toEqual({
      state: "partly",
      reasons: ["untracked-lines"],
      orderedUnits: 2,
      takenUnits: 2,
      owedUnits: 0,
      elsewhereUnits: 0,
      elsewhereByProduct: {},
      untrackedLines: 1,
    });
  });

  it("an unresolvable bundle line counts as untracked too", () => {
    const items = itemsOf([line(1, 2, 2)], { unresolvableBundleLines: 1 });
    const result = stateOf(items, [out(1, 2)]);
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["untracked-lines"]);
    expect(result.untrackedLines).toBe(1);
  });

  it("owed and untracked together: both reasons, owed first", () => {
    const items = itemsOf([line(1, 5, 2)], { unmappedLines: 2, unmappedUnits: 3 });
    const result = stateOf(items, [out(1, 2)]);
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed", "untracked-lines"]);
    expect(result.untrackedLines).toBe(2);
  });

  it("all lines unmapped, nothing deducted: none", () => {
    const items = itemsOf([], { unmappedLines: 2, unmappedUnits: 4 });
    expect(stateOf(items, [])).toEqual({
      state: "none",
      reasons: [],
      orderedUnits: 0,
      takenUnits: 0,
      owedUnits: 0,
      elsewhereUnits: 0,
      elsewhereByProduct: {},
      untrackedLines: 2,
    });
  });

  it("[R4] all lines unmapped, with a ledgered line: partly, untracked", () => {
    // An Adjust or manual cart stamped to the order: no fulfilledQty anywhere,
    // and no ordered line the matcher can see (`items.ts`: unmapped lines are
    // counters). The untracked lines make the deduction count (ruling A).
    const items = itemsOf([], { unmappedLines: 2, unmappedUnits: 2 });
    const match = matched(items, [out(9, 2)]);
    expect(match.class).toBeNull(); // the matcher's unmatchable: no ordered line at all
    expect(orderDeductionState(match, items, factsOf(0))).toEqual({
      state: "partly",
      reasons: ["untracked-lines"],
      orderedUnits: 0,
      takenUnits: 0,
      owedUnits: 0,
      // [FR1 A3] the stamped product was not ordered: its units are elsewhere.
      elsewhereUnits: 2,
      elsewhereByProduct: {},
      untrackedLines: 2,
    });
  });

  it("[R4] an unmapped line fulfilled with an override product (raw fulfilledQty > 0, no ordered line): partly, untracked", () => {
    // `lib/fulfillment.ts:777-783`: the unmapped line's fulfilledQty is bumped
    // and the override product's SALE is stamped. items.lines never sees the
    // line, so only the raw sum says it was fulfilled.
    const items = itemsOf([], { unmappedLines: 1, unmappedUnits: 1 });
    const stamped = orderDeductionState(matched(items, [out(9, 1)]), items, factsOf(1));
    expect(stamped.state).toBe("partly");
    expect(stamped.reasons).toEqual(["untracked-lines"]);
    expect(stamped.untrackedLines).toBe(1);
    // A pre-stamping override fulfil (no ledger row at all) still counts, on
    // the raw sum alone.
    const prestamp = orderDeductionState(matched(items, []), items, factsOf(1));
    expect(prestamp.state).toBe("partly");
    expect(prestamp.reasons).toEqual(["untracked-lines"]);
    // ...and the same order with nothing fulfilled and nothing stamped is none.
    expect(orderDeductionState(matched(items, []), items, factsOf(0)).state).toBe("none");
  });

  it("[R4 consequence] no stored line at all, with a stamped deduction: full (nothing is left to pack)", () => {
    // The matcher's unmatchable leaves every deducted product's kind null, so
    // the deduction counts; with no ordered and no untracked line nothing is owed.
    const items = itemsOf([]);
    expect(orderDeductionState(matched(items, [out(9, 1)]), items, factsOf(0)).state).toBe("full");
  });

  it("[FR1 A1] a bundle-only order (no child lines), fulfilled through the snapshot: as before, its expanded components are what count", () => {
    // One bundle line of 2, components X x1 and Y x2: items.ts expands it to
    // X 2 and Y 4, with fulfilledQty multiplied the same way.
    const items = itemsOf([line(11, 2, 2, true), line(12, 4, 4, true)], { bundleLines: 1 });
    // The stored bundle line itself: quantity 2, fulfilledQty 2.
    const result = stateOf(items, [out(11, 2), out(12, 4)], { raw: 2 });
    expect(result.state).toBe("full");
    expect(result.orderedUnits).toBe(6);
    expect(result.takenUnits).toBe(6);
  });

  it("a bundle line, half fulfilled: partly, bundle parts counted", () => {
    const items = itemsOf([line(11, 2, 1, true), line(12, 4, 2, true)], { bundleLines: 1 });
    const result = stateOf(items, [out(11, 1), out(12, 2)], { raw: 1 });
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed"]);
    expect(result.takenUnits).toBe(3);
    expect(result.orderedUnits).toBe(6);
  });

  it("[FR1 A1] a WPC order: the parent mapped as a bundle AND its children mapped to the parts, children fulfilled: full", () => {
    // The parent (1 bundle of X x1 and Y x2) expands to X 1 and Y 2; the
    // children name X 1 and Y 2 again. The fulfil ran on the children.
    const items = itemsOf(
      [line(11, 1, 0, true), line(12, 2, 0, true), line(11, 1, 1), line(12, 2, 2)],
      { bundleLines: 1 },
    );
    const match = matched(items, [out(11, 1), out(12, 2)]);
    // The matcher sums the two sides, so it reads each part as half short...
    expect(match.perProduct.find((p) => p.productId === 11)?.kind).toBe("short");
    // ...and the max over the two sides reads the order as packed.
    expect(orderDeductionState(match, items, factsOf(3))).toEqual({
      state: "full",
      reasons: [],
      orderedUnits: 3,
      takenUnits: 3,
      // [F3 S1R-a F1] the WPC shape fully taken owes nothing.
      owedUnits: 0,
      elsewhereUnits: 0,
      elsewhereByProduct: {},
      untrackedLines: 0,
    });
  });

  it("[FR1 A1] a WPC order, nothing packed yet: none, and its units counted once", () => {
    const items = itemsOf(
      [line(11, 1, 0, true), line(12, 2, 0, true), line(11, 1), line(12, 2)],
      { bundleLines: 1 },
    );
    const result = stateOf(items, [], { raw: 0 });
    expect(result.state).toBe("none");
    expect(result.orderedUnits).toBe(3);
    // [F3 S1R-a] the max shape: the parts are owed once, not twice.
    expect(result.owedUnits).toBe(3);
  });

  it("[FR1 A1] a WPC order plus a standalone unit of a part: the max picks the direct total", () => {
    // Children X 1, Y 2 and a standalone X 1 (direct X = 2), beside the
    // parent's expansion X 1, Y 2: X is ordered 2, not 1 and not 3.
    const lines = (standaloneFulfilled: number) => [
      line(11, 1, 0, true),
      line(12, 2, 0, true),
      line(11, 1, 1),
      line(12, 2, 2),
      { ...line(11, 1, standaloneFulfilled), itemId: "item-standalone" },
    ];
    const packed = itemsOf(lines(1), { bundleLines: 1 });
    const all = stateOf(packed, [out(11, 2), out(12, 2)], { raw: 4 });
    expect(all.state).toBe("full");
    expect(all.orderedUnits).toBe(4);
    expect(all.takenUnits).toBe(4);
    // The standalone X not packed yet: still owed.
    const short = itemsOf(lines(0), { bundleLines: 1 });
    const result = stateOf(short, [out(11, 1), out(12, 2)], { raw: 3 });
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed"]);
    expect(result.takenUnits).toBe(3);
    expect(result.orderedUnits).toBe(4);
    // [F3 S1R-a F1, FV-8] the max shape (direct X 2 >= bundled X 1): the standalone X alone is owed.
    expect(result.owedUnits).toBe(1);
  });

  it("[FR1 A1, FR4 QA-1] the accepted residual: a non-WPC bundle plus a separate line of AT LEAST its units of a part reads the max, not the sum", () => {
    // One bundle (X x1, Y x2) with NO child lines, and a separate line of X 1.
    // Truth: X ordered 2. X's direct side (1) is not below its bundled side
    // (1), so it reads as the WPC shape and takes the max, 1: with the bundle
    // packed and the separate X not, the order reads full. Accepted on the
    // TRUE premise (FR4 QA-1; OC-1's "no bundle-linked line outside WPC" was
    // false): order items carry no parent link, so this is indistinguishable
    // from a WPC parent with its child line. Y has no direct side, so it sums
    // to its bundled units either way.
    const items = itemsOf([line(11, 1, 1, true), line(12, 2, 2, true), line(11, 1, 0)], { bundleLines: 1 });
    const result = stateOf(items, [out(11, 1), out(12, 2)], { raw: 1 });
    expect(result.state).toBe("full");
    expect(result.orderedUnits).toBe(3);
  });

  it("[FD4-1 accepted residual] a WPC order whose child holds FEWER units than the app's expansion reads by the SUM: partly, owed (fails toward not done)", () => {
    // The parent {X x2} is an isBundle link (expands to X 2); the customer's
    // WPC child line holds X 1 and was packed. direct 1 < bundled 2 reads as
    // "no children stored", so the sides sum: ordered 3, taken 1.
    const items = itemsOf([line(11, 2, 0, true), line(11, 1, 1)], { bundleLines: 1 });
    const result = orderDeductionState(matched(items, [out(11, 1)]), items, factsOf(1));
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed"]);
    expect(result.orderedUnits).toBe(3);
    expect(result.takenUnits).toBe(1);
    // The residual carries into owed the same way: it reads 2 still to pack.
    expect(result.owedUnits).toBe(2);
  });

  describe("[FR4 QA-1] an admin-made bundle mapping (a kit, no child lines) plus a separate part line", () => {
    // The mass-map screen can bundle-map any product, so a kit is not always a
    // WPC parent. KIT: one kit of A x3, which items.ts expands to A 3 (its
    // fulfilledQty multiplied the same way, through the frozen snapshot).
    const A = 21;
    const B = 22;
    const kit = (fulfilled: boolean) => ({ ...line(A, 3, fulfilled ? 3 : 0, true), itemId: "item-kit" });

    it("the Q/A case: the kit fulfilled, a separate A x1 not: direct 1 < bundled 3 sums, so partly and owed, 4 ordered, 3 taken", () => {
      // Under the max this read 3 of 3 and called the order done, with the
      // separate A never packed.
      const items = itemsOf([kit(true), line(A, 1, 0)], { bundleLines: 1 });
      // The stored lines: the kit (quantity 1, fulfilledQty 1) and the A line (0).
      expect(stateOf(items, [out(A, 3)], { raw: 1 })).toEqual({
        state: "partly",
        reasons: ["owed"],
        orderedUnits: 4,
        takenUnits: 3,
        // [F3 S1R-a F1, FV-8] the sum shape, the kit fully taken: the separate part's unit.
        owedUnits: 1,
        elsewhereUnits: 0,
        elsewhereByProduct: {},
        untrackedLines: 0,
      });
    });

    it("both packed: full, 4 of 4, and nothing reads as deducted elsewhere (the max counted the fourth A as elsewhere, FD3-2)", () => {
      const items = itemsOf([kit(true), line(A, 1, 1)], { bundleLines: 1 });
      expect(stateOf(items, [out(A, 4)], { raw: 2 })).toEqual({
        state: "full",
        reasons: [],
        orderedUnits: 4,
        takenUnits: 4,
        owedUnits: 0,
        elsewhereUnits: 0,
        elsewhereByProduct: {},
        untrackedLines: 0,
      });
      // The same with another line still owed: partly, and still no false
      // elsewhere signal (under the max the fourth A read as 1 elsewhere).
      const owed = itemsOf([kit(true), line(A, 1, 1), line(B, 1)], { bundleLines: 1 });
      const result = stateOf(owed, [out(A, 4)], { raw: 2 });
      expect(result.state).toBe("partly");
      expect(result.reasons).toEqual(["owed"]);
      // Only B: the kit and the separate A are both taken.
      expect(result.owedUnits).toBe(1);
      expect(result.elsewhereUnits).toBe(0);
      expect(result.elsewhereByProduct).toEqual({});
    });

    it("nothing packed: none, its units counted as two purchases (4)", () => {
      const items = itemsOf([kit(false), line(A, 1, 0)], { bundleLines: 1 });
      const result = stateOf(items, [], { raw: 0 });
      expect(result.state).toBe("none");
      expect(result.orderedUnits).toBe(4);
      expect(result.owedUnits).toBe(4);
    });

    it("the mirror, pinned as the ACCEPTED residual: the kit NOT fulfilled, a separate A x3 fulfilled reads full", () => {
      // Truth: 6 ordered, 3 taken. But direct 3 >= bundled 3 is exactly a WPC
      // parent (A x3) with its child line (A 3): order items carry no parent
      // link, so the two shapes cannot be told apart here, and the max reads
      // 3 of 3. Accepted on that premise (FR4 QA-1).
      const items = itemsOf([kit(false), line(A, 3, 3)], { bundleLines: 1 });
      const result = stateOf(items, [out(A, 3)], { raw: 3 });
      expect(result.state).toBe("full");
      expect(result.orderedUnits).toBe(3);
      expect(result.takenUnits).toBe(3);
      // The residual is accepted for owed too (FV-8: not the sum shape, so the max).
      expect(result.owedUnits).toBe(0);
    });
  });

  it("[FR2 FD1-3, registered] the accepted reading: a WPC order plus a balanced substitute reads partly (fails closed)", () => {
    // The parent (1 bundle of OTHER x1 and 5 mg x2) expands to OTHER 1 and
    // 5 mg 2; the children name OTHER 1 and 5 mg 2 again. OTHER was fulfilled
    // on its child line, and the two 5 mg were packed as one 10 mg (an Adjust):
    // truly packed. But the matcher's tolerance balances its SUMMED ordered side
    // (5 mg ordered 4, mass 2000, against the 10 mg's 1000), so no group
    // balances and the 5 mg stays owed. Reading it right needs `match.ts`
    // (registered, not built here); until then it is partly, never full.
    const items = itemsOf(
      [line(OTHER, 1, 0, true), line(MG5, 2, 0, true), line(OTHER, 1, 1), line(MG5, 2)],
      { bundleLines: 1 },
    );
    const match = matched(items, [out(OTHER, 1), out(MG10, 1)], FAMILY);
    expect(match.tolerance?.equivalentGroups ?? []).toEqual([]);
    expect(match.perProduct.find((p) => p.productId === MG5)?.kind).toBe("missing");
    const result = orderDeductionState(match, items, factsOf(1));
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed"]);
    // Still raised: the 10 mg is a product the order never named. No credit,
    // so no row note.
    expect(result.elsewhereUnits).toBe(1);
    expect(result.elsewhereByProduct).toEqual({});
  });

  it("[FR1 A3] partly with a tolerance substitute: elsewhere, and the ordered product it stood in for is credited", () => {
    // 2 x 5 mg packed as 1 x 10 mg (an Adjust), the other line still owed.
    const items = itemsOf([line(MG5, 2), line(OTHER, 1)]);
    const match = matched(items, [out(MG10, 1)], FAMILY);
    expect(match.tolerance?.equivalentGroups[0].shortfall).toEqual([{ productId: MG5, units: 2, hundredths: 500 }]);
    const result = orderDeductionState(match, items, factsOf(0));
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed"]);
    // The band and the acknowledgement: the substitute's own unit, a physical
    // count ([FR3 FD2-1]: 1, the one 10 mg; FR2's floor made it 2).
    expect(result.elsewhereUnits).toBe(1);
    // The row note goes on the ORDERED product; the substitute has no row.
    expect(result.elsewhereByProduct).toEqual({ [MG5]: 2 });
  });

  it("[FR2 FD1-1] the substitute is itself an ORDERED product: its extra unit raises elsewhereUnits, so the band shows with the note", () => {
    // 2 x 5 mg, 1 x 10 mg and one other line ordered. The 10 mg line was
    // fulfilled (fulfilledQty 1, its ledger unit), and one more 10 mg was
    // deducted against the order: the tolerance balances that extra 10 mg
    // against the two 5 mg. The other line is still owed.
    const items = itemsOf([line(MG5, 2), line(MG10, 1, 1), line(OTHER, 1)]);
    const match = matched(items, [out(MG10, 2)], FAMILY);
    expect(match.perProduct.find((p) => p.productId === MG10)?.kind).toBeNull();
    expect(match.tolerance?.equivalentGroups[0].shortfall).toEqual([{ productId: MG5, units: 2, hundredths: 500 }]);
    // The module itself (not the checking wrapper), so a regression reads as
    // the numbers below rather than as the property's boolean.
    const result = realOrderDeductionState(match, items, factsOf(1));
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed"]);
    expect(result.elsewhereByProduct).toEqual({ [MG5]: 2 });
    // [FR3 FD2-1] The 10 mg's extra unit is past its line's fulfilled record
    // (ledger 2, fulfilled 1), so the physical count holds it: 1, one 10 mg.
    // Before FR2 it was capped at the line's quantity and read 0 (a row note
    // with no band and no acknowledgement); FR2's floor made it 2.
    expect(result.elsewhereUnits).toBe(1);
    expect(notesWithoutBand(result)).toBe(false);
  });

  it("[FR3 residual] a store-side quantity cut after a fulfil (fulfilled > quantity) still raises the band with the row note", () => {
    // The 10 mg line was fulfilled 3, then the store cut it to 1 (the sync
    // rewrites quantity, never fulfilledQty). The matcher balances the 10 mg's
    // 2 excess units against 4 x 5 mg, so the 5 mg row is noted; the 2 units
    // past what the 10 mg line now asks for must count physically.
    const items = itemsOf([line(MG10, 1, 3), line(MG5, 4), line(OTHER, 1)]);
    const match = matched(items, [out(MG10, 3)], FAMILY);
    const result = realOrderDeductionState(match, items, factsOf(3));
    expect(result.state).toBe("partly");
    expect(result.elsewhereByProduct).toEqual({ [MG5]: 4 });
    expect(result.elsewhereUnits).toBe(2);
    expect(notesWithoutBand(result)).toBe(false);
    // [F3 S1R-a F1] the cut 10 mg line owes nothing (fulfilled 3 >= 1), the
    // credited 5 mg is balanced (kind null): only the other line's unit.
    expect(result.owedUnits).toBe(1);
    expect(owedRuleBroken(result, noneOwedOf(match, items))).toBeNull();
  });

  it("[FR3 FD2-1] a hand-added extra of an ORDERED product past its ordered units, outside any family: partly, elsewhere 1, no row note", () => {
    // 2 x Widget and 1 x Gadget, different families. Both Widgets were
    // fulfilled, and one more Widget was deducted against the order (a
    // hand-added cart line); the Gadget is still owed. Capped at the Widget
    // line's quantity this read 0: no band and no acknowledgement for a unit
    // that physically left against the order.
    const WIDGET = 601;
    const GADGET = 602;
    const products: ProductFacts[] = [
      { productId: WIDGET, productName: "Widget 10mg", baseName: "Widget", unit: "mg", hundredths: 1000 },
      { productId: GADGET, productName: "Gadget 5mg", baseName: "Gadget", unit: "mg", hundredths: 500 },
    ];
    const items = itemsOf([line(WIDGET, 2, 2), line(GADGET, 1)]);
    const match = matched(items, [out(WIDGET, 3)], products);
    expect(match.perProduct.find((p) => p.productId === WIDGET)?.kind).toBe("over");
    expect(match.tolerance?.equivalentGroups ?? []).toEqual([]);
    expect(orderDeductionState(match, items, factsOf(2))).toEqual({
      state: "partly",
      reasons: ["owed"],
      orderedUnits: 3,
      takenUnits: 2,
      // The Gadget; the Widget's extra unit is not a credit against it.
      owedUnits: 1,
      elsewhereUnits: 1,
      // The Widget line lacks nothing, so it has no row note; the Gadget had
      // nothing deducted for it.
      elsewhereByProduct: {},
      untrackedLines: 0,
    });
  });

  it("[FR1 A3] the shortfall credit is capped at what the ordered product still lacks", () => {
    // One of the two 5 mg was fulfilled before stamping; the 10 mg stood in for both.
    const items = itemsOf([line(MG5, 2, 1), line(OTHER, 1)]);
    const match = matched(items, [out(MG10, 1)], FAMILY);
    const result = orderDeductionState(match, items, factsOf(1));
    expect(result.elsewhereByProduct).toEqual({ [MG5]: 1 });
  });

  it("an undefined match (the matcher refused the order): unknown, every ledger figure null", () => {
    const items = itemsOf([line(1, 3), line(2, 2)], { unmappedLines: 1, unmappedUnits: 1 });
    expect(orderDeductionState(undefined, items, factsOf(0))).toEqual({
      state: "unknown",
      reasons: ["match-error"],
      orderedUnits: 5,
      takenUnits: null,
      // [F3 S1R-a A1] unknown is never a count: "nothing owed" would be a claim.
      owedUnits: null,
      elsewhereUnits: null,
      elsewhereByProduct: null,
      // The items read succeeded, so this one is known.
      untrackedLines: 1,
    });
  });

  it("the known edge, pinned: a pre-stamping fulfil plus a later ledgered Adjust reads as the max, not the sum", () => {
    // 2 fulfilled before stamping (no ledger), then an Adjust of 2 stamped to
    // the order: 4 really left, but the two sources cannot be told apart, so 2.
    const items = itemsOf([line(1, 5, 2)]);
    const result = stateOf(items, [out(1, 2)]);
    expect(result.takenUnits).toBe(2);
    expect(result.elsewhereUnits).toBe(0);
    expect(result.state).toBe("partly");
    // And owed follows the same max: 3 still to pack, where 4 really left.
    expect(result.owedUnits).toBe(3);
  });
});

describe("[F3 S1R-a A1, F1, FV-8] owedUnits: the measured shapes", () => {
  it("a put-back after a FULFIL owes 0: fulfilledQty still holds what was taken (FV-8, S1's accepted cost of the max)", () => {
    // 3 fulfilled (its SALE of 3), then all 3 corrected back. The ledger nets
    // to 0, but the line's fulfilledQty is 3, so max(ledger, fulfilled) is 3.
    const items = itemsOf([line(1, 3, 3)]);
    const result = stateOf(items, [out(1, 3, 3)]);
    expect(result.state).toBe("full");
    expect(result.takenUnits).toBe(3);
    expect(result.owedUnits).toBe(0);
  });

  it("a ledger-only put-back (a cart, then a CORRECTION) raises owed by the units put back", () => {
    // A cart stamped to the order deducts all 3 (no fulfilledQty): nothing owed.
    const items = itemsOf([line(1, 3)]);
    const before = stateOf(items, [out(1, 3)]);
    expect(before.state).toBe("full");
    expect(before.owedUnits).toBe(0);
    // One unit put back: owed rises by 1.
    const one = stateOf(items, [out(1, 3, 1)]);
    expect(one.state).toBe("partly");
    expect(one.reasons).toEqual(["owed"]);
    expect(one.owedUnits).toBe(1);
    // All three put back: nothing is left against the order, so it is none
    // again, and owes all 3.
    const all = stateOf(items, [out(1, 3, 3)]);
    expect(all.state).toBe("none");
    expect(all.owedUnits).toBe(3);
  });

  it("a store-side quantity cut after a fulfil owes 0: fulfilled (3) is past what the line now asks (1)", () => {
    // The store sync rewrote quantity 3 -> 1 and never fulfilledQty.
    const items = itemsOf([line(1, 1, 3)]);
    const result = stateOf(items, [out(1, 3)]);
    expect(result.state).toBe("full");
    expect(result.owedUnits).toBe(0);
    // Never negative: the max(0, ...) floor holds the cut, not a credit.
    expect(result.takenUnits).toBe(1);
  });

  it("a tolerance substitute that does NOT balance owes the ordered product's units in full", () => {
    // Outside the family, so the 5 mg's kind stays `missing`: both units owed.
    const items = itemsOf([line(MG5, 2)]);
    const result = orderDeductionState(matched(items, [out(OTHER, 1)], FAMILY), items, factsOf(0));
    expect(result.state).toBe("partly");
    expect(result.owedUnits).toBe(2);
  });
});

describe("orderDeductionState — fail closed on an unreported ordered product (orchestrator spot-check)", () => {
  it("an ordered product absent from match.perProduct reads as owed, never as balanced", () => {
    const items = itemsOf([line(1, 2), line(2, 3)]);
    const match = matched(items, [out(1, 2)]);
    const trimmed = { ...match, perProduct: match.perProduct.filter((p) => p.productId !== 2) };
    const result = orderDeductionState(trimmed, items, factsOf(0));
    expect(result.state).toBe("partly");
    expect(result.reasons).toContain("owed");
    // [F3 S1R-a] and owed counts it: the same fail-closed reading.
    expect(result.owedUnits).toBe(3);
  });
});

describe("UNKNOWN_DEDUCTION", () => {
  it("read-failed with no ordered units: the client's fallback", () => {
    expect(UNKNOWN_DEDUCTION("read-failed")).toEqual({
      state: "unknown",
      reasons: ["read-failed"],
      orderedUnits: 0,
      takenUnits: null,
      owedUnits: null,
      elsewhereUnits: null,
      elsewhereByProduct: null,
      untrackedLines: 0,
    });
  });

  it("match-error carries the ordered units it was given, and every call is a fresh object", () => {
    const a = UNKNOWN_DEDUCTION("match-error", 7);
    expect(a.orderedUnits).toBe(7);
    expect(a.owedUnits).toBeNull();
    expect(a.reasons).toEqual(["match-error"]);
    a.reasons.push("owed");
    expect(UNKNOWN_DEDUCTION("match-error", 7).reasons).toEqual(["match-error"]);
  });
});

describe("[FR2 FD1-1] the property's check bites (an inversion fixture)", () => {
  it("a noted product with no elsewhere units is caught; with units, or with no note, it is not", () => {
    const base: OrderDeduction = {
      state: "partly",
      reasons: ["owed"],
      orderedUnits: 4,
      takenUnits: 1,
      owedUnits: 3,
      elsewhereUnits: 0,
      elsewhereByProduct: { [MG5]: 2 },
      untrackedLines: 0,
    };
    expect(notesWithoutBand(base)).toBe(true);
    expect(notesWithoutBand({ ...base, elsewhereUnits: null })).toBe(true);
    expect(notesWithoutBand({ ...base, elsewhereUnits: 2 })).toBe(false);
    expect(notesWithoutBand({ ...base, elsewhereByProduct: {} })).toBe(false);
    expect(notesWithoutBand(UNKNOWN_DEDUCTION("read-failed"))).toBe(false);
  });
});

describe("[F3 S1R-a F1] the owed rule's check bites, state by state (an inversion fixture, as FD1-1)", () => {
  const partly: OrderDeduction = {
    state: "partly",
    reasons: ["owed"],
    orderedUnits: 4,
    takenUnits: 1,
    owedUnits: 3,
    elsewhereUnits: 0,
    elsewhereByProduct: {},
    untrackedLines: 0,
  };
  const full: OrderDeduction = { ...partly, state: "full", reasons: [], takenUnits: 4, owedUnits: 0 };
  const none: OrderDeduction = { ...partly, state: "none", reasons: [], takenUnits: 0, owedUnits: 4 };

  it.each<[string, OrderDeduction, number]>([
    ["partly, owed as a reason, owes 0", { ...partly, owedUnits: 0 }, 4],
    ["partly, untracked only, owes 2", { ...partly, reasons: ["untracked-lines"], owedUnits: 2, untrackedLines: 1 }, 4],
    ["partly with a null figure", { ...partly, owedUnits: null }, 4],
    ["full owes 1", { ...full, owedUnits: 1 }, 4],
    ["full with a null figure", { ...full, owedUnits: null }, 4],
    ["none owes less than its ordered units with a non-null kind", { ...none, owedUnits: 3 }, 4],
    ["none owes 0 (the REV 1 biconditional's reading)", { ...none, owedUnits: 0 }, 4],
    ["unknown with a count", { ...UNKNOWN_DEDUCTION("match-error", 4), owedUnits: 0 }, 4],
  ])("caught: %s", (_label, deduction, noneOwed) => {
    expect(owedRuleBroken(deduction, noneOwed)).not.toBeNull();
  });

  it.each<[string, OrderDeduction, number]>([
    ["partly, owed, owes 3", partly, 4],
    ["partly, untracked only, owes 0", { ...partly, reasons: ["untracked-lines"], owedUnits: 0, untrackedLines: 1 }, 4],
    ["full owes 0", full, 4],
    ["none owes its ordered units", none, 4],
    ["none, a balanced product's units left out", { ...none, owedUnits: 2 }, 2],
    ["unknown, null", UNKNOWN_DEDUCTION("read-failed"), 0],
  ])("passes: %s", (_label, deduction, noneOwed) => {
    expect(owedRuleBroken(deduction, noneOwed)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// I9: the forbidden reads, by TypeScript's parser
// ---------------------------------------------------------------------------

const FORBIDDEN_MEMBERS: ReadonlySet<string> = new Set(["class", "deductedUnits"]);

function unwrap(expr: ts.Expression): ts.Expression {
  let e = expr;
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isTypeAssertionExpression(e)
  ) {
    e = e.expression;
  }
  return e;
}

/**
 * The self-tests below drive this on inline strings (an inversion case has to
 * be a string nobody can delete by accident). Every
 * VALUE read of a forbidden member in `text`: `x.class`, `x?.deductedUnits`,
 * `x["class"]`, and destructuring (`const { deductedUnits } = x`,
 * `const { class: c } = x`). Comments, strings and type positions are not reads.
 */
function forbiddenReads(text: string): string[] {
  const sf = ts.createSourceFile("scan.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const hits: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && FORBIDDEN_MEMBERS.has(node.name.text)) {
      hits.push(`.${node.name.text}`);
    } else if (ts.isElementAccessExpression(node)) {
      const arg = unwrap(node.argumentExpression);
      if (ts.isStringLiteralLike(arg) && FORBIDDEN_MEMBERS.has(arg.text)) hits.push(`["${arg.text}"]`);
    } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const key = node.propertyName ?? node.name;
      const keyText = ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : null;
      if (keyText !== null && FORBIDDEN_MEMBERS.has(keyText)) hits.push(`{ ${keyText} }`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

describe("I9 — the module never reads the order's class or gross deducted total (parser scan)", () => {
  const MODULE = "lib/reconciliation/order-deduction-state.ts";

  it("the module's source has no forbidden read", () => {
    const text = fs.readFileSync(path.join(process.cwd(), MODULE), "utf8");
    expect(text.length).toBeGreaterThan(500); // the scan read the real file, not nothing
    expect(forbiddenReads(text)).toEqual([]);
  });

  describe("inversion fixtures: each spelling trips the scan", () => {
    it.each([
      ["a member read", "const c = match.class;", [".class"]],
      ["an optional chain", "const n = match?.deductedUnits ?? 0;", [".deductedUnits"]],
      ["through a cast", "const c = (match as any).class;", [".class"]],
      ["an element access", 'const n = match["deductedUnits"];', ['["deductedUnits"]']],
      ["a template-literal element access", "const c = match[`class`];", ['["class"]']],
      ["destructuring", "const { deductedUnits } = match;", ["{ deductedUnits }"]],
      ["destructuring with a rename", "const { class: cls } = match;", ["{ class }"]],
      ["a parameter pattern", "function f({ class: k }: any) { return k; }", ["{ class }"]],
    ])("%s", (_label, fixture, expected) => {
      expect(forbiddenReads(fixture)).toEqual(expected);
    });
  });

  describe("and what is NOT a read stays quiet", () => {
    it.each([
      ["a comment", "// never reads match.class or match.deductedUnits\nconst x = 1;"],
      ["a block comment", "/* match['class'] */ const x = 1;"],
      ["a string", 'const s = "match.class and match.deductedUnits";'],
      ["the per-product net", "const n = product.deducted;"],
      ["a type position", "type C = OrderMatch['class'];"],
    ])("%s", (_label, fixture) => {
      expect(forbiddenReads(fixture)).toEqual([]);
    });
  });
});
