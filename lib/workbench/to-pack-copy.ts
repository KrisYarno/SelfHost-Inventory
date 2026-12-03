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
 * EVERY STRING HERE HAS ONE FIELD THAT SHOWS IT (spec §15.7; plan A3). The
 * table in `__tests__/unit/components/workbench-to-pack-gating.test.tsx` names
 * that field for each string, and pins that a null or absent field never shows
 * it: "N still to pack" is `deduction.owedUnits`, "N units" is
 * `deduction.orderedUnits` (shown only while `untrackedLines` is 0, plan FV-2),
 * "N items not set up" is `deduction.untrackedLines` on a list row and, on the
 * opened order's banner, the build's open skipped lines of class `unmapped` or
 * `link-without-product` (F3 S1R-a FR1, CR-6; FR2, FD1-4), the row note's
 * figure is `elsewhereByProduct[p]` and its instruction the line's
 * `neededQuantity`.
 *
 * F3 S1R-a1 (spec §15.9): the definitions a list reply carries come from
 * `queueDefinitions(now, startsAt)`, which adds `QUEUE_STARTS_NOTE` to a fold
 * while the queue's floor cuts that fold's window. `QUEUE_DEFINITIONS` stays
 * the plain four, and the client's fallback.
 *
 * F3 S1R-a2 (spec §15.10): the company choice's words and its scope line
 * (`showingLine`), at the end of this module.
 *
 * F3 S1R-b (spec §15.6 as amended by §15.6.1; plan REV 2.1 R2-5 as corrected
 * by FV-1): the Order details panel's words, after the company choice's. Three
 * sentences MOVED here from their old homes, unchanged, so the panel and those
 * homes read one spelling: `ORDER_NOT_AVAILABLE_SENTENCE` (from the workbench
 * page), `WAITING_SENTENCE` (from the To pack list) and `UNKNOWN_DEDUCTION_ACK`
 * (from the cart's `orderGates`). The other refusal and acknowledgement
 * sentences stay beside their rules (`order-status.ts`, `order-list.tsx`):
 * the panel shows `orderGates`' refusal as it is.
 *
 * Pure: no React, no Next, no Prisma. Its one import is `order-status.ts`
 * (the floor's day and the queue's day arithmetic), itself import-free, so
 * the client can still import it.
 */

import { DAY_MS, QUEUE_STARTS_LABEL, RECENT_DAYS, WINDOW_DAYS } from '@/lib/workbench/order-status';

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

// ---------------------------------------------------------------------------
// The list's fixed words (§15.1, §15.3; plan A4, F8)
// ---------------------------------------------------------------------------

/** §15.2 "Empty". */
export const EMPTY_TO_PACK = 'Nothing to pack from the last 7 days';

/** The three folds, in screen order (§15.1). Each label carries its count: "Partly done (3)". */
export const FOLD_LABELS = Object.freeze({
  unknown: "Couldn't check",
  partly: 'Partly done',
  older: 'Older than a week',
});

/** §15.1: "Show all orders" becomes "Find any order"; its way back is unchanged. */
export const FIND_ANY_ORDER = 'Find any order';
export const BACK_TO_TO_PACK = 'Back to To pack';

// ---------------------------------------------------------------------------
// The queue starts at deploy (F3 S1R-a1; spec §15.9, REV 2.4, Kris 2026-12-01)
// ---------------------------------------------------------------------------

/**
 * §15.9 "Truthful copy", verbatim: "Orders from before 2 December 2026 aren't
 * listed here. Use Find any order to see one." Built from the floor's label
 * and the control's own name, so neither can drift from the note.
 */
export const QUEUE_STARTS_NOTE = `Orders from before ${QUEUE_STARTS_LABEL} aren't listed here. Use ${FIND_ANY_ORDER} to see one.`;

/**
 * The four fold definitions a list reply carries, for `now` and the queue's
 * floor (`startsAt`, absent for no floor). While the floor is later than a
 * fold's window start, that fold's definition ends with a space and
 * `QUEUE_STARTS_NOTE`: To pack's window starts `RECENT_DAYS` ago, and Partly
 * done, Older and Couldn't check read the `WINDOW_DAYS` population. The day
 * arithmetic is the queue's (`now - N * DAY_MS`), so the note shows exactly
 * while the floor cuts orders the window would list. With no floor, or a
 * floor at or before both window starts, the strings are `QUEUE_DEFINITIONS`
 * exactly. A fresh object every call: `QUEUE_DEFINITIONS` is never handed out.
 */
export function queueDefinitions(now: Date, startsAt?: Date): Record<keyof typeof QUEUE_DEFINITIONS, string> {
  const floor = startsAt === undefined ? null : startsAt.getTime();
  const cuts = (days: number) => floor !== null && floor > now.getTime() - days * DAY_MS;
  const recentNote = cuts(RECENT_DAYS) ? ` ${QUEUE_STARTS_NOTE}` : '';
  const windowNote = cuts(WINDOW_DAYS) ? ` ${QUEUE_STARTS_NOTE}` : '';
  return {
    toPack: QUEUE_DEFINITIONS.toPack + recentNote,
    partly: QUEUE_DEFINITIONS.partly + windowNote,
    older: QUEUE_DEFINITIONS.older + windowNote,
    unknown: QUEUE_DEFINITIONS.unknown + windowNote,
  };
}

/** §15.3 line 1: the row's action word (it said "Select"). */
export const OPEN_WORD = 'Open';

/**
 * §15.2 "Strip": the sibling control on Partly done and Couldn't check rows
 * (its visible label; its accessible name is `stripAriaLabel`, FR1 OC-2).
 */
export const STRIP_LABEL = 'Why is this here?';

/** The list pill for an unknown row, and the banner pill for an unknown deduction. */
export const COULDNT_CHECK = "Couldn't check";

/** §15.2 "Partly row, owedUnits absent": an S1 server, or rollback skew. Always true of partly. */
export const SOME_TAKEN_OUT = 'Some taken out';

/**
 * The banner pill for `elsewhereUnits > 0` (§15.2 "Already taken out", refined
 * by plan F8 / G2-9 to the truthful "some"; Kris is told). NEVER on a list row.
 */
export const SOME_ALREADY_TAKEN_OUT = 'Some already taken out';

/**
 * Find any order's answer words (§15.1; plan A4). One per row: from the
 * server's `deductionWord`, or, for a row that is not eligible, from
 * `orderGate` (`ANSWER_WORD_FOR_GATE`).
 */
export const ANSWER_WORDS = Object.freeze({
  deducted: 'Done',
  partly: 'Partly done',
  'not-deducted': 'Nothing taken out',
  unknown: "Couldn't check",
});

/** Appended to "Nothing taken out" when the order predates order linking (`beforeLinking`). */
export const BEFORE_LINKING = ' (before order linking)';

/** A not-eligible row's answer word, by its `orderGate` (an `ok` gate has none: the status word speaks). */
export const ANSWER_WORD_FOR_GATE = Object.freeze({
  cancelled: 'Cancelled',
  unpaid: 'Not paid',
  'unknown-status': 'Check in Woo',
});

// ---------------------------------------------------------------------------
// Counted phrases (plan F8 plurals)
// ---------------------------------------------------------------------------

/** "1 unit", "2 units": line 2's figure, `deduction.orderedUnits`. */
export function unitsText(n: number): string {
  return `${n} ${n === 1 ? 'unit' : 'units'}`;
}

/** "1 item not set up", "2 items not set up": the pill, and the partly line's tail. */
export function itemsNotSetUp(n: number): string {
  return `${n} ${n === 1 ? 'item' : 'items'} not set up`;
}

// ---------------------------------------------------------------------------
// The owed figure (plan F6, REV 2.1 FV-1)
// ---------------------------------------------------------------------------

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/**
 * THE CLIENT'S ONLY READER of `deduction.owedUnits` (FV-1). The wire type says
 * it is always there, because this server always sends it; an S1 server
 * (rollback skew) does not, so it is narrowed here at runtime:
 *   - a count (a non-negative safe integer): the figure;
 *   - null: the owner could not say (an unknown deduction);
 *   - undefined: ABSENT (an S1 server), or not a count at all.
 * The figure is read, never computed: `orderDeductionState` is its one owner,
 * and the source scan (`queue-source-scans.test.ts`, FV-5) flags arithmetic.
 */
export function owedOf(deduction: unknown): number | null | undefined {
  if (!isRecord(deduction)) return undefined;
  const owed = deduction.owedUnits;
  if (owed === null) return null;
  if (typeof owed === 'number' && Number.isSafeInteger(owed) && owed >= 0) return owed;
  return undefined;
}

// ---------------------------------------------------------------------------
// The Partly done row's line (plan A3, F8 precedence)
// ---------------------------------------------------------------------------

/** What the partly line reads: the deduction's reasons, its untracked count and (via `owedOf`) its owed figure. */
type PartlyLineInput = { reasons: readonly string[]; untrackedLines: number };

/**
 * The partly line, and whether it already names the items not set up (then
 * the row's "N items not set up" pill is suppressed: one fact, said once).
 *
 * Precedence (plan F8):
 *   1. `owedOf` undefined or null (an S1 server): "Some taken out", whatever the reasons;
 *   2. `owed` with untracked lines: "Some taken out · N still to pack · K item(s) not set up";
 *   3. `owed`: "Some taken out · N still to pack";
 *   4. untracked only: "Everything the app can count is out. K item(s) isn't/aren't set up, ...".
 * A partly deduction always has a reason (the owner's rule); one with neither
 * reads "Some taken out", which is always true of partly.
 */
export function describePartly(deduction: PartlyLineInput): { line: string; namesUntracked: boolean } {
  const owed = owedOf(deduction);
  if (owed === undefined || owed === null) return { line: SOME_TAKEN_OUT, namesUntracked: false };
  const owing = deduction.reasons.includes('owed');
  const untracked = deduction.untrackedLines;
  if (owing && untracked > 0) {
    return { line: `${SOME_TAKEN_OUT} · ${owed} still to pack · ${itemsNotSetUp(untracked)}`, namesUntracked: true };
  }
  if (owing) return { line: `${SOME_TAKEN_OUT} · ${owed} still to pack`, namesUntracked: false };
  if (deduction.reasons.includes('untracked-lines') && untracked > 0) {
    const items = untracked === 1 ? "1 item isn't set up" : `${untracked} items aren't set up`;
    return {
      line: `Everything the app can count is out. ${items}, so the app can't tell if this order is finished.`,
      namesUntracked: true,
    };
  }
  return { line: SOME_TAKEN_OUT, namesUntracked: false };
}

/** The partly row's line (plan A3): `describePartly`'s text. */
export function partlyLine(deduction: PartlyLineInput): string {
  return describePartly(deduction).line;
}

// ---------------------------------------------------------------------------
// The strip's answer (F3 S1R-a FR1, OC-2)
// ---------------------------------------------------------------------------

/**
 * What "Why is this here?" expands to, per reason (OC-2: it used to repeat the
 * fold's definition and the row's line, both already on screen). Each says
 * what happened and what to do. New strings: Kris reviews them on dev.
 *
 * F3 S1R-a FR2: `owed` no longer vouches for the cart (QA-3, FD1-3: a store
 * fulfil from Order Details can leave lines the cart re-offers), `unknown`
 * names no read (FD1-2: a list-level unknown is a match error), and the
 * untracked sentence has a plural (`untrackedMany`, for 2 or more items).
 */
export const STRIP_TEXT = Object.freeze({
  owed: 'Stock was taken out for part of this order, so some items may already be off the shelf. Open it and check each item before packing the rest.',
  untracked:
    "An item in this order isn't set up in this app, so the app can't tell if it was packed. Check the order in Woo, and ask an admin to set the item up.",
  untrackedMany:
    "Some items in this order aren't set up in this app, so the app can't tell if they were packed. Check the order in Woo, and ask an admin to set them up.",
  /** A partly row with no owed figure (an S1 server, rollback skew), or with neither reason. */
  noFigure: "Stock was taken out for part of this order. Open it to see what's left.",
  unknown:
    "The app couldn't work out what was taken out for this order. Open it and check each item before packing, and tell an admin.",
});

/** The untracked sentence for `n` items not set up (FR2): singular for 1, plural for 2 or more. */
function untrackedText(n: number): string {
  return n === 1 ? STRIP_TEXT.untracked : STRIP_TEXT.untrackedMany;
}

/** What the strip reads: the row's bucket and its deduction (`owedOf` reads the owed figure). */
type StripInput = { bucket: string; deduction: PartlyLineInput };

/**
 * The strip's text for a row, or null for a row that has no strip (only
 * Partly done and Couldn't check rows carry one). A partly row follows
 * `describePartly`'s precedence, so the strip and the row's line never
 * disagree about the reason:
 *   1. no owed figure (`owedOf` undefined, an S1 server; or null): `noFigure`;
 *   2. owed with untracked lines: `owed`, a space, then the untracked sentence;
 *   3. owed: `owed`;
 *   4. untracked only: the untracked sentence;
 *   5. neither (not a shape the owner makes): `noFigure`, always true of partly.
 * The untracked sentence is `untracked` for 1 item, `untrackedMany` for 2 or
 * more (FR2), by `untrackedLines`.
 */
export function stripText(row: StripInput): string | null {
  if (row.bucket === 'unknown') return STRIP_TEXT.unknown;
  if (row.bucket !== 'partly') return null;
  const { deduction } = row;
  const owed = owedOf(deduction);
  if (owed === undefined || owed === null) return STRIP_TEXT.noFigure;
  const owing = deduction.reasons.includes('owed');
  const untracked = deduction.untrackedLines;
  if (owing && untracked > 0) return `${STRIP_TEXT.owed} ${untrackedText(untracked)}`;
  if (owing) return STRIP_TEXT.owed;
  if (deduction.reasons.includes('untracked-lines') && untracked > 0) return untrackedText(untracked);
  return STRIP_TEXT.noFigure;
}

/** The strip button's accessible name (OC-2): one per row, so N strips are not N identical buttons. */
export function stripAriaLabel(orderNumber: string): string {
  // Orchestrator (FR1, WCAG 2.5.3 label-in-name): the accessible name STARTS
  // with the visible label, then names the order.
  return `Why is this here? Order #${orderNumber}`;
}

// ---------------------------------------------------------------------------
// The opened order's cart row note (plan A5, F2, F3)
// ---------------------------------------------------------------------------

/**
 * One store-order cart row's note, from the stamped `elsewhereByProduct[p]`
 * (`covered`, the units already covered for this order) and the line's target
 * `M = max(0, neededQuantity − covered)` (`target`, null when M is not defined
 * for this row: the build put more than one store-order line of the product
 * in the cart, the order has a bundle line, or the line has no
 * `neededQuantity`; the row passes null too beside a hand-added line of the
 * product, FR2).
 *
 * The instruction shows only while the cart holds more than M (F3 (c)):
 *   - M ≥ 1: "N already covered for this order · lower this to M";
 *   - M = 0: "N already covered for this order · remove it from this cart"
 *     (plan F3's completion of §15.2's "lower or remove"; Kris is told);
 *   - otherwise: "N already covered for this order".
 * Display only: the cart's quantities never change here (S3).
 */
export function cartRowNote(covered: number, target: number | null, cartQuantity: number): string {
  const plain = `${covered} already covered for this order`;
  if (target === null || cartQuantity <= target) return plain;
  return target === 0 ? `${plain} · remove it from this cart` : `${plain} · lower this to ${target}`;
}

// ---------------------------------------------------------------------------
// The company choice (F3 S1R-a2; spec §15.10, REV 2.5, approved by Kris
// 2026-12-02 with its copy; plan A2-6, A2-7, REV 2.1 FV-4, FV-9)
// ---------------------------------------------------------------------------

/** A2-6: the To pack header's button that opens the company checkboxes. */
export const COMPANIES_BUTTON = 'Companies';

/** FV-9: the disabled last checked box's `aria-description`. */
export const LAST_COMPANY_STAYS = 'At least one company stays chosen.';

/**
 * A2-7 (OC-10, G1-5): a read that SENT a company choice came back covering
 * every company (no company in it is still the user's, or an older server).
 */
const COMPANY_CHOICE_NOT_APPLIED = "Couldn't apply your company choice. Showing all of them.";

/** A2-7, FV-9 (OC-11): the company list failed to load while a choice is saved. */
export const COMPANIES_NOT_LOADED = "Couldn't load your companies.";

/**
 * The To pack scope line (A2-7), from the To pack read's echo (FV-12), so the
 * line is always the server's word:
 *   - an echo naming SOME of the memberships: "Showing {name} only." for one,
 *     "Showing {k} of {of} companies: {names}." for several, names in the
 *     list's order, when the loaded list names every echoed id; otherwise
 *     "Showing {k} of your {of} companies.";
 *   - an echo naming EVERY membership (`ids.length === of`): nothing (FV-4);
 *   - no echo (null, or absent from an older server): `COMPANY_CHOICE_NOT_APPLIED`
 *     when the read sent a choice (`sent`), or (FR1, CR-1) when a saved
 *     choice names none of the user's companies any more, so none was sent
 *     (`lost`; spec §15.10's "a company the user no longer belongs to"), else
 *     nothing. `lost` never changes a line drawn from an echo.
 * {k} counts distinct ids. Pure: the caller decides where it may show (never
 * over Find any order or the search fall-through) and when `lost` may speak.
 */
export function showingLine(
  echo: { ids: readonly string[]; of: number } | null | undefined,
  sent: boolean,
  list: readonly { id: string; name: string }[],
  lost = false,
): string | null {
  if (echo === null || echo === undefined) return sent || lost ? COMPANY_CHOICE_NOT_APPLIED : null;
  const { ids, of } = echo;
  if (ids.length === of) return null;
  const echoed = new Set(ids);
  const named = new Set(list.map((company) => company.id));
  if (ids.every((id) => named.has(id))) {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const company of list) {
      if (echoed.has(company.id) && !seen.has(company.id)) {
        seen.add(company.id);
        names.push(company.name);
      }
    }
    return names.length === 1 ? `Showing ${names[0]} only.` : `Showing ${names.length} of ${of} companies: ${names.join(', ')}.`;
  }
  return `Showing ${echoed.size} of your ${of} companies.`;
}

// ---------------------------------------------------------------------------
// Order details (F3 S1R-b; spec §15.6 as amended by §15.6.1, REV 2.6; plan
// REV 2.1 R2-1, R2-4, R2-5 as FV-1 corrects it, R2-10, R2-11, FV-15; table N
// approved by Kris 2026-12-02 with FV-15's two edits). VERBATIM, every one.
// ---------------------------------------------------------------------------

/**
 * VERBATIM (F3 S1 plan M2-2): a detail read answered 404, the order has left
 * the caller's scope; the house not-found sentence. MOVED from the workbench
 * page (a page file cannot export it); the explain read's 404 `NOT_FOUND`
 * says it too (§15.6).
 */
export const ORDER_NOT_AVAILABLE_SENTENCE = "This order isn't available to you";

/**
 * VERBATIM (F3 S1 FR1, CR1-6): a read with nothing to show is paused
 * (offline). MOVED from the To pack list; the explain read's offline state
 * says it too (R2-4).
 */
export const WAITING_SENTENCE = 'Waiting for a connection…';

/**
 * VERBATIM (spec §15.2 "Unknown acknowledgement"): the deduction read failed,
 * or the matcher refused the order. The cart's band and the Complete dialog's
 * acknowledgement (`orderGates`), and the panel's unknown summary. MOVED from
 * `order-list.tsx`.
 */
export const UNKNOWN_DEDUCTION_ACK = "Couldn't check what was already taken out for this order.";

/**
 * §15.2 "Unknown, read failed (opened order)": the panel's summary when the
 * order's re-check failed, with its Retry (the panel's Check again). FV-12:
 * the cart band and the Complete acknowledgement keep `UNKNOWN_DEDUCTION_ACK`
 * until S3.
 */
export const READ_FAILED_SENTENCE = "Couldn't check this order right now.";
export const RETRY_WORD = 'Retry';

/** Table N: the open-order banner's button, and the panel's two section headings. */
export const DETAILS_WORD = 'Details';
export const DETAILS_HEADINGS = Object.freeze({ items: 'Items', takenOut: 'What was taken out' });

/** Table N: the panel's title, "Order #[number]". */
export function detailsTitle(orderNumber: string): string {
  return `Order #${orderNumber}`;
}

/** Table N: the Items summary for a `none` deduction, "[N] still to pack" (K-1: one figure for the order). */
export function stillToPack(n: number): string {
  return `${n} still to pack`;
}

/** Table N: the Items summary for a `none` deduction with nothing countable (owed 0, an item not set up). */
export const NOTHING_COUNTABLE = "None of this order's items are set up, so the app can't count what's still to pack.";

/**
 * Table N with FV-15 (Kris 2026-12-02, "Use the edits"): an item row's reason
 * after "[name] ×[quantity] ", for the three skipped classes §15.2 did not
 * word. `unmapped` and `link-without-product` read `SKIPPED_LINE_COPY` (§15.2),
 * whose other three strings stay the cart's until S3 (R2-5). `bundle` reads
 * Kris's neutral wording (2026-12-02, code review OC-1): no call to action,
 * since a bundle's parts can be packed on their own lines. Literal keys, no
 * type import (FV-1: this module's purity pin).
 */
export const DETAILS_LINE_REASON = Object.freeze({
  unavailable: "is set up, but the app couldn't find its product, so it won't come out of stock.",
  'out-of-stock': "has none in stock here, so its stock won't go down.",
  bundle: "is a bundle, so it won't come out of stock itself.",
});

/**
 * §15.6's path phrases, a movement's "how", as amended by §15.6.1: `fulfil`
 * reads "completing the order" (K-2) and `admin-linked` "taken out, then an
 * admin linked it to this order" (R2-10), so who and when read as the taking
 * out. Literal keys: the panel reads them through `explainPathOf`.
 */
export const PATH_PHRASES = Object.freeze({
  fulfil: 'completing the order',
  'admin-linked': 'taken out, then an admin linked it to this order',
  cart: 'a cart that named this order',
  adjust: 'a stock adjustment that named this order',
  'put-back': 'put back',
  unknown: "taken out (how wasn't recorded)",
});

/** §15.6: appended to a DERIVED path's phrase, never to `unknown`'s (R2-8). */
export const WORKED_OUT_FROM_LOG = ' (worked out from the log)';

/** Table N: a movement's "who" when no username was recorded. */
export const NAME_NOT_RECORDED = 'name not recorded';

/**
 * Table N: a movement's product line, "[name]: [N] taken out", "[name]: [N]
 * put back", or "[name]: [N] taken out, [M] put back" (both, when both are
 * above zero). A product with neither reads its taking out ("0 taken out"),
 * the reply's own figure.
 */
export function productLine(name: string, out: number, back: number): string {
  if (back > 0 && out > 0) return `${name}: ${out} taken out, ${back} put back`;
  if (back > 0) return `${name}: ${back} put back`;
  return `${name}: ${out} taken out`;
}

/** §15.6: a reply with no movements. */
export const NOTHING_LINKED = 'Nothing taken out is linked to this order';

/** Table N (R2-10, FV-13): under a list or the empty sentence, never with `TOO_MANY_MOVEMENTS`. */
export const ONLY_LINKED_LISTED = 'Only stock taken out in this app and linked to this order is listed.';

/** Table N (R2-9): a reply with `truncated: true` (and no movements). */
export const TOO_MANY_MOVEMENTS = 'This order has too many movements to list here.';

/** §15.6 panel states (R2-4): a 404 with no JSON code; a read that failed, with its Try again. */
export const DETAILS_NOT_AVAILABLE = "Details aren't available";
export const DETAILS_LOAD_FAILED = "Couldn't load the details";
export const TRY_AGAIN = 'Try again';

/**
 * §15.6 footer (R2-11): "Checked at HH:MM (this device's clock)", then " · "
 * and Check again. `time` is the explain read's `dataUpdatedAt`, formatted as
 * the house stale line does.
 */
export function checkedAt(time: string): string {
  return `Checked at ${time} (this device's clock)`;
}
export const CHECK_AGAIN = 'Check again';
