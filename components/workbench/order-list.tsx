"use client";

import { OrderItemComponent, type CartRowNote } from "./order-item";
import { useWorkbench } from "@/hooks/use-workbench";
import { ScrollArea } from "@/components/ui/scroll-area";
import { toneClasses } from "@/components/ui/tone-classes";
import {
  CANCELLED_SENTENCE,
  UNPAID_ACK,
  orderGate,
  statusWord,
  unknownStatusAck,
  type OrderGate,
} from "@/lib/workbench/order-status";
import { classifySkippedLine } from "@/lib/workbench/skipped-lines";
import { UNKNOWN_DEDUCTION_ACK } from "@/lib/workbench/to-pack-copy";
import { cn } from "@/lib/utils";
import type { OrderItem, SelectedExternalOrder, UnmappedExternalItem } from "@/types/workbench";
import { ShoppingCart } from "lucide-react";

// ---------------------------------------------------------------------------
// Facelift F3 S1 (plan M3-4; G1-8, G2s-7, G2s-13, OC-6; Kris round 3): THE
// STORE ORDER'S GATES, from what its build read (the statuses and the
// deduction `selectExternalOrder` stamps at the open and at every rebuild).
// ONE owner for the page, this cart and the completion dialog: the cart shows
// the band, the page refuses Complete, and the dialog refuses or asks for the
// acknowledgements, all from the same answer. The status rules themselves are
// `lib/workbench/order-status.ts`'s; nothing here re-spells one.
// ---------------------------------------------------------------------------

// F3 S1R-a (spec §15.2, plan A5): the plain-word strings. "Deduct" is "take
// out of stock"; the conditions that show each one are S1's, unchanged.

/** VERBATIM (spec §15.2 "Full refusal"; Kris round 3): a fully deducted order is view-only. */
const ALREADY_DEDUCTED_SENTENCE = "Done: everything for this order was taken out. View only.";
/**
 * VERBATIM (F3 S1R-a FR2, QA-2): the order's stock facts changed between the
 * build and a re-stamp (another operator's fulfil, an Adjust). The cart, and
 * every row note's instruction, describe the order as it was, and the fulfil
 * clamp and the units-short gate never see ledger-only units, so completing
 * it could over-deduct. Refused until the order is opened again.
 */
const CHANGED_SINCE_OPEN_SENTENCE =
  "Stock for this order changed since you opened it. Clear it and open it again so the cart is current.";
/**
 * VERBATIM (spec §15.2 "Elsewhere acknowledgement"): the dialog's
 * acknowledgement for units taken out for this order outside its lines (a
 * substitute, an extra product, a manual cart, an Adjust: F3 S1 FR1 A3). The
 * packer confirms what the band asked them to check.
 */
const ELSEWHERE_ACK = "I checked the cart: it only holds what still needs to come out.";
/** VERBATIM (spec §15.2 "Band"): the cart's one fixed sentence for the same fact. */
const ELSEWHERE_BAND =
  "Some stock was already taken out for this order. The cart may still list it. Check each item before packing.";
// The unknown acknowledgement (spec §15.2, VERBATIM): the deduction read
// failed, or the matcher refused the order. It is the band's sentence too. F3
// S1R-b (plan R2-5, FV-1): it lives in the To pack strings now, beside the
// read-failed sentence and Retry the Order details panel adds (plan F7).

type OrderAcknowledgement = {
  key: "unpaid" | "unknown-status" | "elsewhere" | "unknown";
  sentence: string;
};

type OrderGates = {
  gate: OrderGate;
  /**
   * Why Complete is refused (a cancelled or a fully deducted order, or one
   * whose stock facts changed since the build, FR2 QA-2), or null.
   */
  refusal: string | null;
  /** What the dialog asks the packer to confirm, each on its own. Empty when refused. */
  acknowledgements: OrderAcknowledgement[];
  /** The cart's band, or null. None on a refused order: there is nothing to pack. */
  band: string | null;
  /**
   * The store-order rows' notes (`elsewhereByProduct`), or null. None on a
   * refused order either (F3 S1 FR4, QA-4): it is view-only, and its notice
   * says why.
   */
  rowNotes: Record<number, number> | null;
};

/**
 * F3 S1R-a FR2 (QA-2): whether the stamped deduction's unit facts differ from
 * the ones the cart was built from. Only when both are known: a build with no
 * known deduction (`builtFacts` null) has nothing to compare, and an unknown
 * re-stamp asks for its own acknowledgement instead.
 */
function changedSinceBuild(order: SelectedExternalOrder): boolean {
  const built = order.builtFacts;
  const now = order.deduction;
  if (!built || now === undefined || now.state === "unknown") return false;
  return (
    now.takenUnits !== built.takenUnits ||
    now.elsewhereUnits !== built.elsewhereUnits ||
    // FR3 (QA2-4, FD2-5): an S1 server sends no owedUnits. Across a deploy or
    // rollback boundary one side may lack it; that is not a change in stock.
    (typeof now.owedUnits === "number" && typeof built.owedUnits === "number" && now.owedUnits !== built.owedUnits)
  );
}

export function orderGates(order: SelectedExternalOrder | null): OrderGates {
  if (!order) return { gate: "ok", refusal: null, acknowledgements: [], band: null, rowNotes: null };
  // A build that read no status (an older store shape) gates nothing: an
  // absent status is no evidence of a cancelled or an unpaid order.
  const statuses =
    order.status !== undefined ? { internalStatus: order.status, nativeStatus: order.nativeStatus ?? "" } : null;
  const gate = statuses !== null ? orderGate(statuses) : "ok";
  const deduction = order.deduction;
  // In this order: cancelled, then fully taken out, then changed since the
  // build (FR2 QA-2). Each refusal is view-only the same way.
  const refusal =
    gate === "cancelled"
      ? CANCELLED_SENTENCE
      : deduction?.state === "full"
        ? ALREADY_DEDUCTED_SENTENCE
        : changedSinceBuild(order)
          ? CHANGED_SINCE_OPEN_SENTENCE
          : null;
  if (refusal !== null) return { gate, refusal, acknowledgements: [], band: null, rowNotes: null };

  const elsewhere = (deduction?.elsewhereUnits ?? 0) > 0;
  const unknown = deduction?.state === "unknown";
  const acknowledgements: OrderAcknowledgement[] = [];
  if (gate === "unpaid") acknowledgements.push({ key: "unpaid", sentence: UNPAID_ACK });
  // F3 S1 FR4 (QA-3): a native status with no rule is named, never called unpaid.
  if (gate === "unknown-status" && statuses !== null) {
    acknowledgements.push({ key: "unknown-status", sentence: unknownStatusAck(statusWord(statuses)) });
  }
  if (elsewhere) acknowledgements.push({ key: "elsewhere", sentence: ELSEWHERE_ACK });
  if (unknown) acknowledgements.push({ key: "unknown", sentence: UNKNOWN_DEDUCTION_ACK });
  return {
    gate,
    refusal: null,
    acknowledgements,
    band: elsewhere ? ELSEWHERE_BAND : unknown ? UNKNOWN_DEDUCTION_ACK : null,
    rowNotes: deduction?.elsewhereByProduct ?? null,
  };
}

interface OrderListProps {
  /**
   * Facelift F0 FR2-1: the cart is about to be replaced (the order is being
   * updated for the selected location), so no line can be changed or binned —
   * the edit would be lost without a word.
   */
  readOnly?: boolean;
}

/**
 * F3 S1R-a (spec §15.5; plan A5, F2, F3, FV-4, FV-7): each store-order cart
 * line's note, keyed by its `fulfillmentItemId`.
 *
 *   - The note goes on the FIRST store-order cart line of each product only
 *     (PX-3), when `elsewhereByProduct[p] > 0` (the units already covered).
 *   - Its target M is defined only when ALL of these hold:
 *       (a) FR2 QA-1: the build put exactly ONE store-order line of the
 *           product in the cart (`builtLinesByProduct[p] === 1`), and that
 *           line is still there (it is the line being noted). `covered` is
 *           per ORDER: with two built lines, a bin could single out the line
 *           whose sibling the covered units stood for (FR1 CR-1 = OC-1), so
 *           such a product never gets M. Another product's lines do not
 *           matter: binning one (say, following its "remove it from this
 *           cart") leaves this product's M as it was (FR1's whole-cart rule
 *           switched every instruction off there, QA-1);
 *       (b) the order has NO `bundle`-class skipped line (the kit-sum shape,
 *           G2-4; FV-7 (a): conservative on WPC orders too);
 *       - the line carries `neededQuantity` (F2; a line without it gets the
 *         plain note).
 *     Then M = max(0, neededQuantity − covered). The instruction shows when
 *     the cart holds more than M (the row decides, `cartRowNote`), and the
 *     row's shortfall line is measured against M (FV-4). When M is not
 *     defined, the note is the plain "N already covered for this order" and
 *     the shortfall line is measured as before S1R.
 *   - FR1 CR-2, narrowed by FR2 (QA-1): a hand-added (`manual`) line of the
 *     same product turns off only the instruction's TEXT (`instruct`):
 *     following it beside one could over-deduct. M stays defined, so the
 *     shortfall line is still measured against M.
 *
 * `neededQuantity` is the build's, `elsewhereByProduct` the latest stamp's
 * (F2 mixed ages). A re-stamp whose unit facts changed refuses the order
 * (FR2 QA-2, `orderGates`), and a refused order has no row notes. Display
 * only; the cart's quantities never change here (S3).
 */
export function cartRowNotes(
  orderItems: readonly OrderItem[],
  elsewhereByProduct: Record<number, number> | null,
  skippedLines: readonly UnmappedExternalItem[],
  builtLinesByProduct: Readonly<Record<number, number>> | null
): Map<string, CartRowNote> {
  const notes = new Map<string, CartRowNote>();
  if (!elsewhereByProduct) return notes;
  const storeLines = orderItems.filter((item) => item.source === "wc-order" && item.fulfillmentItemId !== undefined);
  const linesOf = new Map<number, number>();
  for (const item of storeLines) linesOf.set(item.product.id, (linesOf.get(item.product.id) ?? 0) + 1);
  const bundlePresent = skippedLines.some((line) => classifySkippedLine(line) === "bundle");
  // CR-2: the products a hand-added line also holds (an absent source is manual, as `addItem` reads it).
  const handAdded = new Set(
    orderItems.filter((item) => (item.source ?? "manual") === "manual").map((item) => item.product.id)
  );
  const noted = new Set<number>();
  for (const item of storeLines) {
    const productId = item.product.id;
    if (noted.has(productId)) continue;
    noted.add(productId);
    const covered = elsewhereByProduct[productId] ?? 0;
    if (!(covered > 0)) continue;
    const targetDefined =
      // (a) QA-1: the build's one line of the product, still in the cart.
      builtLinesByProduct?.[productId] === 1 &&
      linesOf.get(productId) === 1 &&
      !bundlePresent &&
      item.neededQuantity !== undefined;
    notes.set(item.fulfillmentItemId as string, {
      covered,
      target: targetDefined ? Math.max(0, (item.neededQuantity as number) - covered) : null,
      instruct: !handAdded.has(productId),
    });
  }
  return notes;
}

export function OrderList({ readOnly = false }: OrderListProps = {}) {
  const { orderItems, updateItemQuantity, removeItem, getTotalQuantity, selectedExternalOrder, unmappedExternalItems } =
    useWorkbench();
  // F3 S1 (plan M3-4): the store order's band, in the cart on both layouts,
  // and the units of each product already taken out for this order outside
  // its lines, for the store-order rows' own note (none on a refused order,
  // FR4). F3 S1R-a: the note's rule is `cartRowNotes`.
  const { band, rowNotes: elsewhereByProduct } = orderGates(selectedExternalOrder);
  const notes = cartRowNotes(
    orderItems,
    elsewhereByProduct,
    unmappedExternalItems,
    // Orchestrator (FR2 gap, QA-2's twin): an order opened without known facts
    // (`builtFacts` null: the open read failed or was refused) gives NO
    // instruction. Its later re-stamp's `covered` and the build's
    // `neededQuantity` are of different ages, so the target could be stale.
    selectedExternalOrder?.builtFacts ? (selectedExternalOrder.builtLinesByProduct ?? null) : null
  );
  const bandLine = band ? (
    <p data-testid="order-deduction-band" className={cn("mx-4 mt-3 rounded-lg px-3 py-2 text-xs", toneClasses.warning)}>
      {band}
    </p>
  ) : null;

  if (orderItems.length === 0) {
    const empty = (
      <div className={cn("flex flex-col items-center justify-center py-12 text-center", bandLine ? "flex-1" : "h-full")}>
        <ShoppingCart className="h-12 w-12 text-muted-foreground/50 mb-4" />
        <p className="text-muted-foreground">No items in order</p>
        <p className="text-sm text-muted-foreground">
          Click on products to add them
        </p>
      </div>
    );
    return bandLine ? (
      <div className="h-full flex flex-col">
        {bandLine}
        {empty}
      </div>
    ) : (
      empty
    );
  }

  return (
    <div className="h-full flex flex-col">
      {bandLine}
      {/* Order Summary */}
      <div className="px-4 py-3 border-b bg-muted/50">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">
            {orderItems.length} {orderItems.length === 1 ? "item" : "items"}
          </p>
          <p className="text-sm font-medium">
            Total: {getTotalQuantity()} units
          </p>
        </div>
      </div>

      {/* Order Items */}
      <ScrollArea className="flex-1">
        <div className="p-4 space-y-2">
          {orderItems.map((item) => (
            <OrderItemComponent
              key={item.fulfillmentItemId ?? `manual-${item.product.id}`}
              item={item}
              readOnly={readOnly}
              note={item.fulfillmentItemId !== undefined ? notes.get(item.fulfillmentItemId) : undefined}
              onUpdateQuantity={(quantity) =>
                updateItemQuantity(item.product.id, quantity, item.fulfillmentItemId)
              }
              onRemove={() => removeItem(item.product.id, item.fulfillmentItemId)}
            />
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}
