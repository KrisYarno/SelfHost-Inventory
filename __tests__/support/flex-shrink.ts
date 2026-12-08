/**
 * __tests__/support/flex-shrink.ts — F3 PANEL-1 (CR-5, fix-delta FD1-1/FD1-5).
 *
 * In a flex column, a child keeps its content height only while its minimum
 * height is the automatic one. Two things take that away and let the child be
 * squeezed below its content: an explicit `min-height` (any value, not only 0)
 * and an `overflow` other than `visible` (which makes it a scroll container,
 * whose automatic minimum is 0). jsdom has no layout, so this reads the
 * Tailwind tokens that set either, after stripping variants (`md:`,
 * `data-[state=active]:`, ...) and the `!` important marker:
 *   - `min-h-*` (any value, arbitrary ones included);
 *   - `overflow-*` / `overflow-x-*` / `overflow-y-*` except `-visible`;
 *   - `truncate` and `line-clamp-*` (both set `overflow: hidden`), except
 *     `line-clamp-none`;
 *   - `contain-*`;
 *   - an arbitrary property `[overflow...]`, `[min-h...]` or `[contain...]`;
 * and any inline `style` (it could set either). A child-targeting variant on
 * the ROOT (`md:*:min-h-0`, `[&>*]:overflow-hidden`) reaches every child, so
 * it counts too (FD2-3).
 *
 * It sees Tailwind class tokens only: a rule from global CSS or `@apply` that
 * sets overflow or min-height is invisible here. The real-browser measurement
 * on dev is the backstop for that.
 */

/** A class token split at its depth-0 colons: the variants, then the utility. */
function segmentsOf(token: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (ch === "[") depth++;
    else if (ch === "]") depth--;
    else if (ch === ":" && depth === 0) {
      parts.push(token.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(token.slice(start));
  return parts;
}

/** The utility part of a class token: variants and a leading `!` removed. */
export function utilityOf(token: string): string {
  const parts = segmentsOf(token);
  return parts[parts.length - 1].replace(/^!/, "");
}

/** True when the token's last variant targets the element's children (`*:`, `[&>...]:`). */
function targetsChildren(token: string): boolean {
  const parts = segmentsOf(token);
  if (parts.length < 2) return false;
  const variant = parts[parts.length - 2];
  return variant === "*" || variant.startsWith("[&>");
}

/** True when the utility drops a flex item's automatic minimum height. */
export function dropsAutoMinHeight(utility: string): boolean {
  return (
    /^min-h-/.test(utility) ||
    (/^overflow(-[xy])?-/.test(utility) && !/-visible$/.test(utility)) ||
    utility === "truncate" ||
    (/^line-clamp-/.test(utility) && utility !== "line-clamp-none") ||
    /^contain-/.test(utility) ||
    /^\[(overflow|min-h|contain)/.test(utility)
  );
}

/**
 * The direct children of `root`, other than `allowed`, that could be squeezed
 * below their content. In the To pack list's flex column only the region may
 * shrink, so this must be empty.
 */
export function shrinkableChildren(root: Element, allowed: Element): Element[] {
  const tokens = (el: Element) => (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
  // A child-targeting variant on the root reaches every child: report the root.
  if (tokens(root).some((t) => targetsChildren(t) && dropsAutoMinHeight(utilityOf(t)))) return [root];
  return Array.from(root.children).filter((el) => {
    if (el === allowed) return false;
    if (el.hasAttribute("style")) return true;
    return tokens(el).some((token) => dropsAutoMinHeight(utilityOf(token)));
  });
}

/** True when the utility stops a flex item from shrinking (FD2-1: the region must never carry one). */
export function blocksShrink(utility: string): boolean {
  return ["shrink-0", "flex-shrink-0", "flex-none"].includes(utility) || /^\[flex-shrink/.test(utility);
}

/** The region's tokens, any variant, that stop it shrinking. Must be empty. */
export function shrinkBlockers(el: Element): string[] {
  return (el.getAttribute("class") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .filter((t) => blocksShrink(utilityOf(t)));
}
