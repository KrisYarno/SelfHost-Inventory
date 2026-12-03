import { ProductWithQuantity } from "./product";
import type { ExternalOrder } from "./external-orders";
import type { SkippedLineClass } from "@/lib/workbench/skipped-lines";
import type { OrderDeduction } from "@/lib/reconciliation/order-deduction-state";

// Order item represents a product in the current order
export interface OrderItem {
  product: ProductWithQuantity;
  quantity: number;
  fulfillmentItemId?: string;  // ExternalOrderItem.id for fulfillment API
  source?: 'manual' | 'wc-order';  // Track origin for separate handling
  // Facelift F0-1: what the store-order line still NEEDS (its remaining
  // quantity), stamped on every store-order cart line. `quantity` is what this
  // cart will deduct, capped at the stock here; the row says when the two
  // differ. Display only: the fulfil and deduct bodies are built field by
  // field and never carry it.
  neededQuantity?: number;
}

// Metadata stored when a WC order is selected
export interface SelectedExternalOrder {
  id: string;
  orderNumber: string;
  customerName?: string;
  total?: number;
  // P1-10: integrationId is needed by workbench to render the Map button in
  // UnmappedItemsAlert and to wire ProductMapDialog.
  integrationId?: string;
  // Facelift F0 FR1-1 (a): the location whose stock built this cart, and how
  // many deductible lines that build produced. The order outlives the page in
  // this store and the shell's location can change on any page, so "built here"
  // is recorded, never assumed: the page rebuilds while it differs from the
  // selected location, and Complete waits. Null when the rows the build read
  // were not known to be any one location's.
  builtAtLocationId: number | null;
  builtCartCount: number;
  // Facelift F3 S1 (plan M2-1): what the build read about the order, captured
  // at the open and again at every rebuild, and re-read when the completion
  // dialog opens (FR1 B1, `restampOrderFacts`), for the status gates and the
  // dialog's acknowledgements. `status` is the internal status and `storeName`
  // the integration's name, both from the detail read; `deduction` is the
  // queue's answer for this order, or the unknown deduction when that read
  // failed (never "nothing deducted"). Optional, and an ABSENT status or
  // deduction means NO GATE (FR1 CR1-5): `orderGates` reads a missing status
  // as ok and a missing deduction as nothing to acknowledge. Only selections
  // seeded before F3 S1 lack them; both production callers
  // (`selectExternalOrder` from the open and from the rebuild) always pass
  // them, the unknown deduction included.
  status?: string;
  nativeStatus?: string | null;
  storeName?: string;
  deduction?: OrderDeduction;
  // F3 S1R-a FR2 (QA-1): how many store-order cart lines the build put in the
  // cart for each product. The row note's target M is defined only for a
  // product the build gave exactly ONE line (`cartRowNotes`), so binning
  // another product's line never changes it. Stamped by every build; a
  // re-stamp keeps it (the cart is not rebuilt).
  builtLinesByProduct: Record<number, number>;
  // F3 S1R-a FR2 (QA-2): the unit facts of the deduction the build was made
  // from (null when the build had none, or an unknown one). A re-stamp whose
  // known facts differ means the order's stock changed since the cart was
  // built, and `orderGates` refuses Complete. A re-stamp keeps it. F3 S1R-b
  // FR3 (FD2-1): so does a rebuild whose deduction read answered unknown on
  // an order its deduction refuses (`selectExternalOrder`'s `keep`, which
  // keeps `deduction` too), so the refusal survives the rebuild.
  builtFacts: BuiltOrderFacts | null;
  // F3 S1R-b (plan B-11 as amended by R2-1): EVERY stored line of the order,
  // in order, for the Order details panel's Items: the line's id, its name,
  // its ORDERED quantity (FV-15), and the skipped class the build gave it
  // (null for a line that went into the cart, and for a fully fulfilled one,
  // which the build skips). Stamped by every build; a re-stamp keeps it (the
  // cart is not rebuilt). Optional: a selection stamped before S1R-b has none,
  // and Items then shows only its summary.
  orderLines?: Array<{ itemId: string; name: string; quantity: number; skippedClass: SkippedLineClass | null }>;
}

/** F3 S1R-a FR2 (QA-2): the deduction's unit facts at the build, compared at every re-stamp. */
export type BuiltOrderFacts = Pick<OrderDeduction, "takenUnits" | "elsewhereUnits" | "owedUnits">;

// Unmapped item from a WC order that couldn't be added to the cart.
// Extended with externalProductId/externalVariantId so UnmappedItemsAlert can
// hand a valid external reference to ProductMapDialog (P2: previously passed
// empty string which would create broken mappings).
//
// isBundle: bundle items can't be added to the workbench cart (cart items are
// 1:1 with a single internal product). They are surfaced as a separate row so
// operators see "Bundle — fulfill via Order Details" instead of an unmapped
// warning that suggests no mapping exists.
//
// class (W2-1 ride-along, registered at W0.5-a): the STRUCTURAL truth — which of
// `selectExternalOrder`'s push branches produced this line (four since facelift
// F0-1 added `out-of-stock`, which exists ONLY as a recorded class). Until now that
// was re-derived downstream from "does the line carry an external product
// reference?", which is correct only because the branch that omits the reference
// happens to be the one that means `unavailable`. The hook knows which branch it
// took; recording it removes the inference. Optional so a line built anywhere
// else still type-checks — classifySkippedLine falls back to the old heuristic.
export interface UnmappedExternalItem {
  name: string;
  sku?: string;
  quantity: number;
  externalItemId?: string;
  externalProductId?: string;
  externalVariantId?: string;
  isBundle?: boolean;
  class?: SkippedLineClass;
}

// Workbench state interface
export interface WorkbenchState {
  // Current order items
  orderItems: OrderItem[];

  // Order reference/number
  orderReference: string;

  // UI state
  isProcessing: boolean;

  // Order queue
  orderQueue: string[];

  // WC order integration state
  orderSource: 'manual' | 'wc-order';
  selectedExternalOrder: SelectedExternalOrder | null;
  unmappedExternalItems: UnmappedExternalItem[];

  // Facelift F0 FR2-1: the SELECTION's generation. Every action that changes
  // the selected order or the cart's source bumps it, and so does
  // `invalidateInFlightReads`. An order read captures it when it is issued and
  // does nothing at all if it has moved by the time the read resolves — the
  // order id alone cannot tell a clear-and-reselect of the SAME order apart.
  selectionSeq: number;

  // Actions
  addItem: (product: ProductWithQuantity, quantity: number, source?: 'manual' | 'wc-order', fulfillmentItemId?: string) => void;
  updateItemQuantity: (productId: number, quantity: number, fulfillmentItemId?: string) => void;
  removeItem: (productId: number, fulfillmentItemId?: string) => void;
  setOrderReference: (reference: string) => void;
  clearOrder: () => void;
  setIsProcessing: (processing: boolean) => void;

  // Queue actions
  addToQueue: (reference: string) => void;
  removeFromQueue: (index: number) => void;
  clearQueue: () => void;
  advanceQueue: () => string | null;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  getQueuePosition: () => { current: number; total: number } | null;

  // WC order actions
  setOrderSource: (source: 'manual' | 'wc-order') => void;
  // F3 S1R-b FR3 (FD2-1): `keep` is the page's REBUILD only (the location
  // rebuild and the after-mapping refetch, when the deduction read answered
  // unknown and the order's deduction refuses it). The cart, its skipped lines
  // and every other stamp are built from the fresh order as always; the
  // selection's `deduction` and `builtFacts` are `keep`'s, unchanged, in place
  // of what `deduction` would give. The open never passes it.
  selectExternalOrder: (
    order: ExternalOrder,
    products: ProductWithQuantity[],
    locationId: number | null,
    deduction?: OrderDeduction,
    keep?: { deduction: OrderDeduction; builtFacts: BuiltOrderFacts | null }
  ) => void;
  clearExternalOrder: () => void;
  // FR2-1: bumps `selectionSeq` alone, so every order read in flight is stale.
  invalidateInFlightReads: () => void;
  // Facelift F3 S1 (plan M2-1): a store order's open begins. Bumps
  // `selectionSeq` (every read in flight is stale), puts the cart in store
  // mode, and returns the new generation the open's reads are scoped to. The
  // cart is NOT cleared: the build that lands replaces it.
  beginOpen: () => number;
  // Facelift F3 S1 FR1 (B1; SEC-2 = OC-4): the order's facts, re-read when the
  // completion dialog opens, stamped onto the selected order. Guarded by the
  // generation the read was issued under (`seq`) and the order's id: a stale
  // answer does nothing and returns false. It is NOT a new selection (the
  // generation stays) and it never rebuilds the cart. A fact left out keeps
  // its value (a failed read re-stamps only the unknown deduction). The
  // build's stamps (`builtLinesByProduct`, `builtFacts`) stay as built.
  restampOrderFacts: (
    seq: number,
    orderId: string,
    facts: { status?: string; nativeStatus?: string | null; deduction: OrderDeduction }
  ) => boolean;

  // Computed values
  getTotalItems: () => number;
  getTotalQuantity: () => number;
}

// Order deduction request
export interface DeductInventoryRequest {
  orderReference: string;
  items: {
    productId: number;
    quantity: number;
  }[];
  notes?: string;
}

// Order deduction response
export interface DeductInventoryResponse {
  success: boolean;
  transactionId: string;
  itemsProcessed: number;
  message?: string;
}

// Quantity picker options
export const QUICK_QUANTITIES = [1, 2, 3, 4, 5] as const;
export type QuickQuantity = typeof QUICK_QUANTITIES[number];