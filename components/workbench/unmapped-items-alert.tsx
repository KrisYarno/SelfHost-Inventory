"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { Button } from "@/components/ui/button";
import { ProductMapDialog } from "@/components/products/product-map-dialog";
import {
  AlertTriangle,
  ChevronDown,
  Link2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  isCatalogProductId,
  NO_STORE_PRODUCT_LINE_HINT,
} from "@/lib/orders/catalog-product-id";
import {
  SKIPPED_LINE_CLASSES,
  SKIPPED_LINE_COPY,
  SKIPPED_LINE_LABEL,
  classifySkippedLine,
  type SkippedLineClass,
} from "@/lib/workbench/skipped-lines";

// ---------------------------------------------------------------------------
// W1-4b: the PAGE-level twin of the complete-order dialog's checklist (T6).
//
// This banner used to call EVERY non-bundle line "unmapped" and print a
// bundle-only footnote — so the same `unmappedExternalItems` array told one
// story here and a different one inside the dialog W0.5-a rebuilt. It now reads
// the shared classifier and the shared copy (lib/workbench/skipped-lines.ts),
// which is what makes the two surfaces impossible to drift apart again.
//
// It stays a NOTICE, not a gate: acknowledgement is the dialog's job (that is
// where the irreversible deduction happens). Here the operator gets the truth
// per class and, where it is actually actionable, the inline Map affordance.
//
// Facelift F3 S1R-a (spec §15.2, §15.4; plan A6, F9): plain words. The header
// says how many items won't come out of stock; an item not set up and an item
// linked to nothing each read as one sentence, "[name] ×[qty] " plus the
// class's tail. The Map button stays on `unmapped` only, relabelled "Set up";
// a link with no product is never offered it (mapping cannot fix a link that
// exists, BV-2): an admin gets the product-mappings screen instead, a member
// no control. The other classes keep their layout and copy until S3.
// ---------------------------------------------------------------------------

/**
 * VERBATIM (plan F9): the header, by the count of NON-bundle items listed (F3
 * S1R-a FR1, OC-7: a bundle does come out of stock, from Order Details, so it
 * is never counted here). With none, there is no header sentence, and the
 * header shows the Bundles group label instead (FR2, FD1-1).
 */
function headerSentence(count: number): string | null {
  if (count === 0) return null;
  return `${count} ${count === 1 ? "item" : "items"} won't come out of stock:`;
}

/** The classes worded as one sentence (plan F9): "[name] ×[qty] " plus the tail. */
const SENTENCE_CLASSES: ReadonlySet<SkippedLineClass> = new Set<SkippedLineClass>(["unmapped", "link-without-product"]);

/** VERBATIM (plan A6): an admin's way to a link with no product. */
const REMOVE_LINK_LABEL = "Remove the link, then set it up";
const PRODUCT_MAPPINGS_HREF = "/admin/product-mappings";

interface UnmappedItemsAlertProps {
  items: Array<{
    name: string;
    sku?: string;
    quantity: number;
    externalProductId?: string;
    externalVariantId?: string;
    isBundle?: boolean;
    // The class the hook stamped (OC1-7): `out-of-stock` exists ONLY as a
    // recorded class, so the type has to let it through to the classifier.
    class?: SkippedLineClass;
  }>;
  integrationId?: string;
  onItemMapped?: () => void;
  /**
   * Facelift F0-1: whether the list starts open. Omitted, the as-built rule
   * holds (open for {@link AUTO_COLLAPSE_THRESHOLD} lines or fewer); the phone's
   * cart sheet passes `false` so the alert does not push the cart out of view.
   */
  defaultExpanded?: boolean;
}

type AlertItem = UnmappedItemsAlertProps["items"][number];

// Shape of the item passed to the map dialog. Carries external IDs so the
// dialog can open with a real mapping target (P2: was passing empty string).
interface MapDialogItem {
  name: string;
  sku?: string;
  externalProductId?: string;
  externalVariantId?: string;
}

// Threshold for auto-collapsing the item list
const AUTO_COLLAPSE_THRESHOLD = 3;

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function UnmappedItemsAlert({
  items,
  integrationId,
  onItemMapped,
  defaultExpanded,
}: UnmappedItemsAlertProps) {
  const { data: session } = useSession();
  const isAdmin = session?.user?.isAdmin ?? false;

  const [isExpanded, setIsExpanded] = useState(
    defaultExpanded ?? items.length <= AUTO_COLLAPSE_THRESHOLD
  );
  const [mapDialogOpen, setMapDialogOpen] = useState(false);
  const [mapDialogItem, setMapDialogItem] = useState<MapDialogItem | null>(null);

  // One classification, reused by the header count and the grouped list, so the
  // summary can never disagree with the lines underneath it.
  const grouped = useMemo(() => {
    const buckets = new Map<SkippedLineClass, AlertItem[]>();
    for (const item of items) {
      const lineClass = classifySkippedLine(item);
      const bucket = buckets.get(lineClass);
      if (bucket) bucket.push(item);
      else buckets.set(lineClass, [item]);
    }
    return SKIPPED_LINE_CLASSES.map((lineClass) => ({
      lineClass,
      lines: buckets.get(lineClass) ?? [],
    })).filter((group) => group.lines.length > 0);
  }, [items]);

  if (items.length === 0) return null;

  // OC-7: the header counts what won't come out of stock: every line but the
  // bundles. FR2 (FD1-1): with only bundles it says "Bundles (N)", visibly, so
  // a collapsed header (the phone's sheet always starts collapsed) is never
  // wordless.
  const bundleLines = grouped.find((group) => group.lineClass === "bundle")?.lines.length ?? 0;
  const header =
    headerSentence(items.length - bundleLines) ?? `${SKIPPED_LINE_LABEL.bundle} (${bundleLines})`;

  const handleMapClick = (item: MapDialogItem) => {
    // P2: only allow mapping when we actually have an external reference,
    // otherwise the POST would create a broken ProductLink with empty ids.
    if (!item.externalProductId) {
      return;
    }
    setMapDialogItem(item);
    setMapDialogOpen(true);
  };

  const handleMapped = () => {
    setMapDialogOpen(false);
    setMapDialogItem(null);
    onItemMapped?.();
  };

  return (
    <>
      <div
        className={cn(
          "rounded-lg border-l-4 border-l-amber-500",
          "border border-amber-500/30 bg-amber-500/10"
        )}
      >
        {/* Header — F3 S1R-a (plan F9): how many items won't come out of
            stock; the groups below say why, per class, so a bundle is still
            never called "not set up". FR1 (OC-7): bundles are not counted.
            FR2 (FD1-1): with only bundles, the header SHOWS the Bundles group
            label, so its text names the toggle (no aria-label). */}
        <button
          data-testid="skipped-lines-header"
          onClick={() => setIsExpanded(!isExpanded)}
          className={cn(
            "flex w-full items-center justify-between gap-2 px-3 py-2.5",
            "text-left text-sm transition-colors hover:bg-amber-500/5"
          )}
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
            <span className="font-medium text-amber-700 dark:text-amber-400">
              {header}
            </span>
          </div>
          <ChevronDown
            className={cn(
              "h-4 w-4 shrink-0 text-amber-500 transition-transform duration-200",
              isExpanded && "rotate-180"
            )}
          />
        </button>

        {/* Item list, grouped by class — the same grouping and the same per-line
            copy the complete-order dialog prints. Facelift F0-1: never clipped
            (the old max-h-[600px] hid every line past roughly the twelfth, and
            the phone's sheet scrolls this list with the cart), and not rendered
            at all while collapsed, so nothing hidden stays in the DOM. */}
        {isExpanded && (
          <div className="px-3 pb-2.5 space-y-2.5">
            {grouped.map(({ lineClass, lines }) => (
              <div
                key={lineClass}
                data-testid={`skipped-group-${lineClass}`}
                className="space-y-1.5"
              >
                <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
                  {`${SKIPPED_LINE_LABEL[lineClass]} (${lines.length})`}
                </p>
                <ul className="space-y-1.5">
                  {lines.map((item, index) => (
                    <li
                      key={`${item.name}-${item.sku ?? ""}-${index}`}
                      className={cn(
                        "flex items-center justify-between gap-2 rounded-md",
                        "bg-amber-500/5 px-2.5 py-1.5"
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        {SENTENCE_CLASSES.has(lineClass) ? (
                          <>
                            {/* F3 S1R-a (plan F9): one sentence, "[name] ×[qty] " plus the tail. */}
                            <p
                              className="text-sm text-foreground"
                              data-testid="skipped-line-sentence"
                            >
                              <span className="font-medium">{`${item.name} ×${item.quantity}`}</span>{" "}
                              <span>{SKIPPED_LINE_COPY[lineClass]}</span>
                            </p>
                            {item.sku && (
                              <p className="text-xs text-muted-foreground">SKU: {item.sku}</p>
                            )}
                          </>
                        ) : (
                          <>
                            <p className="text-sm font-medium truncate text-foreground">
                              {item.name}
                            </p>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              {item.sku && <span>SKU: {item.sku}</span>}
                              <span>Qty: {item.quantity}</span>
                              <span className="italic">
                                {SKIPPED_LINE_COPY[lineClass]}
                              </span>
                            </div>
                          </>
                        )}
                        {/* A line with no store product ("" / "0", e.g. typed by
                            hand in the store) has nothing to map: the hint, for
                            everyone (information, not an admin action). It sits
                            INSIDE the name column, under the meta row, so it
                            wraps there instead of squeezing the name column to
                            nothing in the narrow workbench panel (HTL-QA-1). */}
                        {lineClass === "unmapped" &&
                          !isCatalogProductId(item.externalProductId) && (
                            <p
                              className="text-xs text-muted-foreground"
                              data-testid="no-store-product-hint"
                            >
                              {NO_STORE_PRODUCT_LINE_HINT}
                            </p>
                          )}
                      </div>

                      {/* Admin-only Map button, "Set up" since F3 S1R-a. It
                          opens the same dialog for the same lines it always
                          worked for, and is not rendered where handleMapClick
                          would refuse to act (no external reference), because
                          offering an inert button next to copy that says the
                          line IS mapped is the divergence this pass exists to
                          close. A line with no store product gets the hint
                          above instead. Never on `link-without-product` (BV-2). */}
                      {lineClass === "unmapped" &&
                        isCatalogProductId(item.externalProductId) &&
                        isAdmin &&
                        integrationId && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="shrink-0 h-7 text-xs border-amber-500/40 hover:border-amber-500/60"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleMapClick(item);
                            }}
                          >
                            <Link2 className="h-3 w-3 mr-1" />
                            Set up
                          </Button>
                        )}

                      {/* F3 S1R-a (plan A6): a link with no product. An admin
                          goes to the product-mappings screen to remove the
                          link; a member gets no control (the sentence already
                          says to tell an admin). FR1 (OC-9): in a new tab, so
                          the cart on this page survives. */}
                      {lineClass === "link-without-product" && isAdmin && (
                        <Button
                          asChild
                          variant="outline"
                          size="sm"
                          className="shrink-0 h-auto min-h-7 whitespace-normal text-xs border-amber-500/40 hover:border-amber-500/60"
                        >
                          <Link href={PRODUCT_MAPPINGS_HREF} target="_blank" rel="noopener noreferrer">
                            {REMOVE_LINK_LABEL}
                          </Link>
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ProductMapDialog for inline mapping (admin only). Guarded on
          externalProductId so we never open the dialog with empty IDs. */}
      {isAdmin && integrationId && mapDialogItem?.externalProductId && (
        <ProductMapDialog
          open={mapDialogOpen}
          onOpenChange={setMapDialogOpen}
          integrationId={integrationId}
          externalProduct={{
            externalId: mapDialogItem.externalProductId,
            externalVariantId: mapDialogItem.externalVariantId,
            title: mapDialogItem.name,
            sku: mapDialogItem.sku,
          }}
          onMapped={handleMapped}
        />
      )}
    </>
  );
}
