/**
 * lib/inventory/order-number-in-note.ts — the ONE plausible order number a
 * removal's Note holds, if it holds exactly one (undo-fulfilment plan, U-8; the
 * Note nudge, K-4).
 *
 * Why it exists: order #1041 was taken out of stock twice. Its first removal
 * went through Adjust → Remove under the `order` chip with "1041" typed in the
 * Note instead of the order field, so it was saved unlinked and To pack still
 * offered the order. The dialog now asks "Is {n} the order number?" while the
 * order field is empty; this decides {n}.
 *
 * The bar, deliberately narrow, so the nudge never guesses:
 *
 *   - a TOKEN is a maximal run of ASCII digits, with optional single `.` or `,`
 *     separators each followed by more digits (`100.00`, `1,041`);
 *   - a token touching an ASCII letter, a digit or `_` on either side is no
 *     token at all (`order1041`, `30mg`, `x2`); anything else is a boundary —
 *     `#`, a space, punctuation, the start or end, a non-ASCII letter;
 *   - a CANDIDATE is a token with NO separator and 3 to 20 digits. Tokens of
 *     1-2 or 21+ digits are not candidates and do not count toward "two";
 *   - a LIST is a separator token whose parts are ALL 3+ digits (`1041,1042`,
 *     `1041.1042`): it names two or more numbers on its own, so the answer is
 *     `null` (FR1-7). A separator token with any shorter part (`1,041`,
 *     `1.041`, `100.00`) is one number written with a separator: not a
 *     candidate, and it does not count;
 *   - a token JOINED to another digit run by `-` or `/` (a digit right
 *     across it) is part of a COMPOUND, a date above all (`2026-12-07`,
 *     `12/07/2026`; FR4-5, UF-QA-3): not a candidate, and it does not count.
 *     A bare 4-digit year stays a candidate: real order numbers reach #2026;
 *   - exactly ONE candidate is the answer; none, or two or more, is `null`.
 *
 * The answer also passes `ORDER_REFERENCE_SHAPE`, the field's own bar, so the
 * nudge can only ever offer text the order field takes as well-shaped. A LEAF:
 * that shape is its only import, so the client dialog can take it.
 */
import { ORDER_REFERENCE_SHAPE } from "@/lib/orders/order-reference-shape";

/** A maximal digit run, with each `.` or `,` separator followed by more digits. */
const TOKEN = /[0-9]+(?:[.,][0-9]+)*/g;

/** What a token may NOT touch on either side: an ASCII letter, a digit or `_`. */
const ATTACHED = /[A-Za-z0-9_]/;

/** A token with no separator and 3 to 20 digits. */
const CANDIDATE = /^[0-9]{3,20}$/;

/** A separator token whose parts are all 3+ digits: a list of numbers, so two or more. */
const LIST = /^[0-9]{3,}(?:[.,][0-9]{3,})+$/;

/** What joins digit runs into one compound (FR4-5): `2026-12-07`, `12/07/2026`. */
const JOINER = /[-/]/;
const DIGIT = /[0-9]/;

/** The one plausible order number in `note`, or `null` when there is none or more than one. */
export function orderNumberInNote(note: string): string | null {
  const candidates: string[] = [];
  // `Array.from`: the project's TS target cannot iterate the iterator itself.
  for (const match of Array.from(note.matchAll(TOKEN))) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const before = start > 0 ? note[start - 1] : "";
    const after = end < note.length ? note[end] : "";
    if (ATTACHED.test(before) || ATTACHED.test(after)) continue;
    // Two or more numbers in one token: no guess, whatever else the Note holds.
    if (LIST.test(match[0])) return null;
    // FR4-5 (UF-QA-3): a part of a compound (a date) is no order number.
    const joinedBefore = start > 1 && JOINER.test(before) && DIGIT.test(note[start - 2]);
    const joinedAfter = end + 1 < note.length && JOINER.test(after) && DIGIT.test(note[end + 1]);
    if (joinedBefore || joinedAfter) continue;
    if (CANDIDATE.test(match[0])) candidates.push(match[0]);
  }
  if (candidates.length !== 1) return null;
  const [candidate] = candidates;
  return ORDER_REFERENCE_SHAPE.test(candidate) ? candidate : null;
}
