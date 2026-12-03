import { create } from "zustand";
import {
  WorkbenchState,
  OrderItem,
  UnmappedExternalItem,
  type BuiltOrderFacts,
  type SelectedExternalOrder,
} from "@/types/workbench";
import { ProductWithQuantity } from "@/types/product";
import type { ExternalOrder } from "@/types/external-orders";
import type { OrderDeduction } from "@/lib/reconciliation/order-deduction-state";
import { toast } from "sonner";

export const useWorkbench = create<WorkbenchState>((set, get) => ({
  // Initial state
  orderItems: [],
  orderReference: "",
  isProcessing: false,
  orderQueue: [],

  // WC order integration state
  orderSource: 'manual' as const,
  selectedExternalOrder: null,
  unmappedExternalItems: [],

  // F0 FR2-1: the selection's generation (see WorkbenchState.selectionSeq).
  selectionSeq: 0,

  // Actions
  // Amendment 5: items with different sources don't merge (even same product)
  addItem: (product: ProductWithQuantity, quantity: number, source?: 'manual' | 'wc-order', fulfillmentItemId?: string) => {
    set((state) => {
      const itemSource = source || 'manual';

      // Only merge items with the same product AND same source
      const existingItemIndex = state.orderItems.findIndex(
        (item) => item.product.id === product.id && (item.source || 'manual') === itemSource
      );

      if (existingItemIndex !== -1) {
        // Update existing item quantity
        const newItems = [...state.orderItems];
        newItems[existingItemIndex] = { ...newItems[existingItemIndex] };
        newItems[existingItemIndex].quantity += quantity;

        // Don't exceed available stock
        if (newItems[existingItemIndex].quantity > product.currentQuantity) {
          newItems[existingItemIndex].quantity = product.currentQuantity;
        }

        return { orderItems: newItems };
      } else {
        // Add new item
        const actualQuantity = Math.min(quantity, product.currentQuantity);
        return {
          orderItems: [...state.orderItems, {
            product,
            quantity: actualQuantity,
            source: itemSource,
            fulfillmentItemId,
          }],
        };
      }
    });
  },

  // Amendment 5: updateItemQuantity uses fulfillmentItemId to distinguish same-product entries
  updateItemQuantity: (productId: number, quantity: number, fulfillmentItemId?: string) => {
    set((state) => {
      const newItems = state.orderItems.map((item) => {
        if (item.product.id !== productId) return item;
        // Discriminate by fulfillmentItemId when both WC and manual entries exist
        if (fulfillmentItemId !== undefined && item.fulfillmentItemId !== fulfillmentItemId) return item;
        if (fulfillmentItemId === undefined && item.fulfillmentItemId !== undefined) return item;
        const actualQuantity = Math.min(quantity, item.product.currentQuantity);
        return { ...item, quantity: actualQuantity };
      });

      return { orderItems: newItems.filter((item) => item.quantity > 0) };
    });
  },

  // Amendment 5: removeItem uses fulfillmentItemId to distinguish same-product entries
  removeItem: (productId: number, fulfillmentItemId?: string) => {
    set((state) => ({
      orderItems: state.orderItems.filter((item) => {
        if (item.product.id !== productId) return true;
        // If fulfillmentItemId provided, only remove matching entry
        if (fulfillmentItemId !== undefined) {
          return item.fulfillmentItemId !== fulfillmentItemId;
        }
        // If no fulfillmentItemId, remove manual entries for this product
        return item.fulfillmentItemId !== undefined;
      }),
    }));
  },

  setOrderReference: (reference: string) => {
    set({ orderReference: reference });
  },

  // Amendment 6: clearOrder also resets WC state.
  // Facelift F3 S1 (plan M2-1; G1-11, OC-10): but not the mode. Clearing a
  // store order (or completing one) leaves the workbench on To pack; only the
  // tabs, and a manual completion's queue advance, change it.
  clearOrder: () => {
    set((state) => ({
      orderItems: [],
      orderReference: "",
      isProcessing: false,
      selectedExternalOrder: null,
      unmappedExternalItems: [],
      selectionSeq: state.selectionSeq + 1,
    }));
  },

  setIsProcessing: (processing: boolean) => {
    set({ isProcessing: processing });
  },

  // Queue actions
  addToQueue: (reference: string) => {
    const trimmed = reference.trim();
    if (!trimmed) return;
    set((state) => {
      const newQueue = [...state.orderQueue, trimmed];
      // If no current order reference, auto-populate from first queue item
      if (!state.orderReference.trim()) {
        return {
          orderQueue: newQueue.slice(1),
          orderReference: newQueue[0],
        };
      }
      return { orderQueue: newQueue };
    });
  },

  removeFromQueue: (index: number) => {
    set((state) => ({
      orderQueue: state.orderQueue.filter((_, i) => i !== index),
    }));
  },

  clearQueue: () => {
    set({ orderQueue: [] });
  },

  // Amendment 6: advanceQueue forces manual mode since queue only stores string references
  advanceQueue: () => {
    const state = get();
    if (state.orderQueue.length === 0) return null;
    const [next, ...rest] = state.orderQueue;
    set({
      orderItems: [],
      orderReference: next,
      isProcessing: false,
      orderQueue: rest,
      orderSource: 'manual',
      selectedExternalOrder: null,
      unmappedExternalItems: [],
      selectionSeq: state.selectionSeq + 1,
    });
    return next;
  },

  reorderQueue: (fromIndex: number, toIndex: number) => {
    set((state) => {
      const newQueue = [...state.orderQueue];
      const [moved] = newQueue.splice(fromIndex, 1);
      newQueue.splice(toIndex, 0, moved);
      return { orderQueue: newQueue };
    });
  },

  getQueuePosition: () => {
    const state = get();
    // Only show position when there's a current order reference and queue items
    if (!state.orderReference.trim()) return null;
    const total = state.orderQueue.length + 1; // +1 for the current order
    if (total <= 1) return null;
    return { current: 1, total };
  },

  // WC order actions
  // P1-8: When switching away from a WC order, clear the full WC state so the
  // manual tab doesn't inherit stale items, a WC order reference, or the
  // selectedExternalOrder banner.
  // F0 FR2-1: either way the cart's source was set, so the selection moves on.
  setOrderSource: (source: 'manual' | 'wc-order') => {
    set((state) => {
      const selectionSeq = state.selectionSeq + 1;
      if (source === 'manual' && state.selectedExternalOrder) {
        return {
          orderSource: 'manual',
          selectedExternalOrder: null,
          unmappedExternalItems: [],
          orderItems: [],
          orderReference: '',
          selectionSeq,
        };
      }
      return { orderSource: source, selectionSeq };
    });
  },

  // F0 FR1-1 (a): `locationId` is the location whose stock `products` holds;
  // every caller passes it, and the order records it with the count of lines
  // this build could deduct.
  // Facelift F3 S1 (plan M2-1): the order's statuses and store name are
  // stamped from the order itself, and `deduction` (the queue's answer, read
  // beside the order) from the caller.
  // F3 S1R-b FR3 (FD2-1): `keep` (the rebuild's, see WorkbenchState) carries
  // the current order's deduction and build facts into the new selection
  // unchanged, so a rebuild that could not read the deduction never lifts a
  // refusal: `full` stays full, and changed-since-open stays changed (the
  // kept `builtFacts` against the kept `deduction`).
  selectExternalOrder: (
    order: ExternalOrder,
    products: ProductWithQuantity[],
    locationId: number | null,
    deduction?: OrderDeduction,
    keep?: { deduction: OrderDeduction; builtFacts: BuiltOrderFacts | null }
  ) => {
    const cartItems: OrderItem[] = [];
    const unmappedItems: UnmappedExternalItem[] = [];
    // F3 S1R-b (plan B-11, R2-1): every stored line, in order, for the Order
    // details panel. Built beside the cart, never from it: no cart behaviour
    // changes here.
    const orderLines: NonNullable<SelectedExternalOrder['orderLines']> = [];

    if (order.items) {
      for (const item of order.items) {
        // Skip fully fulfilled items
        const remainingQty = item.quantity - item.fulfilledQty;
        if (remainingQty <= 0) {
          // S1R-b: a fully fulfilled line is still one of the order's items,
          // with no reason to give (FV-3).
          orderLines.push({ itemId: item.id, name: item.name, quantity: item.quantity, skippedClass: null });
          continue;
        }
        // S1R-b: whether the branch below skipped this line, and as what.
        const skippedBefore = unmappedItems.length;

        // Bundle items can't be added to the workbench cart (cart entries are
        // 1:1 with a single internal product). Surface them with isBundle=true
        // so the alert can render the right message — operators fulfill bundles
        // via the Order Details sheet, not the workbench. They are still mapped
        // (isMapped=true with productLink.isBundle=true), so don't treat as
        // "unmapped" — the message is different.
        if (item.isMapped && item.productLink?.isBundle) {
          unmappedItems.push({
            name: item.name,
            sku: item.sku ?? undefined,
            quantity: remainingQty,
            externalItemId: item.id,
            externalProductId: item.externalProductId ?? undefined,
            externalVariantId: item.externalVariantId ?? undefined,
            isBundle: true,
            // W2-1 ride-along: this branch KNOWS the line is a bundle; the class
            // is recorded rather than left for a downstream heuristic to infer.
            class: 'bundle',
          });
        } else if (
          item.isMapped !== false &&
          item.productLink &&
          !item.productLink.isBundle &&
          item.productLink.internalProductId == null
        ) {
          // F3 S1R-a (plan A6, F5; BV-2): a link that names no internal
          // product. After the bundle branch and before the unmapped
          // fallthrough, in `lib/reconciliation/items.ts`'s order. Mapping it
          // again cannot help (the link exists), so it is its own class: an
          // admin removes the link and sets the product up again.
          unmappedItems.push({
            name: item.name,
            sku: item.sku ?? undefined,
            quantity: remainingQty,
            externalItemId: item.id,
            externalProductId: item.externalProductId ?? undefined,
            externalVariantId: item.externalVariantId ?? undefined,
            class: 'link-without-product',
          });
        } else if (item.isMapped && item.productLink?.internalProduct) {
          // Find matching product in the loaded products array
          const matchingProduct = products.find(
            (p) => p.id === item.productLink!.internalProductId
          );

          if (matchingProduct && matchingProduct.currentQuantity <= 0) {
            // Facelift F0-1 (FL-C-2): nothing in stock HERE (none, a row the
            // location does not have, or negative). This line used to be capped
            // to 0 and then pushed nowhere, so it vanished from every surface
            // and the order completed as if whole. It is a skipped line of its
            // own now, on screen and tap-required in the completion dialog, so
            // the passing toast that was its only record is gone.
            unmappedItems.push({
              name: item.name,
              sku: item.sku ?? undefined,
              quantity: remainingQty,
              externalItemId: item.id,
              class: 'out-of-stock',
            });
          } else if (matchingProduct) {
            let qty = remainingQty;

            // Amendment 8: warn if order needs more than available stock, cap at stock
            if (qty > matchingProduct.currentQuantity) {
              toast.warning(
                `${matchingProduct.name}: order needs ${qty}, only ${matchingProduct.currentQuantity} in stock`
              );
              qty = matchingProduct.currentQuantity;
            }

            cartItems.push({
              product: matchingProduct,
              quantity: qty,
              fulfillmentItemId: item.id,
              source: 'wc-order',
              // F0-1: what the line still needs, kept beside the capped
              // quantity so the row can say how short the cart is.
              neededQuantity: remainingQty,
            });
          } else {
            // Product was mapped but not found in loaded products array
            unmappedItems.push({
              name: item.name,
              sku: item.sku ?? undefined,
              quantity: remainingQty,
              externalItemId: item.id,
              // W2-1 ride-along: the class this branch means, stated outright.
              // It used to be inferred from the ABSENCE of the external product
              // reference below — true today, but true only by coincidence of
              // this branch not forwarding it.
              class: 'unavailable',
            });
          }
        } else {
          // Not mapped — store as unmapped
          unmappedItems.push({
            name: item.name,
            sku: item.sku ?? undefined,
            quantity: remainingQty,
            externalItemId: item.id,
            externalProductId: item.externalProductId ?? undefined,
            externalVariantId: item.externalVariantId ?? undefined,
            // W2-1 ride-along: never mapped, and this branch is the only one
            // that can say so.
            class: 'unmapped',
          });
        }

        // S1R-b (R2-1): the class the branch above recorded when it skipped
        // the line (every skipped push records one), or null for a line that
        // went into the cart. The ORDERED quantity, never the remainder (FV-15).
        const skipped = unmappedItems.length > skippedBefore ? unmappedItems[unmappedItems.length - 1] : null;
        orderLines.push({
          itemId: item.id,
          name: item.name,
          quantity: item.quantity,
          skippedClass: skipped?.class ?? null,
        });
      }
    }

    // F3 S1R-a FR2 (QA-1): the store-order lines this build put in the cart,
    // per product. The row note's target is defined only for a product with
    // exactly one, so another product's bin never moves it.
    const builtLinesByProduct: Record<number, number> = {};
    for (const item of cartItems) {
      builtLinesByProduct[item.product.id] = (builtLinesByProduct[item.product.id] ?? 0) + 1;
    }
    // F3 S1R-a FR2 (QA-2): the unit facts this cart was built from, carried
    // as is from the deduction (never computed). None when the build had no
    // deduction or an unknown one: there is nothing known to compare with.
    // FR3 (FD2-1): a rebuild's `keep` gives them as they were.
    const builtFacts: BuiltOrderFacts | null = keep
      ? keep.builtFacts
      : deduction !== undefined && deduction.state !== 'unknown'
        ? {
            takenUnits: deduction.takenUnits,
            elsewhereUnits: deduction.elsewhereUnits,
            owedUnits: deduction.owedUnits,
          }
        : null;

    set((state) => ({
      orderSource: 'wc-order',
      selectedExternalOrder: {
        id: order.id,
        orderNumber: order.orderNumber,
        customerName: order.customerName ?? undefined,
        total: order.total,
        integrationId: order.integrationId, // P1-10: thread through for Map button
        builtAtLocationId: locationId,
        builtCartCount: cartItems.length,
        status: order.internalStatus,
        nativeStatus: order.nativeStatus ?? null,
        storeName: order.integration?.name,
        deduction: keep ? keep.deduction : deduction,
        builtLinesByProduct,
        builtFacts,
        orderLines,
      },
      orderReference: order.orderNumber,
      orderItems: cartItems,
      unmappedExternalItems: unmappedItems,
      // F0 FR2-1: a new selection — even of the same order, even by a read's
      // own rebuild — so any other read still in flight is stale.
      selectionSeq: state.selectionSeq + 1,
    }));
  },

  // Facelift F3 S1 (plan M2-1; G1-11, OC-10): the mode stays. Clearing the
  // selected store order goes back to the store-order list, not to Manual.
  clearExternalOrder: () => {
    set((state) => ({
      selectedExternalOrder: null,
      unmappedExternalItems: [],
      orderItems: [],
      orderReference: "",
      selectionSeq: state.selectionSeq + 1,
    }));
  },

  // F0 FR2-1: nothing changes but the generation, so every order read in
  // flight is stale and does nothing when it lands (the page's flip-back: the
  // location returned to the one the cart was built at mid-rebuild).
  invalidateInFlightReads: () => {
    set((state) => ({ selectionSeq: state.selectionSeq + 1 }));
  },

  // Facelift F3 S1 (plan M2-1): an open is a new selection from the tap, so
  // any read still in flight (a rebuild, an earlier open, an after-mapping
  // refetch) is stale at once. The cart stays until the open's build replaces
  // it; the page scopes the open's own reads to the generation returned here.
  beginOpen: () => {
    set((state) => ({ orderSource: 'wc-order', selectionSeq: state.selectionSeq + 1 }));
    return get().selectionSeq;
  },

  // Facelift F3 S1 FR1 (B1): the facts the gates read, re-stamped from a read
  // issued when the completion dialog opened. Only while the selection is
  // still the one the read was issued under, and only onto that order. The
  // generation stays (this is the same selection, its facts re-read) and the
  // cart, its skipped lines and the reference are untouched. F3 S1R-b: so is
  // the order's `orderLines` (the spread keeps it; pinned).
  restampOrderFacts: (seq, orderId, facts) => {
    const state = get();
    const current = state.selectedExternalOrder;
    if (state.selectionSeq !== seq || current === null || current.id !== orderId) return false;
    set({
      selectedExternalOrder: {
        ...current,
        ...(facts.status !== undefined ? { status: facts.status } : {}),
        ...(facts.nativeStatus !== undefined ? { nativeStatus: facts.nativeStatus } : {}),
        deduction: facts.deduction,
      },
    });
    return true;
  },

  // Computed values
  getTotalItems: () => {
    const state = get();
    return state.orderItems.length;
  },

  getTotalQuantity: () => {
    const state = get();
    return state.orderItems.reduce((total, item) => total + item.quantity, 0);
  },
}));