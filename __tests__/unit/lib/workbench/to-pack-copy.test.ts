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
//   - the plurals (F8);
//   - FR1 (OC-2): `stripText`, the strip's per-reason "what happened + what to
//     do", never the fold's definition or the row's line; `stripAriaLabel`.
//   - F3 S1R-a1 (A1-4; spec §15.9): `QUEUE_STARTS_NOTE` verbatim, and
//     `queueDefinitions(now, startsAt)`: the note on To pack only while the
//     floor is inside the last 7 days, on the three 90-day folds while it is
//     inside the last 90, and `QUEUE_DEFINITIONS` exactly otherwise.
//   - F3 S1R-b (plan R2-5 as FV-1 corrects it; table N with FV-15; spec
//     §15.2, §15.6, §15.6.1): the Order details panel's words, verbatim; the
//     three sentences MOVED here, verbatim, and each defined here only (its
//     old home imports it).

import * as fs from "fs";
import * as path from "path";

import {
  ANSWER_WORDS,
  ANSWER_WORD_FOR_GATE,
  BACK_TO_TO_PACK,
  BEFORE_LINKING,
  CHECK_AGAIN,
  COULDNT_CHECK,
  DETAILS_HEADINGS,
  DETAILS_LINE_REASON,
  DETAILS_LOAD_FAILED,
  DETAILS_NOT_AVAILABLE,
  DETAILS_WORD,
  EMPTY_TO_PACK,
  FIND_ANY_ORDER,
  FOLD_LABELS,
  NAME_NOT_RECORDED,
  NOTHING_COUNTABLE,
  NOTHING_LINKED,
  ONLY_LINKED_LISTED,
  OPEN_WORD,
  ORDER_NOT_AVAILABLE_SENTENCE,
  PATH_PHRASES,
  QUEUE_DEFINITIONS,
  QUEUE_STARTS_NOTE,
  READ_FAILED_SENTENCE,
  RETRY_WORD,
  SOME_ALREADY_TAKEN_OUT,
  SOME_TAKEN_OUT,
  STRIP_LABEL,
  STRIP_TEXT,
  TOO_MANY_MOVEMENTS,
  TRY_AGAIN,
  UNKNOWN_DEDUCTION_ACK,
  WAITING_SENTENCE,
  WORKED_OUT_FROM_LOG,
  cartRowNote,
  checkedAt,
  describePartly,
  detailsTitle,
  itemsNotSetUp,
  owedOf,
  partlyLine,
  productLine,
  queueDefinitions,
  stripAriaLabel,
  stillToPack,
  stripText,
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
      ...Object.values(STRIP_TEXT),
      // F3 S1R-a1: the floor's note.
      QUEUE_STARTS_NOTE,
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

describe("stripText — what 'Why is this here?' expands to (FR1, OC-2; new strings, Kris reviews on dev)", () => {
  // FR2 (QA-3 + FD1-3), REVERSED: it read "Stock was taken out for part of
  // this order. Open it to pack the rest: the cart shows what's already
  // covered." The cart can re-offer lines a store fulfil already took, so the
  // strip no longer vouches for it.
  const OWED =
    "Stock was taken out for part of this order, so some items may already be off the shelf. Open it and check each item before packing the rest.";
  const UNTRACKED =
    "An item in this order isn't set up in this app, so the app can't tell if it was packed. Check the order in Woo, and ask an admin to set the item up.";
  // FR2 (Q/A Info): the plural, for 2 or more items.
  const UNTRACKED_MANY =
    "Some items in this order aren't set up in this app, so the app can't tell if they were packed. Check the order in Woo, and ask an admin to set them up.";
  const NO_FIGURE = "Stock was taken out for part of this order. Open it to see what's left.";
  // FR2 (FD1-2), REVERSED: it read "The app couldn't read this order's stock
  // records. ..." (a read failure); a list-level unknown is a match error.
  const UNKNOWN =
    "The app couldn't work out what was taken out for this order. Open it and check each item before packing, and tell an admin.";

  const row = (bucket: string, over: Record<string, unknown> = {}) =>
    ({ bucket, deduction: { reasons: ["owed"], untrackedLines: 0, owedUnits: 2, ...over } }) as Parameters<typeof stripText>[0];

  it.each<[string, Parameters<typeof stripText>[0], string]>([
    ["partly, owed only", row("partly"), OWED],
    ["partly, untracked only (1 item)", row("partly", { reasons: ["untracked-lines"], owedUnits: 0, untrackedLines: 1 }), UNTRACKED],
    ["[FR2] partly, untracked only (2 items): the plural", row("partly", { reasons: ["untracked-lines"], owedUnits: 0, untrackedLines: 2 }), UNTRACKED_MANY],
    ["[FR2] partly, untracked only (5 items): the plural", row("partly", { reasons: ["untracked-lines"], owedUnits: 0, untrackedLines: 5 }), UNTRACKED_MANY],
    ["partly, owed and untracked (1 item)", row("partly", { reasons: ["owed", "untracked-lines"], untrackedLines: 1 }), `${OWED} ${UNTRACKED}`],
    // FR2 (Q/A Info), REVERSED: two items read the singular sentence.
    ["[FR2] partly, owed and untracked (2 items): the owed strip, then the plural", row("partly", { reasons: ["owed", "untracked-lines"], untrackedLines: 2 }), `${OWED} ${UNTRACKED_MANY}`],
    ["partly, owedUnits absent (an S1 server)", { bucket: "partly", deduction: { reasons: ["owed", "untracked-lines"], untrackedLines: 1 } }, NO_FIGURE],
    ["partly, owedUnits null (no figure: as describePartly)", row("partly", { owedUnits: null }), NO_FIGURE],
    ["partly with neither reason (not the owner's shape): always true of partly", row("partly", { reasons: [] }), NO_FIGURE],
    ["unknown", row("unknown", { reasons: ["match-error"], owedUnits: null, untrackedLines: 2 }), UNKNOWN],
  ])("%s", (_label, input, text) => {
    expect(stripText(input)).toBe(text);
  });

  it("the strings, verbatim", () => {
    expect(STRIP_TEXT).toEqual({ owed: OWED, untracked: UNTRACKED, untrackedMany: UNTRACKED_MANY, noFigure: NO_FIGURE, unknown: UNKNOWN });
  });

  it("no strip text for a row with no strip (To pack, Older, Done)", () => {
    for (const bucket of ["to-pack", "older", "done"]) expect(stripText(row(bucket))).toBeNull();
  });

  it("never the fold's definition, never the row's line (OC-2: the strip says something new)", () => {
    const cases = [
      row("partly"),
      row("partly", { reasons: ["untracked-lines"], owedUnits: 0, untrackedLines: 1 }),
      row("partly", { reasons: ["owed", "untracked-lines"], untrackedLines: 2 }),
      row("partly", { reasons: ["untracked-lines"], owedUnits: 0, untrackedLines: 2 }),
      { bucket: "partly", deduction: { reasons: ["owed"], untrackedLines: 0 } },
      row("unknown", { reasons: ["match-error"], owedUnits: null }),
    ];
    for (const input of cases) {
      const text = stripText(input)!;
      for (const definition of Object.values(QUEUE_DEFINITIONS)) expect(text).not.toContain(definition);
      if (input.bucket === "partly") expect(text).not.toContain(partlyLine(input.deduction));
    }
  });

  it("the strip's accessible name carries the order number", () => {
    expect(stripAriaLabel("2001")).toBe("Why is this here? Order #2001");
    // WCAG 2.5.3: the accessible name contains the visible label.
    expect(stripAriaLabel("2001").startsWith("Why is this here?")).toBe(true);
  });
});

describe("the module is pure (plan A3)", () => {
  // F3 S1R-a1 (A1-4), CHANGED: this read "imports nothing". The floor's note
  // is built from `QUEUE_STARTS_LABEL` and the folds share the queue's day
  // arithmetic, both owned by `order-status.ts` (A1-1). The pin now allows
  // exactly that one import and holds the purity one level down: the module
  // it imports imports nothing, so the client can still import this one.
  it("imports only the import-free order-status module", () => {
    const text = fs.readFileSync(path.join(__dirname, "../../../../lib/workbench/to-pack-copy.ts"), "utf8");
    const imports = text.split("\n").filter((line) => /^\s*import\s/.test(line));
    expect(imports).toEqual([
      "import { DAY_MS, QUEUE_STARTS_LABEL, RECENT_DAYS, WINDOW_DAYS } from '@/lib/workbench/order-status';",
    ]);
    expect(text).not.toMatch(/require\(/);
    expect(text).not.toMatch(/\bimport\(/);
    const imported = fs.readFileSync(path.join(__dirname, "../../../../lib/workbench/order-status.ts"), "utf8");
    expect(imported).not.toMatch(/^\s*import\s/m);
    expect(imported).not.toMatch(/require\(/);
  });
});

describe("[F3 S1R-a1] the queue starts at deploy: the floor's note (A1-4; spec §15.9)", () => {
  const NOW = new Date("2026-12-05T12:00:00.000Z");
  const DAY = 86_400_000;
  const daysAgo = (days: number, ms = 0) => new Date(NOW.getTime() - days * DAY + ms);
  const noted = (definition: string) => `${definition} ${QUEUE_STARTS_NOTE}`;

  it("the note, verbatim", () => {
    expect(QUEUE_STARTS_NOTE).toBe("Orders from before 2 December 2026 aren't listed here. Use Find any order to see one.");
  });

  it("no floor: QUEUE_DEFINITIONS exactly, as a fresh object", () => {
    const definitions = queueDefinitions(NOW);
    expect(definitions).toEqual(QUEUE_DEFINITIONS);
    expect(definitions).not.toBe(QUEUE_DEFINITIONS);
    expect(Object.isFrozen(definitions)).toBe(false);
    expect(queueDefinitions(NOW, undefined)).toEqual(QUEUE_DEFINITIONS);
  });

  it("a floor 3 days ago: all four folds carry the note", () => {
    expect(queueDefinitions(NOW, daysAgo(3))).toEqual({
      toPack: noted(QUEUE_DEFINITIONS.toPack),
      partly: noted(QUEUE_DEFINITIONS.partly),
      older: noted(QUEUE_DEFINITIONS.older),
      unknown: noted(QUEUE_DEFINITIONS.unknown),
    });
  });

  it("a floor 30 days ago: only the three 90-day folds carry it; To pack's 7 days are whole", () => {
    expect(queueDefinitions(NOW, daysAgo(30))).toEqual({
      toPack: QUEUE_DEFINITIONS.toPack,
      partly: noted(QUEUE_DEFINITIONS.partly),
      older: noted(QUEUE_DEFINITIONS.older),
      unknown: noted(QUEUE_DEFINITIONS.unknown),
    });
  });

  it("a floor 100 days ago: none (the note retires by itself)", () => {
    expect(queueDefinitions(NOW, daysAgo(100))).toEqual(QUEUE_DEFINITIONS);
  });

  it("a floor still ahead (a deploy before the floor's day): all four carry it", () => {
    const definitions = queueDefinitions(NOW, daysAgo(-1));
    for (const key of Object.keys(QUEUE_DEFINITIONS) as Array<keyof typeof QUEUE_DEFINITIONS>) {
      expect(definitions[key]).toBe(noted(QUEUE_DEFINITIONS[key]));
    }
  });

  // The queue's own edges: an order at exactly now - N days is outside the
  // window (`gt`), so a floor exactly there cuts nothing, and 1 ms later it does.
  it.each<[string, Date, boolean, boolean]>([
    ["exactly 7 days ago: To pack whole, the 90-day folds noted", daysAgo(7), false, true],
    ["1 ms inside the 7 days: To pack noted", daysAgo(7, 1), true, true],
    ["exactly 90 days ago: none", daysAgo(90), false, false],
    ["1 ms inside the 90 days: the 90-day folds noted", daysAgo(90, 1), false, true],
  ])("the edges: a floor %s", (_label, startsAt, toPackNoted, windowNoted) => {
    const definitions = queueDefinitions(NOW, startsAt);
    expect(definitions.toPack).toBe(toPackNoted ? noted(QUEUE_DEFINITIONS.toPack) : QUEUE_DEFINITIONS.toPack);
    for (const key of ["partly", "older", "unknown"] as const) {
      expect(definitions[key]).toBe(windowNoted ? noted(QUEUE_DEFINITIONS[key]) : QUEUE_DEFINITIONS[key]);
    }
  });

  it("the four keys, always; QUEUE_DEFINITIONS itself is never changed", () => {
    for (const startsAt of [undefined, daysAgo(3), daysAgo(30), daysAgo(100)]) {
      expect(Object.keys(queueDefinitions(NOW, startsAt)).sort()).toEqual(["older", "partly", "toPack", "unknown"]);
    }
    expect(Object.isFrozen(QUEUE_DEFINITIONS)).toBe(true);
    expect(QUEUE_DEFINITIONS.toPack).toBe("Paid orders from the last 7 days. No stock taken out in this app is linked to them yet.");
  });
});

describe("[F3 S1R-b] the Order details panel's words, verbatim (table N with FV-15; §15.2; §15.6, §15.6.1)", () => {
  it("the three MOVED sentences, unchanged (R2-5 as FV-1 corrects it)", () => {
    expect(ORDER_NOT_AVAILABLE_SENTENCE).toBe("This order isn't available to you");
    expect(WAITING_SENTENCE).toBe("Waiting for a connection…");
    expect(UNKNOWN_DEDUCTION_ACK).toBe("Couldn't check what was already taken out for this order.");
  });

  it("§15.2's read-failed sentence and its Retry", () => {
    expect(READ_FAILED_SENTENCE).toBe("Couldn't check this order right now.");
    expect(RETRY_WORD).toBe("Retry");
  });

  it("table N: the button, the title, the headings, the summary", () => {
    expect(DETAILS_WORD).toBe("Details");
    expect(detailsTitle("9001")).toBe("Order #9001");
    expect(DETAILS_HEADINGS).toEqual({ items: "Items", takenOut: "What was taken out" });
    expect(Object.isFrozen(DETAILS_HEADINGS)).toBe(true);
    expect(stillToPack(3)).toBe("3 still to pack");
    expect(stillToPack(1)).toBe("1 still to pack");
    expect(NOTHING_COUNTABLE).toBe("None of this order's items are set up, so the app can't count what's still to pack.");
  });

  it("table N with FV-15: the three item reasons, keyed by their skipped class", () => {
    expect(DETAILS_LINE_REASON).toEqual({
      unavailable: "is set up, but the app couldn't find its product, so it won't come out of stock.",
      "out-of-stock": "has none in stock here, so its stock won't go down.",
      bundle: "is a bundle. This app can't take a bundle out of stock from here. Tell an admin.",
    });
    expect(Object.isFrozen(DETAILS_LINE_REASON)).toBe(true);
  });

  it("§15.6's path phrases as §15.6.1 amends them (K-2, R2-10), and the derived suffix", () => {
    expect(PATH_PHRASES).toEqual({
      fulfil: "completing the order",
      "admin-linked": "taken out, then an admin linked it to this order",
      cart: "a cart that named this order",
      adjust: "a stock adjustment that named this order",
      "put-back": "put back",
      unknown: "taken out (how wasn't recorded)",
    });
    expect(Object.isFrozen(PATH_PHRASES)).toBe(true);
    expect(WORKED_OUT_FROM_LOG).toBe(" (worked out from the log)");
  });

  it("table N: who, the product line forms, the under-list and too-many sentences", () => {
    expect(NAME_NOT_RECORDED).toBe("name not recorded");
    expect(productLine("Widget", 3, 0)).toBe("Widget: 3 taken out");
    expect(productLine("Widget", 0, 2)).toBe("Widget: 2 put back");
    expect(productLine("Widget", 3, 2)).toBe("Widget: 3 taken out, 2 put back");
    expect(ONLY_LINKED_LISTED).toBe("Only stock taken out in this app and linked to this order is listed.");
    expect(TOO_MANY_MOVEMENTS).toBe("This order has too many movements to list here.");
  });

  it("§15.6: the empty sentence, the states, the footer", () => {
    expect(NOTHING_LINKED).toBe("Nothing taken out is linked to this order");
    expect(DETAILS_NOT_AVAILABLE).toBe("Details aren't available");
    expect(DETAILS_LOAD_FAILED).toBe("Couldn't load the details");
    expect(TRY_AGAIN).toBe("Try again");
    expect(checkedAt("14:05")).toBe("Checked at 14:05 (this device's clock)");
    expect(CHECK_AGAIN).toBe("Check again");
  });

  // R2-5 (FV-1): ONE home. The old homes import the sentence and spell it nowhere.
  it.each<[string, string, string]>([
    ["app/(app)/workbench/page.tsx", "ORDER_NOT_AVAILABLE_SENTENCE", "This order isn't available to you"],
    ["components/workbench/to-pack-list.tsx", "WAITING_SENTENCE", "Waiting for a connection…"],
    ["components/workbench/order-list.tsx", "UNKNOWN_DEDUCTION_ACK", "Couldn't check what was already taken out for this order."],
  ])("%s imports %s from the To pack strings and defines it nowhere", (rel, name, sentence) => {
    const text = fs.readFileSync(path.join(__dirname, "../../../../", rel), "utf8");
    expect(text).not.toMatch(new RegExp(`const ${name}\\s*=`));
    expect(text).not.toContain(JSON.stringify(sentence));
    const imported = text.match(/import\s*\{([^}]*)\}\s*from\s*"@\/lib\/workbench\/to-pack-copy";/);
    expect(imported?.[1].split(",").map((n) => n.trim())).toContain(name);
  });
});
