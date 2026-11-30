/**
 * The five classes a skipped workbench line can belong to, and the ONE copy
 * each of them gets (contract pack REV-3 T6; extracted at W1-4b; the fourth,
 * `out-of-stock`, added by facelift F0-1; the fifth, `link-without-product`,
 * by F3 S1R-a).
 *
 * `unmappedExternalItems` (hooks/use-workbench.ts `selectExternalOrder`) mixes
 * five different truths under one array name:
 *
 *   bundle        the line IS mapped, but a bundle cannot sit in the workbench
 *                 cart (cart entries are 1:1 with one internal product) — the
 *                 operator fulfills it from the Order Details sheet;
 *   unavailable   the line IS mapped, but its internal product was not in the
 *                 loaded products array, so it could not be added to the cart;
 *   out-of-stock  the line IS mapped and its product IS loaded, but there is
 *                 none of it in stock at the selected location (F0-1: this line
 *                 used to be dropped from every surface);
 *   link-without-product
 *                 the line has a (non-bundle) link, but the link names no
 *                 internal product (F3 S1R-a, spec §15.4, BV-2): mapping it
 *                 again cannot help, so it is never offered Map; an admin
 *                 removes the link and sets the product up again;
 *   unmapped      the line was never mapped at all.
 *
 * W0.5-a taught the COMPLETE dialog to say all three. The page-level alert kept
 * calling every non-bundle line "unmapped", so the same array told two stories
 * depending on which surface you were looking at. This module is the cure: both
 * surfaces import the classifier and the strings, so the next copy change
 * cannot land on only one of them.
 *
 * F3 S1R-a (spec §15.2, plan A6): the plain-word copy. An unmapped line "isn't
 * set up in this app"; a link with no product "is linked to nothing in stock".
 * Each surface prints "[name] ×[qty] " (the dialog "[name] x[qty]") before the
 * tail. The other three classes keep their copy until S3.
 *
 * CLASS DETECTION: `isBundle` is set only by the bundle push. The
 * mapped-but-not-loaded push is the ONLY one that omits the external product
 * reference (every ExternalOrderItem carries a non-null `externalProductId` —
 * prisma schema VarChar(255) NOT NULL — and the unmapped push forwards it), so
 * a missing reference is what separates the two non-bundle classes.
 * `link-without-product`, like `out-of-stock`, exists only as a recorded class.
 *
 * Pure: no React, no Next, no Prisma.
 */

export type SkippedLineClass = 'unmapped' | 'link-without-product' | 'unavailable' | 'out-of-stock' | 'bundle';

/**
 * The per-line truth: the tail after "[name] ×[qty] ". Bundles are the only
 * class that still ships correctly. §15.2, verbatim, for the two classes S1R-a
 * words; the other three are unchanged (S3).
 */
export const SKIPPED_LINE_COPY: Record<SkippedLineClass, string> = {
  unmapped: "isn't set up in this app, so its stock won't go down. Pack it as normal and tell an admin.",
  'link-without-product': 'is linked to nothing in stock. An admin needs to remove that link and set it up again.',
  unavailable: 'mapped but unavailable — not deducted',
  'out-of-stock': 'none in stock here — not deducted',
  bundle: 'bundle — fulfill via Order Details',
};

export const SKIPPED_LINE_LABEL: Record<SkippedLineClass, string> = {
  unmapped: 'Not set up',
  'link-without-product': 'Linked to nothing',
  unavailable: 'Mapped but unavailable',
  'out-of-stock': 'Out of stock here',
  bundle: 'Bundles',
};

/**
 * Render order: the lines that need a tap first, the informational ones last.
 * `link-without-product` sits right after `unmapped` and is tap-required (plan
 * F4): a class missing here would leave its lines tap-required in the dialog
 * with nothing on screen to tap. Its suite holds a `Record<SkippedLineClass,
 * true>` completeness pin, so a class the type gains fails there first.
 */
export const SKIPPED_LINE_CLASSES: readonly SkippedLineClass[] = [
  'unmapped',
  'link-without-product',
  'unavailable',
  'out-of-stock',
  'bundle',
];

/**
 * The fields the classification reads. `class` (W2-1 ride-along) is the
 * STRUCTURAL answer stamped by the push site itself; the other three are the
 * as-built heuristic that has to reconstruct it. The heuristic only knows the
 * original three classes: `out-of-stock` and `link-without-product` exist only
 * as recorded classes.
 */
export type ClassifiableLine = {
  class?: SkippedLineClass;
  isBundle?: boolean;
  externalProductId?: string | null;
  externalVariantId?: string | null;
};

/**
 * A RECORDED class always wins: the hook branch that pushed the line knew which
 * of the five truths it was pushing, and that beats re-deducing it from the
 * shape of the payload.
 *
 * The heuristic stays as the fallback rather than being deleted, because a line
 * that reaches here without the field (built outside the hook, or by a caller
 * written before it existed) must degrade to the old answer — not to a wrong
 * one. `unavailable` is what an empty object has always meant here.
 */
export function classifySkippedLine(item: ClassifiableLine): SkippedLineClass {
  if (item.class) return item.class;
  if (item.isBundle) return 'bundle';
  if (!item.externalProductId && !item.externalVariantId) return 'unavailable';
  return 'unmapped';
}
