// @jest-environment node
//
// Facelift F3 S1R-a (plan A3, F3, F6, F8; spec §15.2, approved with its
// strings) — THE TO PACK STRINGS, pure.
//
//   - every fixed word, verbatim;
//   - `owedOf`, the client's only reader of `deduction.owedUnits`: a count,
//     null, or undefined (absent: an S1 server), never a figure of its own;
//   - `partlyLine`, by the plan's precedence (F8), with the A3 table's rows;
//   - `cartRowNote`, the opened order's row note (F3: "lower this to M" only
//     while the cart holds more than M, and M = 0 reads "remove it");
//   - the plurals (F8).

import * as fs from "fs";
import * as path from "path";

import {
  ANSWER_WORDS,
  ANSWER_WORD_FOR_GATE,
  BACK_TO_TO_PACK,
  BEFORE_LINKING,
  COULDNT_CHECK,
  EMPTY_TO_PACK,
  FIND_ANY_ORDER,
  FOLD_LABELS,
  OPEN_WORD,
  QUEUE_DEFINITIONS,
  SOME_ALREADY_TAKEN_OUT,
  SOME_TAKEN_OUT,
  STRIP_LABEL,
  cartRowNote,
  describePartly,
  itemsNotSetUp,
  owedOf,
  partlyLine,
  unitsText,
} from "@/lib/workbench/to-pack-copy";

describe("the fixed words, verbatim (§15.1 to §15.3; plan A4, F8)", () => {
  it("the list's words", () => {
    expect(EMPTY_TO_PACK).toBe("Nothing to pack from the last 7 days");
    expect(FOLD_LABELS).toEqual({ unknown: "Couldn't check", partly: "Partly done", older: "Older than a week" });
    expect(FIND_ANY_ORDER).toBe("Find any order");
    expect(BACK_TO_TO_PACK).toBe("Back to To pack");
    expect(OPEN_WORD).toBe("Open");
    expect(STRIP_LABEL).toBe("Why is this here?");
    expect(COULDNT_CHECK).toBe("Couldn't check");
    expect(SOME_TAKEN_OUT).toBe("Some taken out");
  });

  it("the banner pill reads 'Some already taken out' (plan F8, G2-9: the truthful 'some')", () => {
    expect(SOME_ALREADY_TAKEN_OUT).toBe("Some already taken out");
  });

  it("Find any order's answer words, one per deduction word and per status gate", () => {
    expect(ANSWER_WORDS).toEqual({
      deducted: "Done",
      partly: "Partly done",
      "not-deducted": "Nothing taken out",
      unknown: "Couldn't check",
    });
    expect(BEFORE_LINKING).toBe(" (before order linking)");
    expect(ANSWER_WORD_FOR_GATE).toEqual({ cancelled: "Cancelled", unpaid: "Not paid", "unknown-status": "Check in Woo" });
  });

  it("the four definitions are §15.2's (M1's, unchanged)", () => {
    expect(QUEUE_DEFINITIONS.unknown).toBe(
      "The app couldn't work out what was taken out for these orders. Check each one before packing, and tell an admin."
    );
  });

  it("never the words §15.2 retired", () => {
    const text = [
      EMPTY_TO_PACK,
      ...Object.values(FOLD_LABELS),
      FIND_ANY_ORDER,
      OPEN_WORD,
      STRIP_LABEL,
      ...Object.values(ANSWER_WORDS),
      ...Object.values(ANSWER_WORD_FOR_GATE),
      ...Object.values(QUEUE_DEFINITIONS),
    ].join(" | ");
    expect(text).not.toMatch(/deduct|bundle parts counted|fulfill via Order Details|\bline\b/i);
  });
});

describe("the plurals (plan F8)", () => {
  it.each<[number, string, string]>([
    [1, "1 unit", "1 item not set up"],
    [2, "2 units", "2 items not set up"],
    [0, "0 units", "0 items not set up"],
  ])("%d", (n, units, items) => {
    expect(unitsText(n)).toBe(units);
    expect(itemsNotSetUp(n)).toBe(items);
  });
});

describe("owedOf — the client's only reader of owedUnits (FV-1)", () => {
  it.each<[string, unknown, number | null | undefined]>([
    ["a count", { owedUnits: 3 }, 3],
    ["zero", { owedUnits: 0 }, 0],
    ["null (an unknown deduction)", { owedUnits: null }, null],
    ["absent (an S1 server)", { state: "partly" }, undefined],
    ["a string", { owedUnits: "3" }, undefined],
    ["a negative figure", { owedUnits: -1 }, undefined],
    ["a fraction", { owedUnits: 1.5 }, undefined],
    ["not a deduction", null, undefined],
    ["an array", [3], undefined],
  ])("%s", (_label, deduction, expected) => {
    expect(owedOf(deduction)).toBe(expected);
  });
});

describe("partlyLine — the A3 table, by F8's precedence", () => {
  const partly = (over: Record<string, unknown>) =>
    ({ reasons: ["owed"], untrackedLines: 0, owedUnits: 2, ...over }) as Parameters<typeof partlyLine>[0];

  it.each<[string, Record<string, unknown>, string, boolean]>([
    ["owed only", { reasons: ["owed"], owedUnits: 2 }, "Some taken out · 2 still to pack", false],
    [
      "owed and one item not set up",
      { reasons: ["owed", "untracked-lines"], owedUnits: 2, untrackedLines: 1 },
      "Some taken out · 2 still to pack · 1 item not set up",
      true,
    ],
    [
      "owed and two items not set up",
      { reasons: ["owed", "untracked-lines"], owedUnits: 5, untrackedLines: 2 },
      "Some taken out · 5 still to pack · 2 items not set up",
      true,
    ],
    [
      "one item not set up only",
      { reasons: ["untracked-lines"], owedUnits: 0, untrackedLines: 1 },
      "Everything the app can count is out. 1 item isn't set up, so the app can't tell if this order is finished.",
      true,
    ],
    [
      "two items not set up only",
      { reasons: ["untracked-lines"], owedUnits: 0, untrackedLines: 2 },
      "Everything the app can count is out. 2 items aren't set up, so the app can't tell if this order is finished.",
      true,
    ],
  ])("%s", (_label, over, line, namesUntracked) => {
    const deduction = partly(over);
    expect(partlyLine(deduction)).toBe(line);
    expect(describePartly(deduction)).toEqual({ line, namesUntracked });
  });

  it("owedUnits ABSENT (an S1 server): 'Some taken out', whatever the reasons (precedence 1)", () => {
    for (const reasons of [["owed"], ["owed", "untracked-lines"], ["untracked-lines"]]) {
      const deduction = { reasons, untrackedLines: 2 };
      expect(partlyLine(deduction)).toBe("Some taken out");
      expect(describePartly(deduction).namesUntracked).toBe(false);
    }
  });

  it("owedUnits null: no figure is printed (a null never shows 'still to pack')", () => {
    expect(partlyLine(partly({ owedUnits: null }))).toBe("Some taken out");
  });

  it("owedUnits not a count: no figure is printed", () => {
    expect(partlyLine(partly({ owedUnits: "2" }))).toBe("Some taken out");
    expect(partlyLine(partly({ owedUnits: -2 }))).toBe("Some taken out");
  });

  it("the figure is the owner's, read as is (never ordered − taken)", () => {
    expect(partlyLine(partly({ owedUnits: 7, orderedUnits: 3, takenUnits: 1 }))).toBe("Some taken out · 7 still to pack");
  });

  it("never 'bundle parts counted', never 'deducted', never 'line'", () => {
    for (const over of [
      { reasons: ["owed"] },
      { reasons: ["owed", "untracked-lines"], untrackedLines: 1 },
      { reasons: ["untracked-lines"], untrackedLines: 1, owedUnits: 0 },
    ]) {
      expect(partlyLine(partly(over))).not.toMatch(/bundle parts counted|deduct|\bline\b/i);
    }
  });
});

describe("cartRowNote — the opened order's row note (plan F3, §15.2)", () => {
  it.each<[string, number, number | null, number, string]>([
    ["M >= 1, the cart above it: lower it", 1, 2, 3, "1 already covered for this order · lower this to 2"],
    ["M = 0, the cart above it: remove it (never 'lower this to 0')", 2, 0, 2, "2 already covered for this order · remove it from this cart"],
    ["the cart already at M: the plain note", 1, 2, 2, "1 already covered for this order"],
    ["the cart below M: the plain note", 1, 4, 3, "1 already covered for this order"],
    ["M not defined (null): the plain note, whatever the cart", 3, null, 9, "3 already covered for this order"],
  ])("%s", (_label, covered, target, cart, note) => {
    expect(cartRowNote(covered, target, cart)).toBe(note);
  });

  it("'lower this to 0' is unreachable: M = 0 always reads 'remove it'", () => {
    for (let cart = 1; cart <= 5; cart += 1) expect(cartRowNote(2, 0, cart)).not.toContain("lower this to 0");
  });
});

describe("the module is pure (plan A3)", () => {
  it("imports nothing", () => {
    const text = fs.readFileSync(path.join(__dirname, "../../../../lib/workbench/to-pack-copy.ts"), "utf8");
    expect(text).not.toMatch(/^\s*import\s/m);
    expect(text).not.toMatch(/require\(/);
  });
});
