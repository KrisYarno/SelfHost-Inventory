import { toneClasses } from "@/components/ui/tone-classes";
import { cn } from "@/lib/utils";

/**
 * THE STORE AN ORDER CAME FROM (facelift F3 S1, plan M3-1; OC-16). It replaces
 * the "WOO" platform chip, which said which software the order came through
 * and nothing about which shop: with two Woo stores on one account, every
 * order read the same.
 *
 * The integration's FULL name, cut to fit with an ellipsis; the whole name
 * stays in the tooltip and is what a screen reader reads. 12 px, neutral tone.
 * A missing name renders nothing, never a placeholder store.
 */
export function StoreBadge({ name, className }: { name?: string | null; className?: string }) {
  if (!name) return null;
  return (
    <span
      title={name}
      className={cn(
        "inline-flex max-w-[9rem] items-center rounded-full px-1.5 py-0.5 text-xs font-medium leading-4",
        toneClasses.neutral,
        className
      )}
    >
      <span aria-hidden="true" className="truncate">
        {name}
      </span>
      <span className="sr-only">{name}</span>
    </span>
  );
}
