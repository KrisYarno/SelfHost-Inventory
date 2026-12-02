// @jest-environment node
//
// W2-1 ride-along (registered at W0.5-a) — the STRUCTURAL `class` field on
// UnmappedExternalItem.
//
// Until now the three classes the array mixes were re-DERIVED downstream from a
// heuristic: "no external product reference" meant mapped-but-not-loaded. That
// works only because the push site that omits the reference happens to be the
// one that means it. The hook already KNOWS which branch it took; the field
// records it instead of re-deducing it, and `classifySkippedLine` trusts the
// recorded value when it is there.
//
// The fallback stays for any line built without the field (a caller outside the
// hook, or a store snapshot that predates it) — deleting it would turn a
// missing field into a WRONG class rather than a degraded one.
import * as fs from "fs";
import * as path from "path";
import {
  SKIPPED_LINE_CLASSES,
  SKIPPED_LINE_COPY,
  SKIPPED_LINE_LABEL,
  classifySkippedLine,
  type SkippedLineClass,
} from "@/lib/workbench/skipped-lines";

describe("classifySkippedLine — the recorded class wins", () => {
  it("returns the structural class when the line carries one", () => {
    expect(classifySkippedLine({ class: "bundle" })).toBe("bundle");
    expect(classifySkippedLine({ class: "unavailable" })).toBe("unavailable");
    expect(classifySkippedLine({ class: "unmapped" })).toBe("unmapped");
  });

  it("trusts the recorded class over what the heuristic would have guessed", () => {
    // The heuristic reads "has an external reference" as `unmapped`; the hook
    // recorded `unavailable`. The hook knows which branch it took — it wins.
    expect(
      classifySkippedLine({ class: "unavailable", externalProductId: "wc-p-1" })
    ).toBe("unavailable");
  });

  it("falls back to the as-built heuristic when no class is recorded", () => {
    expect(classifySkippedLine({ isBundle: true })).toBe("bundle");
    expect(classifySkippedLine({})).toBe("unavailable");
    expect(classifySkippedLine({ externalProductId: "wc-p-1" })).toBe("unmapped");
    expect(classifySkippedLine({ externalVariantId: "wc-v-1" })).toBe("unmapped");
  });
});

// ---------------------------------------------------------------------------
// Facelift F0-1 (plan 2026-11-17-facelift-f0, part 1 + fold (a)): the FOURTH
// class. A mapped single whose product IS loaded but has nothing in stock at the
// selected location used to be dropped from every surface; it is now a skipped
// line of its own, stamped `'out-of-stock'` by the hook. The recorded class
// must win here exactly as the other three do — the heuristic below would call
// the same payload `unavailable` (no reference) or `unmapped` (a reference).
// ---------------------------------------------------------------------------

describe("F0-1 — the out-of-stock class", () => {
  it("the recorded 'out-of-stock' class wins over both heuristic answers", () => {
    expect(classifySkippedLine({ class: "out-of-stock" })).toBe("out-of-stock");
    expect(
      classifySkippedLine({ class: "out-of-stock", externalProductId: "wc-p-1" })
    ).toBe("out-of-stock");
  });

  // F3 S1R-a (plan F9, REV 2.1 Leftovers): the summary nouns had one consumer,
  // the alert's header, which now counts items ("N items won't come out of
  // stock:"), so the export went with it. The copy and the label stay.
  it("carries its own copy and label, byte for byte", () => {
    expect(SKIPPED_LINE_COPY["out-of-stock"]).toBe("none in stock here — not deducted");
    expect(SKIPPED_LINE_LABEL["out-of-stock"]).toBe("Out of stock here");
  });

  it("renders after the two unmapped classes and before the informational bundles", () => {
    // F3 S1R-a (plan F4): `link-without-product` sits right after `unmapped`.
    expect(SKIPPED_LINE_CLASSES).toEqual(["unmapped", "link-without-product", "unavailable", "out-of-stock", "bundle"]);
  });
});

// ---------------------------------------------------------------------------
// F3 S1R-a (spec §15.2, §15.4; plan A6, F4): the fifth class,
// `link-without-product`, and the plain-word copy for the unmapped one.
// ---------------------------------------------------------------------------

describe("F3 S1R-a — every class is rendered (plan F4's completeness pin)", () => {
  // A class the type gains and this record lacks fails `tsc` here; a class the
  // record names and the render order lacks fails the assertion below. Either
  // way a class can never be tap-required in the dialog with nothing to tap.
  const EVERY_CLASS: Record<SkippedLineClass, true> = {
    unmapped: true,
    "link-without-product": true,
    unavailable: true,
    "out-of-stock": true,
    bundle: true,
  };

  it("the render order names every class exactly once", () => {
    expect([...SKIPPED_LINE_CLASSES].sort()).toEqual(Object.keys(EVERY_CLASS).sort());
    expect(new Set(SKIPPED_LINE_CLASSES).size).toBe(SKIPPED_LINE_CLASSES.length);
  });

  it("every class has its copy and its label", () => {
    for (const lineClass of Object.keys(EVERY_CLASS) as SkippedLineClass[]) {
      expect(SKIPPED_LINE_COPY[lineClass]).toEqual(expect.any(String));
      expect(SKIPPED_LINE_LABEL[lineClass]).toEqual(expect.any(String));
    }
  });
});

describe("F3 S1R-a — the two classes S1R-a words (§15.2, verbatim)", () => {
  it("an item not set up: its tail and its label", () => {
    expect(SKIPPED_LINE_COPY.unmapped).toBe(
      "isn't set up in this app, so its stock won't go down. Pack it as normal and tell an admin."
    );
    expect(SKIPPED_LINE_LABEL.unmapped).toBe("Not set up");
  });

  it("a link with no product: its tail and its label", () => {
    expect(SKIPPED_LINE_COPY["link-without-product"]).toBe(
      "is linked to nothing in stock. An admin needs to remove that link and set it up again."
    );
    expect(SKIPPED_LINE_LABEL["link-without-product"]).toBe("Linked to nothing");
  });

  it("the recorded class wins over both heuristic answers, as the others' do", () => {
    expect(classifySkippedLine({ class: "link-without-product" })).toBe("link-without-product");
    expect(classifySkippedLine({ class: "link-without-product", externalProductId: "wc-p-1" })).toBe(
      "link-without-product"
    );
  });

  it("the other three classes keep their copy (S3 words them)", () => {
    expect(SKIPPED_LINE_COPY.unavailable).toBe("mapped but unavailable — not deducted");
    expect(SKIPPED_LINE_COPY.bundle).toBe("bundle — fulfill via Order Details");
  });

  it("the summary nouns are gone with their last consumer (REV 2.1 Leftovers)", () => {
    // Read as text, not through a namespace import: that would mark every
    // export of the module used and blind knip to the next unused one.
    const text = fs.readFileSync(path.join(__dirname, "../../../../lib/workbench/skipped-lines.ts"), "utf8");
    expect(text).not.toMatch(/SKIPPED_LINE_NOUN/);
  });
});
