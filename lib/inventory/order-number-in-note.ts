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
    if (CANDIDATE.test(match[0])) candidates.push(match[0]);
  }
  if (candidates.length !== 1) return null;
  const [candidate] = candidates;
  return ORDER_REFERENCE_SHAPE.test(candidate) ? candidate : null;
}
