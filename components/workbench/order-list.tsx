"use client";

import { OrderItemComponent } from "./order-item";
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
import { cn } from "@/lib/utils";
import type { SelectedExternalOrder } from "@/types/workbench";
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

/** VERBATIM (plan M3-4; Kris round 3): a fully deducted order is view-only. */
const ALREADY_DEDUCTED_SENTENCE = "Already deducted for this order.";
/**
 * VERBATIM (plan M3-4; F3 S1 FR1 A3): the dialog's acknowledgement for units
 * deducted elsewhere. From FR1 it raises on a substitute or an extra product
 * too (`elsewhereUnits` counts every unit of a product the order did not
 * name), so the copy names the substitute first.
 */
const ELSEWHERE_ACK =
  "Some of this order was already deducted outside its order lines (a substitute, a manual cart, or Adjust).";
/** VERBATIM (plan M3-4; FR1 A3): the cart's band for the same fact. */
const ELSEWHERE_BAND = `${ELSEWHERE_ACK} Check the box before packing.`;
/** VERBATIM (plan M3-4): the deduction read failed, or the matcher refused the order. */
const UNKNOWN_DEDUCTION_ACK = "Couldn't check what was already deducted for this order.";

type OrderAcknowledgement = {
  key: "unpaid" | "unknown-status" | "elsewhere" | "unknown";
  sentence: string;
};

type OrderGates = {
  gate: OrderGate;
  /** Why Complete is refused (a cancelled or a fully deducted order), or null. */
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

export function orderGates(order: SelectedExternalOrder | null): OrderGates {
  if (!order) return { gate: "ok", refusal: null, acknowledgements: [], band: null, rowNotes: null };
  // A build that read no status (an older store shape) gates nothing: an
  // absent status is no evidence of a cancelled or an unpaid order.
  const statuses =
    order.status !== undefined ? { internalStatus: order.status, nativeStatus: order.nativeStatus ?? "" } : null;
  const gate = statuses !== null ? orderGate(statuses) : "ok";
  const deduction = order.deduction;
  const refusal =
    gate === "cancelled" ? CANCELLED_SENTENCE : deduction?.state === "full" ? ALREADY_DEDUCTED_SENTENCE : null;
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

export function OrderList({ readOnly = false }: OrderListProps = {}) {
  const { orderItems, updateItemQuantity, removeItem, getTotalQuantity, selectedExternalOrder } = useWorkbench();
  // F3 S1 (plan M3-4): the store order's band, in the cart on both layouts,
  // and the units of each product already deducted for this order outside its
  // lines, for the store-order rows' own note (none on a refused order, FR4).
  const { band, rowNotes: elsewhereByProduct } = orderGates(selectedExternalOrder);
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
              elsewhereUnits={
                item.source === "wc-order" ? (elsewhereByProduct?.[item.product.id] ?? undefined) : undefined
              }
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
