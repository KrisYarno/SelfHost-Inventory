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
  orderDeductionState,
  type OrderDeduction,
} from "@/lib/reconciliation/order-deduction-state";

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
    expect(result.elsewhereUnits).toBe(0);
  });

  it("full via a fulfil: fulfilledQty and the ledger agree", () => {
    const items = itemsOf([line(1, 3, 3), line(2, 1, 1)]);
    expect(stateOf(items, [out(1, 3), out(2, 1)])).toEqual({
      state: "full",
      reasons: [],
      orderedUnits: 4,
      takenUnits: 4,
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
    expect(result.elsewhereUnits).toBe(0);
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
      elsewhereUnits: 0,
      elsewhereByProduct: {},
      untrackedLines: 0,
    });
  });

  it("a substitute the tolerance cannot absorb (outside the family) stays an extra: none", () => {
    // Same shape, but the deducted product is outside the family, so tolerance
    // cannot absorb it: its kind stays `extra`, and with no untracked line it
    // does not count (R2-4).
    const items = itemsOf([line(MG5, 2)]);
    const match = matched(items, [out(OTHER, 1)], FAMILY);
    expect(match.perProduct.find((p) => p.productId === OTHER)?.kind).toBe("extra");
    expect(orderDeductionState(match, items, factsOf(0)).state).toBe("none");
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

  it("a hand-added product that was not ordered: elsewhere 0 (G1-6)", () => {
    const items = itemsOf([line(1, 2, 2)]);
    const result = stateOf(items, [out(1, 2), out(9, 1)]);
    expect(result.state).toBe("full");
    expect(result.elsewhereUnits).toBe(0);
    expect(result.elsewhereByProduct).toEqual({});
    expect(result.takenUnits).toBe(2);
  });

  it("[R3, R4] an unrelated extra only, no untracked lines: none (R2-4)", () => {
    // The order's ONLY stamped deduction is a product it never asked for.
    const items = itemsOf([line(1, 2)]);
    const result = stateOf(items, [out(9, 1)]);
    expect(result.state).toBe("none");
    expect(result.reasons).toEqual([]);
    expect(result.takenUnits).toBe(0);
    expect(result.elsewhereUnits).toBe(0);
  });

  it("[R4] the same extra on an order WITH an untracked line counts: partly, untracked", () => {
    // The deduction may stand in for the line the app cannot track (ruling A).
    const items = itemsOf([line(1, 2)], { unmappedLines: 1, unmappedUnits: 1 });
    const result = stateOf(items, [out(9, 1)]);
    expect(result.state).toBe("partly");
    expect(result.reasons).toEqual(["owed", "untracked-lines"]);
    expect(result.elsewhereUnits).toBe(0);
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
      elsewhereUnits: 0,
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

  it("a bundle line, fully fulfilled: its expanded components are what count", () => {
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

  it("an undefined match (the matcher refused the order): unknown, every ledger figure null", () => {
    const items = itemsOf([line(1, 3), line(2, 2)], { unmappedLines: 1, unmappedUnits: 1 });
    expect(orderDeductionState(undefined, items, factsOf(0))).toEqual({
      state: "unknown",
      reasons: ["match-error"],
      orderedUnits: 5,
      takenUnits: null,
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
  });
});

describe("UNKNOWN_DEDUCTION", () => {
  it("read-failed with no ordered units: the client's fallback", () => {
    expect(UNKNOWN_DEDUCTION("read-failed")).toEqual({
      state: "unknown",
      reasons: ["read-failed"],
      orderedUnits: 0,
      takenUnits: null,
      elsewhereUnits: null,
      elsewhereByProduct: null,
      untrackedLines: 0,
    });
  });

  it("match-error carries the ordered units it was given, and every call is a fresh object", () => {
    const a = UNKNOWN_DEDUCTION("match-error", 7);
    expect(a.orderedUnits).toBe(7);
    expect(a.reasons).toEqual(["match-error"]);
    a.reasons.push("owed");
    expect(UNKNOWN_DEDUCTION("match-error", 7).reasons).toEqual(["match-error"]);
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
