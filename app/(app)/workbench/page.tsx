"use client";

import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useWorkbench } from "@/hooks/use-workbench";
import { useInventoryProducts } from "@/hooks/use-inventory-products";
import { invalidateInventoryCaches } from "@/hooks/use-inventory-mutations";
import { useIsMobile } from "@/hooks/use-is-mobile";
import { groupProductsByBaseName } from "@/lib/product-utils";
import { ProductTile } from "@/components/workbench/product-tile";
import { QuantityPicker } from "@/components/workbench/quantity-picker";
import { OrderList, orderGates } from "@/components/workbench/order-list";
import { OrderQueue } from "@/components/workbench/order-queue";
import {
  CompleteOrderDialog,
  type CompletionBatchIds,
  type DeductionDetail,
  type FulfilledForUndo,
} from "@/components/workbench/complete-order-dialog";
import {
  MoveBatchDialog,
  MOVE_ORDER_LEG_SENTENCE,
  type MoveResponse,
  type MoveTarget,
} from "@/components/workbench/move-batch-dialog";
import { ToPackList } from "@/components/workbench/to-pack-list";
import { SESSION_ENDED_SENTENCE } from "@/hooks/use-workbench-queue";
import { ORDER_NOT_AVAILABLE_SENTENCE } from "@/lib/workbench/to-pack-copy";
import { noLocationSentence } from "@/lib/locations/no-location-sentence";
import { UnmappedItemsAlert } from "@/components/workbench/unmapped-items-alert";
import { FloatingCartButton } from "@/components/workbench/floating-cart-button";
import { MobileCartSheet } from "@/components/workbench/mobile-cart-sheet";
import { MobileFilterSheet, StockFilter } from "@/components/products/mobile-filter-sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SearchInput } from "@/components/ui/search-input";
import { Checkbox } from "@/components/ui/checkbox";
import { ProductWithQuantity } from "@/types/product";
import type { OrderItem, SelectedExternalOrder } from "@/types/workbench";
import { isQueueOrderReply } from "@/types/workbench-queue";
import { UNKNOWN_DEDUCTION, type OrderDeduction } from "@/lib/reconciliation/order-deduction-state";
import { RotateCcw, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { useLocation } from "@/contexts/location-context";
import { apiErrorMessage } from "@/lib/api-error";
import { useCSRF, withCSRFHeaders } from "@/hooks/use-csrf";
import { cn } from "@/lib/utils";
import { getJSON, setJSON } from "@/lib/safe-storage";
import { PageHeader } from "@/components/layout/page-header";
import { effectiveLowStockThreshold, isLowStock } from "@/lib/stock-threshold";
import { useLowStockDefault } from "@/hooks/use-low-stock-default";
import {
  MOVE_UNANSWERED_SENTENCE,
  isMoveRefusal,
  isTimeoutAbort,
  moveAbortSignal,
  moveUnanswered,
  type MoveUnanswered,
  timeoutSignal,
} from "@/lib/reconciliation/move-timeout";

/** CB2.5e.4 — the workbench's own warning; the clock, the sentence and the refusal rule are `lib/reconciliation/move-timeout.ts`'s (one owner — the seam check of P2-B2.5). */
const MOVE_UNANSWERED_WARNING =
  "The move's outcome is unknown — check the batch in Admin → Reconciliation";

/**
 * Facelift F3 S1 (plan M2-2; R2-5): THE ORDER READS' CLOCK. Each of the two
 * reads behind an open or a rebuild carries a timeout, so a read that hangs
 * cannot hold "Opening #N…" (and Complete) forever. This page never calls
 * `AbortSignal.timeout` itself: the guard is `lib/reconciliation/move-timeout.ts`'s
 * (pinned there), through its `timeoutSignal(ms)` at the reads' own 15 s. Where
 * `AbortSignal.timeout` is missing, that module's fallback clock keeps the
 * 15 s (F3 S1 FR1, OC-6) instead of failing before the read starts.
 */
function orderReadSignal(): AbortSignal | undefined {
  return timeoutSignal(ORDER_READ_TIMEOUT_MS);
}

/** Plan M2-2 / R2-5: both order reads give up after 15 s (orchestrator ruling D1). */
const ORDER_READ_TIMEOUT_MS = 15_000;

/**
 * Facelift F3 S1 (plan M3-4; R2-15; spec §4.1): the mode this device last
 * chose, `to-pack` or `manual`, under the house `getJSON`/`setJSON`. Anything
 * else stored there is ignored, and the default is To pack.
 */
const MODE_KEY = "workbench.mode";

// F3 S1R-b (plan R2-5, FV-1): `ORDER_NOT_AVAILABLE_SENTENCE` (a detail read
// answered 404: the order has left the caller's scope) lives in the To pack
// strings now, so the Order details panel reads the same spelling.

/**
 * VERBATIM (F3 S1 FR1, CR1-4): an open would silently replace a cart that is
 * not a store order's (lines added on To pack before any order was opened).
 * S3 replaces this refusal with a confirm.
 */
const CART_IN_THE_WAY_SENTENCE = "Clear or complete the cart before opening an order.";

/**
 * Facelift F3 S1 (plan M2-2; G1-3, R2-2): THE DEDUCTION READ,
 * `GET /api/workbench/queue?orderId=`. It never throws and never fails an open
 * or a rebuild: a refusal (a 503, a 429), a fetch that rejects, a body that
 * does not parse all answer null. Only the detail read decides whether the
 * order was opened.
 */
async function readOrderDeduction(orderId: string): Promise<unknown> {
  try {
    const res = await fetch(`/api/workbench/queue?orderId=${encodeURIComponent(orderId)}`, {
      cache: "no-store",
      signal: orderReadSignal(),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/**
 * What a build carries (plan M2-2; G1-3): the queue's deduction when the reply
 * is the order-mode shape for THIS order, else the unknown deduction. A failed
 * or malformed read fails closed, to an acknowledgement, never to "nothing
 * was deducted".
 */
function deductionFrom(reply: unknown, orderId: string): OrderDeduction {
  if (isQueueOrderReply(reply) && reply.order.id === orderId) {
    return { ...reply.order.deduction, elsewhereByProduct: reply.order.elsewhereByProduct };
  }
  return UNKNOWN_DEDUCTION("read-failed");
}

/**
 * F3 S1 FR1 (B1): the facts the gates read, from the same order-mode reply —
 * the statuses too, when the reply is this order's. A failed or malformed read
 * carries only the unknown deduction (the statuses stamped at the build stay,
 * and the "couldn't check" acknowledgement appears).
 */
function orderFactsFrom(
  reply: unknown,
  orderId: string
): { status?: string; nativeStatus?: string | null; deduction: OrderDeduction } {
  const deduction = deductionFrom(reply, orderId);
  if (isQueueOrderReply(reply) && reply.order.id === orderId) {
    return { status: reply.order.internalStatus, nativeStatus: reply.order.nativeStatus, deduction };
  }
  return { deduction };
}

/**
 * F3 S1R-b FR3 (FD2-1): the refusal the order's DEDUCTION carries (fully
 * taken out, or changed since open), read through `orderGates` with the
 * status set aside (an absent status gates nothing, so only those two can
 * remain). A cancellation is not the deduction's: a rebuild's detail read
 * stamps the status afresh, so it neither needs nor gets the rebuild's keep.
 */
function deductionRefusal(order: SelectedExternalOrder): string | null {
  return orderGates({ ...order, status: undefined }).refusal;
}

/**
 * A cart line added by hand: the fulfil leg does not carry it (no
 * `fulfillmentItemId`; the completion dialog's split). A rebuild from the
 * order replaces the cart, so these lines go (the location rebuild's toast
 * and the undo rebuild's, Undo fulfilment M3).
 */
const isHandAdded = (item: OrderItem): boolean => !item.fulfillmentItemId;

/**
 * F0-1 (e), FR1-1 (b), F1-10: the selected store order awaits its LOCATION
 * REBUILD — its cart was built at another location, or at none. One rule for
 * the page's `rebuildPending` and for the undo's stand-down, which reads it
 * live (Undo fulfilment FR4-1, the coordinator's ruling on residual 1).
 */
const needsLocationRebuild = (order: SelectedExternalOrder | null, locationId: number | null): boolean =>
  order !== null && (order.builtAtLocationId !== locationId || order.builtAtLocationId === null);

/** Undo fulfilment M3 (plan "Copy", "Workbench rebuild"; approved by Kris 2026-12-07). VERBATIM. */
const CART_REBUILT_SENTENCE = "The cart was rebuilt from the order.";
const removedFromCart = (names: readonly string[]) => `Removed from the cart: ${names.join(", ")}.`;

/**
 * The product rows' order. The products hook keys its read by it
 * (`["inventory-products", locationId, sortBy, sortOrder]`, the exact key its
 * own `refetch` reads), so the undo rebuild reads the rows that refetch
 * brought from the SAME key (Undo fulfilment FR3-7 (b)).
 */
const PRODUCTS_SORT = { sortBy: "baseNameNumeric", sortOrder: "asc" } as const;

export default function WorkbenchPage() {
  const [selectedProduct, setSelectedProduct] = useState<ProductWithQuantity | null>(null);
  const [showCompleteDialog, setShowCompleteDialog] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [showInStockOnly, setShowInStockOnly] = useState(false);
  const [showLowStockOnly, setShowLowStockOnly] = useState(false);
  const [showOutOfStockOnly, setShowOutOfStockOnly] = useState(false);
  const [stockFilter, setStockFilter] = useState<StockFilter>("all");
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [isScrolled, setIsScrolled] = useState(false);
  /**
   * THE WRONG-LOCATION MOVE (reconciliation Part 2, pack CB2c.4). PAGE state,
   * never the toast's: the sonner node unmounts at 10 s and would take the
   * dialog with it, mid-decision.
   */
  const [moveTarget, setMoveTarget] = useState<MoveTarget | null>(null);
  /**
   * THE COMPLETION TOAST'S OWN CLOCK (F15). Dismissal was never the only way to
   * lose the Undo: the toast behind the dialog kept running its 10 s, so a slow
   * decision or a late refusal destroyed it just as surely. This holds the
   * CURRENT completion's re-issue closure — sonner updates a toast re-issued
   * under its own id — so the move can stop that clock while the dialog is open
   * and hand a fresh 10 s back when the decision goes the other way. Null once
   * the move has succeeded: a dismissed Undo is never resurrected.
   */
  const reissueUndoToastRef = useRef<((duration: number) => void) | null>(null);
  /**
   * THE ID THE COMPLETION TOAST IS LIVE UNDER (F25). The re-issue closure can
   * only re-raise it; the unmount cleanup has to DISMISS it, and sonner needs
   * the id for that. Null whenever there is nothing on screen to dismiss.
   */
  const liveUndoToastIdRef = useRef<string | null>(null);
  /**
   * `moveTarget`, readable from an unmount cleanup (F25). A cleanup registered
   * with an empty dep list closes over the FIRST render's state, so the dialog's
   * openness is mirrored here rather than read from the closure.
   */
  const moveTargetRef = useRef<MoveTarget | null>(null);

  // `selectedLocation` rides beside the id (R7-14): the toast names the LEDGER
  // location the completion deducted at, and a name read inside a callback would
  // be read from a render this callback no longer belongs to.
  const {
    selectedLocationId,
    selectedLocation,
    locations,
    isLoading: locationsLoading,
    loadFailed: locationsLoadFailed,
  } = useLocation();
  /**
   * Facelift F1-9 / F1-15 (F0 FD2-3): with no location selected, the list's
   * state says why — still loading, failed, none configured, or none chosen
   * (`noLocationSentence`, the location chip's own states).
   */
  const locationList = {
    isLoading: locationsLoading,
    loadFailed: locationsLoadFailed,
    count: locations.length,
  };
  const { token: csrfToken } = useCSRF();
  const lowStockDefault = useLowStockDefault();
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const {
    data: productsData,
    isLoading: loading,
    isPlaceholderData,
    isSuccess: productsLoaded,
    isFetching: productsFetching,
    isError: productsError,
    refetch: refetchProducts,
  } = useInventoryProducts({
    locationId: selectedLocationId,
    ...PRODUCTS_SORT,
  });
  const products = useMemo(() => productsData ?? [], [productsData]);
  /**
   * Facelift F0-1 (e), OC1-1, and FR1-1 (b)/(e): "in stock here" must mean the
   * location the stock will leave from. Stock has ARRIVED only when this
   * location's own rows are here and no read of them is in flight — never the
   * PREVIOUS location's rows shown as placeholder data, and never a cached
   * location's rows while they are being re-read. Until then a store order is
   * neither selected nor rebuilt.
   */
  const stockArrived = productsLoaded && !isPlaceholderData && !productsFetching;
  /**
   * FR1-1 (c), as ruled on REV 5 interpretation 5: the read ENDED in error and
   * nothing is in flight — with or without cached rows. Stock will not arrive,
   * so a pending rebuild clears the order rather than leave "Updating this
   * order…" standing over no read at all.
   *
   * FR2-5: the order rows read the same fact. A read that errored and is being
   * read AGAIN is loading, not failed — its rows say "Loading stock…" until the
   * re-read answers.
   */
  const stockFailed = productsError && !productsFetching;
  /**
   * The location the rows in `products` belong to — null while they are the
   * previous location's placeholder or there are none. A build stamps THIS,
   * never a location whose stock it did not read (FR1-1 (a)).
   */
  const rowsLocationId =
    productsData !== undefined && !isPlaceholderData ? selectedLocationId : null;

  const {
    orderItems,
    orderReference,
    setOrderReference,
    addItem,
    clearOrder,
    getTotalItems,
    getTotalQuantity,
    advanceQueue,
    getQueuePosition,
    orderSource,
    setOrderSource,
    selectedExternalOrder,
    unmappedExternalItems,
    selectExternalOrder,
    clearExternalOrder,
    selectionSeq,
    invalidateInFlightReads,
    beginOpen,
    restampOrderFacts,
  } = useWorkbench();

  const isWCOrder = !!selectedExternalOrder;

  /**
   * Facelift F3 S1 (plan M3-4; R2-15; spec §4.1): THE MODE ON MOUNT. Work the
   * store already holds wins — a selected order, a cart, a typed reference or a
   * queue of them stays in the mode it was made in, because the store outlives
   * this page. Only an empty workbench takes the mode this device saved, To
   * pack by default; `setOrderSource` has nothing to clear in that state.
   *
   * A layout effect, and the tabs render only once it has run (`modeReady`):
   * neither the server's HTML nor the first paint can show a Manual selection
   * the saved mode is about to replace.
   */
  const [modeReady, setModeReady] = useState(false);
  useLayoutEffect(() => {
    const state = useWorkbench.getState();
    const holdsWork =
      state.selectedExternalOrder !== null ||
      state.orderItems.length > 0 ||
      state.orderReference.trim() !== "" ||
      state.orderQueue.length > 0;
    if (!holdsWork) {
      const saved = getJSON<unknown>(MODE_KEY, null);
      const mode = saved === "manual" ? "manual" : "wc-order";
      if (state.orderSource !== mode) state.setOrderSource(mode);
    }
    setModeReady(true);
  }, []);

  /**
   * Facelift F0 FR2-1 (Q/A B1): an order read issued by THIS page instance is
   * dead once the instance unmounts. The store — and the order in it — outlives
   * the page, so a late answer to a read from a page the operator has left must
   * not clear or replace what the next instance of the page shows.
   */
  const pageAliveRef = useRef(true);
  useEffect(() => {
    pageAliveRef.current = true;
    return () => {
      pageAliveRef.current = false;
    };
  }, []);

  // Handle scroll for collapsing search bar on mobile
  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 50);
    };
    window.addEventListener("scroll", handleScroll);
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  // The dialog's openness, mirrored into a ref for the unmount cleanup below.
  useEffect(() => {
    moveTargetRef.current = moveTarget;
  }, [moveTarget]);

  /**
   * THE COMPLETION TOAST DOES NOT OUTLIVE THIS PAGE (F25).
   *
   * Opening the move dialog re-issues the toast with `duration: Infinity`, and
   * sonner's provider lives in the app shell — so navigating away mid-decision
   * left an Undo on screen forever, wired to callbacks belonging to a tree React
   * had already thrown away. On unmount the live toast goes with the page, and
   * the re-issue closure is nulled so nothing can bring it back.
   *
   * Snapshot the refs into locals: the cleanup must close over stable values
   * (react-hooks/exhaustive-deps).
   */
  useEffect(() => {
    const liveId = liveUndoToastIdRef;
    const reissue = reissueUndoToastRef;
    const target = moveTargetRef;
    return () => {
      if (liveId.current !== null && (target.current !== null || reissue.current !== null)) {
        toast.dismiss(liveId.current);
      }
      reissue.current = null;
      liveId.current = null;
    };
  }, []);

  /**
   * THE UNDO (reconciliation Part 2, pack CB2b.3; spec §2.5).
   *
   * A completion is up to TWO movements, so an undo is up to two calls — and
   * from B2b each of them NAMES what it is undoing:
   *
   *   THE MANUAL LEG is ONE reverse of the batch deduct-simple wrote. It used to
   *   be N positive adjusts that named nothing: no link to the batch, no bound on
   *   restoring the same units twice, and a report that read them as fresh
   *   corrections. The batch id has been threaded here since B1 for exactly this.
   *
   *   THE WC LEG stays unfulfill — the line-level `fulfilledQty` bookkeeping
   *   lives there — but its body is built from `fulfilledForUndo`, i.e. from the
   *   fulfil envelope's own `results.fulfilled`, never from the cart. What was
   *   asked for and what moved are different numbers whenever a line was clamped
   *   or skipped, and restoring the asked number takes units out of somebody
   *   else's fulfilment.
   *
   * TWO TOASTS, never one joined sentence: the legs count different things
   * (units restored vs order lines put back), they are independent requests, and
   * a refusal on one must not swallow the other's answer.
   */
  const handleUndoDeduction = useCallback(
    async (
      items: DeductionDetail[],
      orderRef: string,
      batchIds: CompletionBatchIds,
      opts: { fulfilledForUndo: FulfilledForUndo[]; externalOrderId?: string }
    ) => {
      if (!csrfToken) {
        toast.error("Session expired. Cannot undo.");
        return;
      }

      const { fulfilledForUndo, externalOrderId } = opts;
      const wcItems = items.filter((item) => item.fulfillmentItemId);
      const manualItems = items.filter((item) => !item.fulfillmentItemId);

      let movedStock = false;
      /**
       * F23 (QA-1): a 200 the page cannot READ is still a 200. The reverse route
       * only answers one once the restoration is committed, so stock HAS moved —
       * it is the SIZE that is unknown. Nothing is claimed in a toast on this
       * evidence, but the caches are told, because a stale /inventory beside a
       * moved ledger would be the second untruth.
       */
      let stockMayHaveMoved = false;

      /** Pack REV-22 F7: the SERVER's sentence, or the old fallback. */
      const refusalSentence = (body: unknown): string => {
        const detail = apiErrorMessage(body, "");
        return detail
          ? `Some items could not be restored: ${detail}`
          : "Some items could not be restored. Check inventory manually.";
      };

      const manualLeg = async () => {
        if (batchIds.deductSimpleBatchId === null) {
          // S-B5's contract makes this impossible when there ARE manual lines:
          // the leg that wrote them minted the id this undo needs. It gets its
          // OWN sentence — the QB-4 copy states a reason ("already reversed or
          // changed by someone else") that is false here.
          if (manualItems.length > 0) {
            console.error(
              `Undo: order ${orderRef} has ${manualItems.length} manual line(s) but the completion named no deduct-simple batch`
            );
            toast.error(
              `Order ${orderRef} could not be undone: the completion did not name the batch it wrote. Adjust inventory manually.`,
              { id: `undo-manual-${orderRef}` }
            );
          }
          return;
        }

        try {
          const response = await fetch(
            `/api/inventory/batches/${batchIds.deductSimpleBatchId}/reverse`,
            {
              method: "POST",
              headers: withCSRFHeaders({}, csrfToken),
            }
          );
          const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;

          if (response.ok) {
            // F23 (QA-1), the move dialog's F20 shape: a body with no numeric
            // `restoredUnits` is a restoration whose size this page cannot
            // state. `0 units restored` would be a number about the ledger it
            // cannot stand behind — and a SUCCESS toast on top of it.
            if (typeof body.restoredUnits !== "number" || !Number.isFinite(body.restoredUnits)) {
              stockMayHaveMoved = true;
              console.warn(
                `Undo: order ${orderRef} — the reverse answered 200 without a numeric restoredUnits, so the units restored cannot be stated`
              );
              toast.warning(
                `Order ${orderRef}: the reverse answered without a number — check the ledger`,
                { id: `undo-manual-${orderRef}` }
              );
              return;
            }
            movedStock = true;
            const units = body.restoredUnits;
            toast.success(
              `Undone for order ${orderRef}: ${units} unit${units !== 1 ? "s" : ""} restored`,
              { id: `undo-manual-${orderRef}` }
            );
            return;
          }

          if (body.code === "ALREADY_REVERSED") {
            // The QB-4 class: nothing moved, and the server's own numbers say
            // why. A success toast here would claim a restoration that the
            // ledger already accounted for.
            const previouslyRestored =
              typeof body.previouslyRestored === "number" ? body.previouslyRestored : null;
            const totalUnits = typeof body.totalUnits === "number" ? body.totalUnits : null;
            if (previouslyRestored === null || totalUnits === null) {
              // F24 (QA-2): `0 of 0` is a PAIR of numbers this page invented —
              // and it reads as "nothing was ever put back", which is the one
              // thing an ALREADY_REVERSED refusal disproves. The F7 rule stands
              // in for the composed line: the server's own sentence, verbatim.
              toast.warning(
                apiErrorMessage(
                  body,
                  `Order ${orderRef} was already reversed — check the ledger for what was put back.`
                ),
                { id: `undo-manual-${orderRef}` }
              );
              return;
            }
            toast.warning(
              `Order ${orderRef} was already reversed — ${previouslyRestored} of ${totalUnits} units were put back earlier.`,
              { id: `undo-manual-${orderRef}` }
            );
            return;
          }

          toast.error(refusalSentence(body), { id: `undo-manual-${orderRef}` });
        } catch (err) {
          console.error("Undo reverse error:", err);
          toast.error("Failed to undo deduction. Please adjust inventory manually.", {
            id: `undo-manual-${orderRef}`,
          });
        }
      };

      const wcLeg = async () => {
        if (!externalOrderId || wcItems.length === 0) return;

        // The lines the fulfil envelope never named. They are NOT completed from
        // the cart (FD1-3's tolerated skew is retired from this path on purpose)
        // — they are left out of the body and said out loud.
        const named = new Set(fulfilledForUndo.map((entry) => entry.itemId));
        const omitted = wcItems.filter(
          (item) => !item.fulfillmentItemId || !named.has(item.fulfillmentItemId)
        ).length;
        const omittedSentence =
          omitted > 0
            ? ` ${omitted} line(s) were not restored — the fulfil response never named them.`
            : "";

        if (fulfilledForUndo.length === 0) {
          // `UnfulfillRequestSchema.items` is `.min(1)`, so there is no request
          // to make — and the operator is told the reason rather than shown a
          // 400 the page provoked.
          console.error(
            `Undo: order ${orderRef} has ${wcItems.length} WC line(s) but the fulfil response named none of them`
          );
          toast.warning(
            `Nothing was restored for order ${orderRef} — the fulfil response never named the lines it deducted.`,
            { id: `undo-wc-${orderRef}` }
          );
          return;
        }

        try {
          const response = await fetch(`/api/orders/${externalOrderId}/unfulfill`, {
            method: "POST",
            headers: withCSRFHeaders({ "Content-Type": "application/json" }, csrfToken),
            body: JSON.stringify({ items: fulfilledForUndo }),
          });
          const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;

          if (!response.ok) {
            toast.error(refusalSentence(body), { id: `undo-wc-${orderRef}` });
            return;
          }

          // QB-4 (truthful data): a 200 can carry `restored: []` — every line hit
          // a pass-1 guard. Read what actually moved and say that.
          const restored = Array.isArray(body.restored) ? body.restored.length : 0;
          if (restored === 0) {
            toast.warning(
              `Nothing was restored for order ${orderRef} — the items were already reversed or changed by someone else.${omittedSentence}`,
              { id: `undo-wc-${orderRef}` }
            );
            return;
          }

          movedStock = true;
          toast.success(
            `Order ${orderRef}: ${restored} order line${restored !== 1 ? "s" : ""} put back.${omittedSentence}`,
            { id: `undo-wc-${orderRef}` }
          );
        } catch (err) {
          console.error("Undo unfulfill error:", err);
          toast.error("Failed to undo deduction. Please adjust inventory manually.", {
            id: `undo-wc-${orderRef}`,
          });
        }
      };

      // INDEPENDENT: a refusal on one leg never stops the other from answering.
      await Promise.all([manualLeg(), wcLeg()]);

      if (movedStock || stockMayHaveMoved) {
        // Stock moved through raw fetch, so the react-query caches every other
        // page reads (/inventory, dashboard, journal) have to be told. F23: a
        // 200 whose number could not be read counts here — the books moved even
        // though the toast could not say by how much.
        invalidateInventoryCaches(queryClient);
      }
    },
    [csrfToken, queryClient]
  );

  const showUndoToast = useCallback(
    (
      orderRef: string,
      items: DeductionDetail[],
      batchIds: CompletionBatchIds,
      opts: { fulfilledForUndo: FulfilledForUndo[]; externalOrderId?: string }
    ) => {
      const message = opts.externalOrderId
        ? `Order ${orderRef} fulfilled.`
        : `Order ${orderRef} completed.`;

      // The MANUAL leg's ASKED units (pack CB2c.4). Labelled as asked in the
      // dialog's consequence line and never presented as the server's figure —
      // the 200's `pairs` are what the result line prints.
      const manualUnits = items
        .filter((item) => !item.fulfillmentItemId)
        .reduce((total, item) => total + item.quantity, 0);

      // OC-1: a control whose only outcome is a dead dialog is not offered. A
      // WC-only cart wrote no movable batch, so the toast says where THAT repair
      // lives instead.
      const canMove = selectedLocationId !== null && batchIds.deductSimpleBatchId !== null;
      const orderLegOnly =
        batchIds.deductSimpleBatchId === null && batchIds.fulfilBatchId !== null;

      // ONE body, issued under ONE id, with the clock as its only variable
      // (F15). Sonner treats a re-issue under a live id as an update.
      const issue = (duration: number) => {
        toast(
          <div className="flex w-full flex-col gap-2">
            <div className="flex items-center justify-between w-full gap-3">
              <span className="text-sm">
                <span className="font-mono font-medium">{message}</span>
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-md bg-foreground text-background px-3 py-1.5 text-xs font-medium hover:bg-foreground/90 transition-colors shrink-0"
                  onClick={() => {
                    toast.dismiss(`undo-${orderRef}`);
                    handleUndoDeduction(items, orderRef, batchIds, opts);
                  }}
                >
                  <Undo2 className="h-3 w-3" />
                  Undo
                </button>
                {canMove && (
                  <button
                    type="button"
                    data-testid={`wrong-location-${orderRef}`}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted transition-colors shrink-0"
                    onClick={() => {
                      // NOTHING but page state (F1/OC-1). Dismissing the completion
                      // toast here destroyed the Undo for anyone who then cancelled
                      // or was refused — the toast is the only place the Undo
                      // lives. The dismissal waits for the move to RESOLVE
                      // (`confirmMove`).
                      setMoveTarget({
                        batchIds,
                        ledgerLocationId: selectedLocationId as number,
                        ledgerLocationName:
                          selectedLocation?.name ?? `Location ${selectedLocationId}`,
                        units: manualUnits,
                        orderRef,
                        // The workbench's ref IS the order's (F13).
                        refKind: "order",
                        caller: "workbench",
                      });
                      // F15: and the toast STOPS COUNTING while the decision is
                      // being made. Behind the dialog it was still running its
                      // 10 s, so a slow decision lost the Undo anyway.
                      issue(Infinity);
                    }}
                  >
                    Wrong location…
                  </button>
                )}
              </div>
            </div>
            {orderLegOnly && (
              <span
                className="text-xs text-muted-foreground"
                data-testid={`order-leg-only-${orderRef}`}
              >
                {MOVE_ORDER_LEG_SENTENCE}
              </span>
            )}
          </div>,
          {
            id: `undo-${orderRef}`,
            duration,
            dismissible: true,
          },
        );
      };

      // The re-issue closure for THIS completion (last one wins — the dialog is
      // modal at page level, so only one completion's decision is ever open),
      // and the id it is live under (F25).
      reissueUndoToastRef.current = issue;
      liveUndoToastIdRef.current = `undo-${orderRef}`;
      issue(10000);
    },
    [handleUndoDeduction, selectedLocationId, selectedLocation]
  );

  /**
   * THE WORKBENCH'S OWN MOVE CALLER (pack CB2c.4). A raw fetch with this page's
   * CSRF token, rejecting with the PARSED BODY — every refusal envelope carries
   * `{ error, code }`, which is exactly what the shared dialog reads, so this
   * caller and the drill-down's `useMoveBatch` reject identically.
   *
   * THREE DOORS (B25-FR1/F2). (1) The pre-fetch guards are REFUSALS: nothing
   * left the device, so the batch is provably where it was. (2) The fetch
   * REJECTED — a timeout, or a network that died with the request already out:
   * the outcome is unknown. (3) A response ARRIVED but is not ok: it is a
   * refusal ONLY when it parsed into the house `{ error, code }` envelope; an
   * ingress 502 whose body parses to `{}` tells us nothing about the batch.
   */
  const confirmMove = useCallback(
    async (physicalLocationId: number): Promise<MoveResponse> => {
      // Set by the unknown arm so the outer catch's re-arm does not undo it: the
      // envelope an unknown door throws is `{ error, code }` shaped (the dialog
      // reads one thing), so the SHAPE cannot tell the two classes apart.
      let outcomeIsUnknown = false;
      /**
       * THE OUTCOME-UNKNOWN ARM, shared by the two unknown doors. The move MAY
       * have committed (the server's own budget is 30 s), so re-arming the Undo
       * would offer to restore stock at a location the toast never named: the
       * toast goes instead, the caches every other page reads are told exactly
       * as on the success path (the seam check of P2-B2.5 — the hook's
       * `onSettled` already does this), and a warning says where to look.
       */
      const outcomeUnknown = () => {
        outcomeIsUnknown = true;
        if (moveTarget !== null) toast.dismiss(`undo-${moveTarget.orderRef}`);
        // F32/F25, as on the success path: the two refs describe ONE live
        // toast and it is no longer live, so nothing may re-issue or
        // re-dismiss it.
        if (moveTarget !== null && liveUndoToastIdRef.current === `undo-${moveTarget.orderRef}`) {
          reissueUndoToastRef.current = null;
          liveUndoToastIdRef.current = null;
        }
        invalidateInventoryCaches(queryClient);
        toast.warning(MOVE_UNANSWERED_WARNING);
      };

      try {
        const batchId = moveTarget?.batchIds.deductSimpleBatchId;
        if (!batchId) {
          throw { error: "This completion did not name a batch to move.", code: "NO_BATCH" };
        }
        if (!csrfToken) {
          throw { error: "Session expired. Cannot move this batch.", code: "CSRF_MISSING" };
        }

        let response: Response;
        try {
          response = await fetch(`/api/inventory/batches/${batchId}/move`, {
            method: "POST",
            headers: withCSRFHeaders({ "Content-Type": "application/json" }, csrfToken),
            body: JSON.stringify({ physicalLocationId }),
            // CB2.5e.4: the move holds row locks while it writes, and a caller
            // that waits forever leaves the operator on a spinner with no way
            // back. The server's transaction budget is 30 s (`STOCK_TX_OPTIONS`),
            // so 60 s is past every answer it can give. GUARDED — a browser
            // without `AbortSignal.timeout` still aborts at the module's 60 s,
            // through `timeoutSignal`'s `AbortController` fallback (that abort
            // is the module's own, named `TimeoutError`), rather than throwing
            // before the fetch.
            signal: moveAbortSignal(),
          });
        } catch (err) {
          // Door 2: the request went out and nothing came back.
          outcomeUnknown();
          throw moveUnanswered(err);
        }

        const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        if (!response.ok) {
          // Door 3: only the house envelope is an answer.
          if (isMoveRefusal(body)) throw body;
          outcomeUnknown();
          // Typed against the module's own envelope so the frozen sentence and
          // the two legal codes are the COMPILER's business, not a literal's.
          const unanswered: MoveUnanswered = {
            error: MOVE_UNANSWERED_SENTENCE,
            code: "UNANSWERED",
          };
          throw unanswered;
        }

        // Stock moved through a raw fetch, so the react-query caches every other
        // page reads have to be told.
        invalidateInventoryCaches(queryClient);
        // F1: NOW the completion toast goes. The decision is made and the books
        // have moved, so the Undo behind the dialog no longer describes anything
        // the operator would want to click. F15: and nothing may re-issue it
        // afterwards — the closure goes with it.
        if (moveTarget !== null) toast.dismiss(`undo-${moveTarget.orderRef}`);
        // F32 (codex CX-4): the two refs describe ONE live toast, by id. They
        // are cleared only when that toast is the one this move belongs to — a
        // later completion's toast keeps its re-issue closure and its unmount
        // dismissal (the dialog is modal and holds its target while a request
        // is in flight, so this is a belt).
        if (moveTarget !== null && liveUndoToastIdRef.current === `undo-${moveTarget.orderRef}`) {
          reissueUndoToastRef.current = null;
          // F25: nothing is live under that id any more, so the unmount cleanup
          // has nothing left to dismiss.
          liveUndoToastIdRef.current = null;
        }
        return body as unknown as MoveResponse;
      } catch (err) {
        // F15 (amended B25-FR1/F2): a REFUSAL leaves the batch exactly where it
        // was, so the Undo is still the right thing to click — with a fresh 10 s
        // to click it in, because the decision is over. A dead network or a
        // code-less failure does NOT tell us that, so those doors have already
        // taken the unknown arm above and only pass through here. F32: only this
        // move's own toast gets its clock back.
        if (
          !outcomeIsUnknown &&
          moveTarget !== null &&
          liveUndoToastIdRef.current === `undo-${moveTarget.orderRef}`
        ) {
          reissueUndoToastRef.current?.(10000);
        }
        throw err;
      }
    },
    [moveTarget, csrfToken, queryClient]
  );

  // Sync stock filter with checkboxes
  useEffect(() => {
    if (showInStockOnly) {
      setStockFilter("in-stock");
    } else if (showLowStockOnly) {
      setStockFilter("low-stock");
    } else if (showOutOfStockOnly) {
      setStockFilter("out-of-stock");
    } else {
      setStockFilter("all");
    }
  }, [showInStockOnly, showLowStockOnly, showOutOfStockOnly]);

  /**
   * What a build reads when an order read RESOLVES (FR1-1 (f)): the rows on
   * screen then, and the location they belong to. Never the rows captured when
   * the read went out — the location may have changed while it was in flight.
   */
  const stockForBuildRef = useRef<{ products: ProductWithQuantity[]; locationId: number | null }>({
    products,
    locationId: rowsLocationId,
  });
  useEffect(() => {
    stockForBuildRef.current = { products, locationId: rowsLocationId };
  }, [products, rowsLocationId]);
  /**
   * Undo fulfilment FR4-1 (UF-FD3-1 = UF-QA-1): the selected location NOW, for
   * the undo's rebuild, which resumes after an await and must not act for a
   * location the operator has left. Written each render.
   */
  const selectedLocationIdRef = useRef(selectedLocationId);
  selectedLocationIdRef.current = selectedLocationId;
  /** FR1-1 (f): the latest order read; an older one that resolves later is stale. */
  const orderReadSeqRef = useRef(0);

  // P1-9: After a user maps an unmapped item inline, refetch the external
  // order and re-select it so the cart picks up the newly mapped item. Mapping
  // links an EXISTING product, so the current `products` snapshot is sufficient
  // — we only need fresh order data to pick up the new productLink.
  // F0-1 (e): it also rebuilds the order after a location change, so it answers
  // whether the order was actually rebuilt. Its failure toasts speak about
  // MAPPING, so that caller passes `quiet` and words its own failure.
  //
  // FR1-1 (f), LATEST WINS, for both callers: a read that is no longer the
  // latest answers "stale" and does NOTHING — no select, no clear, no toast.
  //
  // FR2-1: and staleness is scoped to the SELECTION, not the order id. The read
  // captures the store's `selectionSeq` when it goes out; any selection change
  // since (cleared, another order picked — or the SAME order picked again —,
  // switched to Manual, the queue advanced, `invalidateInFlightReads`) makes it
  // stale, and so does the unmount of the page instance that issued it. An id
  // check let a late answer replace a re-selection of the same order: put back
  // a quantity the packer lowered, or clear a cart just built here.
  //
  // Facelift F3 S1 (plan M2-2; G1-3, R2-2): the order's deduction is read
  // beside it, exactly as the open reads it, and every build carries it. That
  // read can only ever make the build carry the unknown deduction: it never
  // makes this answer false, so a 503 or a 429 from the queue never clears a
  // cart. Only the detail read decides.
  //
  // F3 S1R-b FR3 (FD2-1; FR2's rule, extended to the rebuild): A REBUILD
  // NEVER REMOVES A REFUSAL IT CANNOT DISPROVE. When the deduction read gives
  // the unknown deduction (it failed, or the server could not work it out)
  // and the order selected NOW is this one and its deduction refuses it
  // (fully taken out, or changed since open; `deductionRefusal`), the cart is
  // rebuilt as always but the order keeps its current `deduction` and
  // `builtFacts` (`selectExternalOrder`'s `keep`): `full` stays full, and
  // changed-since-open stays changed. A known deduction always builds as
  // today (a refusal can lift); an unrefused order still takes the unknown
  // deduction and its acknowledgement; the status is the detail read's, so a
  // cancellation needs no keep. The open (a new selection) never keeps.
  //
  // Undo fulfilment FR4-1 (UF-FD3-1): `stock`, when given, is what the build
  // reads instead of `stockForBuildRef` (the undo's rebuild passes the rows its
  // own products read returned). The shared ref is never written for one
  // caller: a build from rows of a location the operator has since left would
  // leave every later build reading them. Without it, as every other caller
  // calls, the build reads the ref as before.
  const refetchExternalOrder = useCallback(
    async ({
      quiet = false,
      stock: stockOverride,
    }: {
      quiet?: boolean;
      stock?: { products: ProductWithQuantity[]; locationId: number | null };
    } = {}): Promise<boolean | "stale"> => {
      const orderId = selectedExternalOrder?.id;
      if (!orderId) return false;
      const seq = ++orderReadSeqRef.current;
      const issuedAtSelection = useWorkbench.getState().selectionSeq;
      const isStale = () =>
        !pageAliveRef.current ||
        seq !== orderReadSeqRef.current ||
        useWorkbench.getState().selectionSeq !== issuedAtSelection;
      try {
        const deductionRead = readOrderDeduction(orderId);
        const res = await fetch(`/api/orders/external/${orderId}`, {
          cache: "no-store",
          signal: orderReadSignal(),
        });
        const deductionReply = await deductionRead;
        if (isStale()) return "stale";
        if (!res.ok) {
          if (!quiet) toast.error("Could not refresh order after mapping. Please reselect.");
          return false;
        }
        const freshOrder = await res.json();
        if (isStale()) return "stale";
        const stock = stockOverride ?? stockForBuildRef.current;
        const deduction = deductionFrom(deductionReply, orderId);
        // FR3 (FD2-1): an unknown answer cannot disprove the deduction's refusal.
        const current = useWorkbench.getState().selectedExternalOrder;
        const keep =
          deduction.state === "unknown" &&
          current?.id === orderId &&
          current.deduction !== undefined &&
          deductionRefusal(current) !== null
            ? { deduction: current.deduction, builtFacts: current.builtFacts }
            : undefined;
        selectExternalOrder(freshOrder, stock.products, stock.locationId, deduction, keep);
        return true;
      } catch (err) {
        if (isStale()) return "stale";
        console.error("Refetch external order error:", err);
        if (!quiet) toast.error("Could not refresh order after mapping.");
        return false;
      }
    },
    [selectedExternalOrder?.id, selectExternalOrder]
  );

  /**
   * Facelift F3 S1 (plan M2-2; G1-1 = G2s-1 = OC-1): THE OPEN IN FLIGHT,
   * page-local and scoped to the selection it began. `opening` names the order
   * and the generation `beginOpen` returned; it is LIVE only while that is
   * still the store's generation, so anything that moves the selection (a
   * clear, the other tab, the build itself) ends it at once, whether or not its
   * reads ever answer. A dead page instance's open is not this instance's: a
   * remount starts with none.
   *
   * `openingRef` is the same open, written in the same synchronous run as
   * `beginOpen`. The store's generation and this page's state can commit in
   * different renders (a store update is a sync-lane render; a state update
   * outside a discrete event is not), so for one render the generation has
   * moved and `opening` is not yet set. The rebuild effect and the tap gate
   * also ask the ref, so that render can never read "not opening" and
   * re-issue the rebuild the open replaced (G1-2). Render reads the state only.
   *
   * `openError` is why the last open failed, for the line under its row (in the
   * list, plan M3-3) and its Retry.
   */
  const [opening, setOpening] = useState<{ orderId: string; orderNumber: string; seq: number } | null>(
    null
  );
  const openingLive = opening !== null && opening.seq === selectionSeq;
  const openingRef = useRef<{ seq: number } | null>(null);
  const openInFlightNow = useCallback(
    () => openingRef.current !== null && openingRef.current.seq === useWorkbench.getState().selectionSeq,
    []
  );
  const [openError, setOpenError] = useState<{
    orderId: string;
    orderNumber: string;
    message: string;
    canRetry?: boolean;
  } | null>(null);
  // F3 S1 FR2 (FD1-5): the cart refusal (CR1-4) says what to do first; once
  // the cart is empty it no longer holds, so it goes and the row opens on a tap.
  useEffect(() => {
    if (orderItems.length === 0) {
      setOpenError((error) => (error?.message === CART_IN_THE_WAY_SENTENCE ? null : error));
    }
  }, [orderItems.length]);

  /**
   * F0-1 (e), OC1-1, made a STATE by FR1-1 (b): THE REBUILD. A selected store
   * order's cart and its out-of-stock lines describe the stock of the location
   * that built them (`builtAtLocationId`). Whenever that is not the selected
   * location — after a switch on this page, or on mount, because the order
   * outlives the page in the store and the location can change on any page —
   * the order is rebuilt ONCE this location's stock has arrived, and the
   * operator is told, including that lines added by hand went with the old cart
   * (the rebuild replaces it). Complete waits meanwhile (FR1-1 (d)).
   *
   * A rebuild that FAILS, or a stock read that ends in error with nothing in
   * flight (cached rows or not), clears the order (orchestrator ruling on F0a;
   * FR1-1 (c) as ruled): a cart built from another location's stock must never
   * stand under this location's name.
   *
   * `rebuildInFlightRef` is the rebuild in flight — the location it is for and
   * the selection it was issued under — so a render while it is out never fires
   * a second one for the same location and selection. A read made stale by a
   * selection change holds nothing up (FR2-1).
   * `rebuildSeq` is that captured `selectionSeq`: Complete waits only while it
   * is still the current one (FR2-1) — a rebuild whose selection has moved on,
   * including a clear-and-reselect of the SAME order, holds nothing up.
   */
  // F1-10 (F0 FD2-4): a build that read no one location's rows (null) is not
  // built here either — even with no location selected (null/null).
  const rebuildPending = needsLocationRebuild(selectedExternalOrder, selectedLocationId);
  const rebuildInFlightRef = useRef<{ target: number | null; seq: number } | null>(null);
  const [rebuildSeq, setRebuildSeq] = useState<number | null>(null);
  const rebuildLive = rebuildSeq !== null && rebuildSeq === selectionSeq;
  /**
   * Undo fulfilment FR3-7 (a) (UF-UCR-7): the undo's rebuild holds the cart
   * the same way, through `orderUpdating`, scoped to the selection it began
   * under exactly as `rebuildSeq` is (the build itself, or any other
   * selection change, ends it). Its own state, not `rebuildSeq`: the
   * flip-back below reads a live `rebuildSeq` with nothing pending as a
   * location rebuild to cancel, and would make the undo's read stale.
   */
  const [undoRebuildSeq, setUndoRebuildSeq] = useState<number | null>(null);
  const undoRebuildLive = undoRebuildSeq !== null && undoRebuildSeq === selectionSeq;
  // F3 S1 (plan M2-2): an open in flight holds the cart and Complete as well.
  const orderUpdating = rebuildPending || rebuildLive || openingLive || undoRebuildLive;
  const locationName = selectedLocation?.name ?? "the selected location";
  /**
   * Facelift FR1-3 (GR-2 = OCR-6): with no location there is nothing to update
   * the order FOR — "Updating this order for the selected location…" would be
   * untrue. The notice, the sheet's notice and the picker's refusal say why
   * instead (the location ladder); Complete stays disabled.
   */
  const noLocationNotice =
    selectedLocationId === null
      ? noLocationSentence(locationList, "Choose a location to complete this order.")
      : null;
  const updatingSentence = noLocationNotice ?? `Updating this order for ${locationName}…`;
  // F3 S1 (plan M2-2; OC-1, G2s-16): while an open is in flight the notice
  // says which order, ahead of the updating sentence.
  const noticeSentence =
    opening !== null && openingLive ? `Opening #${opening.orderNumber}…` : updatingSentence;

  /**
   * FR2-1, the flip-back (FD1-1): the location went back to the one the cart
   * was built at while a rebuild was out. Nothing needs rebuilding any more, and
   * the read in flight — when it lands — would replace the cart the operator
   * now has (hand lines, lowered quantities) with no toast to say so. It is made
   * stale instead.
   */
  useEffect(() => {
    if (!rebuildPending && rebuildLive) invalidateInFlightReads();
  }, [rebuildPending, rebuildLive, invalidateInFlightReads]);

  useEffect(() => {
    // F3 S1 (plan M2-2; G1-2): an open in flight is the operator's newer
    // choice. The rebuild of the order it replaces yields to it, so a tap
    // during a rebuild never re-opens the old order; if the open fails, the
    // old order's rebuild resumes once it is no longer live.
    if (openingLive || openInFlightNow()) return;
    if (!rebuildPending || !selectedExternalOrder) return;
    const { orderNumber } = selectedExternalOrder;
    const failed = () => {
      clearExternalOrder();
      toast.error(
        `Location changed to ${locationName} — order ${orderNumber} couldn't be reloaded, so it was cleared. Select it again.`
      );
    };
    if (stockFailed) {
      failed();
      return;
    }
    if (!stockArrived) return;
    // The selection the read is issued under: `refetchExternalOrder` captures
    // the same value in this same synchronous run.
    const seq = useWorkbench.getState().selectionSeq;
    const inFlight = rebuildInFlightRef.current;
    if (inFlight !== null && inFlight.target === selectedLocationId && inFlight.seq === seq) return;
    const target = selectedLocationId;
    const mine = { target, seq };
    rebuildInFlightRef.current = mine;
    setRebuildSeq(seq);
    // Manual lines are the ones the fulfil leg does not carry (the dialog's split).
    const handAdded = orderItems.some(isHandAdded);
    void refetchExternalOrder({ quiet: true }).then((result) => {
      if (rebuildInFlightRef.current === mine) {
        rebuildInFlightRef.current = null;
        setRebuildSeq(null);
      }
      if (result === "stale") return;
      if (!result) {
        failed();
        return;
      }
      // The toast says "rebuilt with this location's stock": only when it was.
      // A build that read another location's rows (the location changed while
      // the order was in flight) is still pending, and its own rebuild speaks.
      if (useWorkbench.getState().selectedExternalOrder?.builtAtLocationId !== target) return;
      toast.info(
        `Location changed to ${locationName} — order ${orderNumber} was rebuilt with this location's stock.` +
          (handAdded ? " Items you added by hand were removed." : "")
      );
    });
  }, [
    openingLive,
    openInFlightNow,
    rebuildPending,
    rebuildSeq,
    selectionSeq,
    selectedExternalOrder,
    selectedLocationId,
    stockArrived,
    stockFailed,
    orderItems,
    locationName,
    refetchExternalOrder,
    clearExternalOrder,
  ]);

  // F0-1 (e), FR1-1 (e): the selection gate. The rows are disabled until this
  // location's stock has arrived; the page refuses as well, so no path builds an
  // order from the wrong rows.
  //
  // Facelift F3 S1 (plan M2-2; G1-1, G1-2, G1-3, R2-2, R2-5): THE OPEN. A tap
  // names the order; the page reads it (the detail read) and its deduction
  // (the queue's order mode) side by side, and builds once both have answered,
  // from the stock on screen THEN (`stockForBuildRef`), exactly as a rebuild
  // does. A second tap while one is live is refused. The open is scoped to the
  // generation `beginOpen` returned: once anything moves the selection, or the
  // page unmounts, its answers do nothing at all. Only the detail read can fail
  // an open; the deduction read only ever makes the build carry the unknown
  // deduction.
  const openExternalOrder = async (orderId: string, orderNumber: string) => {
    if (!stockArrived || openingLive || openInFlightNow()) return;
    // F3 S1 FR1 (CR1-4): a cart with lines and no store order is work the open
    // would replace without a word (the build replaces the cart). Refused, and
    // said under the row; S3 replaces this with a confirm.
    // FR2 (FD1-5): no Retry, since the same open is refused again until the
    // cart is empty; the refusal goes once it is (the effect beside
    // `openError`), or on a tab change.
    const before = useWorkbench.getState();
    if (before.orderItems.length > 0 && before.selectedExternalOrder === null) {
      setOpenError({ orderId, orderNumber, message: CART_IN_THE_WAY_SENTENCE, canRetry: false });
      return;
    }
    setOpenError(null);
    const seq = beginOpen();
    openingRef.current = { seq };
    setOpening({ orderId, orderNumber, seq });
    const isStale = () => !pageAliveRef.current || useWorkbench.getState().selectionSeq !== seq;
    try {
      const deductionRead = readOrderDeduction(orderId);
      const res = await fetch(`/api/orders/external/${orderId}`, {
        cache: "no-store",
        signal: orderReadSignal(),
      });
      const deductionReply = await deductionRead;
      if (isStale()) return;
      if (!res.ok) {
        // FR1 (OC-5): a 401 or a 403 is the session ending. Its own sentence,
        // and no Retry: nothing opens again until a new sign-in.
        const sessionEnded = res.status === 401 || res.status === 403;
        setOpenError({
          orderId,
          orderNumber,
          message: sessionEnded
            ? SESSION_ENDED_SENTENCE
            : res.status === 404
              ? ORDER_NOT_AVAILABLE_SENTENCE
              : `Couldn't open #${orderNumber}`,
          ...(sessionEnded ? { canRetry: false } : {}),
        });
        return;
      }
      const detail = await res.json();
      if (isStale()) return;
      const stock = stockForBuildRef.current;
      selectExternalOrder(detail, stock.products, stock.locationId, deductionFrom(deductionReply, orderId));
    } catch (err) {
      if (isStale()) return;
      setOpenError({
        orderId,
        orderNumber,
        message: isTimeoutAbort(err)
          ? `Couldn't open #${orderNumber}: it took too long`
          : `Couldn't open #${orderNumber}`,
      });
    } finally {
      // Only this open's own state, and only on a live page.
      if (openingRef.current?.seq === seq) openingRef.current = null;
      if (pageAliveRef.current) setOpening((o) => (o?.seq === seq ? null : o));
    }
  };

  // F3 S1: the open error belongs to the store-order tab it was raised on.
  // Plan M3-4: and every tab the operator picks is the mode this device keeps.
  const handleOrderSourceChange = (source: string) => {
    const next = source === "manual" ? "manual" : "wc-order";
    setOpenError(null);
    setOrderSource(next);
    setJSON(MODE_KEY, next === "manual" ? "manual" : "to-pack");
  };

  /**
   * F3 S1 (plan M3-3; R2-8): Retry the open that failed. The error and its
   * Retry sit under that order's row, in the list (M2 had them in the notice
   * slot).
   */
  const retryOpen = () => {
    if (openError !== null && openError.canRetry !== false) {
      void openExternalOrder(openError.orderId, openError.orderNumber);
    }
  };

  /**
   * F3 S1 FR1 (B1; SEC-2 = OC-4): THE FACTS, RE-READ AS THE DIALOG OPENS. The
   * gates read what the build stamped, and an order can be cancelled, or
   * deducted somewhere else, between the open and Complete. So opening the
   * completion dialog for a store order re-reads the order through the same
   * never-throwing queue read (15 s clock), and stamps its statuses and its
   * deduction onto the selection (`restampOrderFacts`: the same generation,
   * no rebuild). Until it answers the dialog says "Checking #N…" and Complete
   * waits. A failed or malformed read stamps the unknown deduction, so the
   * "couldn't check" acknowledgement appears; it never clears the cart. The
   * check is scoped to the generation it was issued under (a selection change
   * ends it and its answer does nothing), and only the latest check counts.
   *
   * FR3 (FD2-3): "checking" is DERIVED FROM POSITIVE EVIDENCE, not set when a
   * check goes out. `answeredSeq` is the generation the latest check's answer
   * (a re-stamp, or the unknown deduction a failed, thrown or timed-out read
   * stamps) was made for; issuing a check clears it. While the dialog is open
   * for a store order, Complete waits until that answer is for the store's
   * generation NOW. So the very commit that carries a new generation already
   * holds Complete, before the effect below has issued its re-check. The
   * read never throws and gives up at its 15 s clock (on a runtime with
   * neither `AbortSignal.timeout` nor `AbortController` it waits on the
   * browser's own clock), so an answer comes, and closing the dialog ends the
   * wait.
   *
   * F3 S1R-b (plan R2-2, REV 2.1 FV-2): the Order details panel re-checks the
   * same way, when it opens and on its Check again (the `ToPackList` prop
   * `onRecheckOrderFacts`, from both render sites). So the check is
   * observable: it returns a promise that resolves when its read settles
   * (whether or not its answer still counts) and never rejects, and the panel
   * holds Check again while it is in flight. Its side effects are this
   * check's: a failed read stamps the unknown deduction, a changed one turns
   * on the changed-since-open refusal.
   *
   * F3 S1R-b FR2 (QA-2; the orchestrator's ruling, amending R2-2): A FAILED
   * RE-CHECK NEVER REMOVES A REFUSAL IT CANNOT DISPROVE. When the read gives
   * no usable reply for this order (it would stamp the unknown `read-failed`
   * deduction) and the order selected NOW (the store's, at answer time) is
   * this one and `orderGates` refuses it (cancelled, fully taken out, or
   * changed since open), nothing is re-stamped: the order keeps ALL its
   * current facts. A failed read carries no statuses (`orderFactsFrom`), so
   * the deduction is the only fact it could have replaced, and the unknown
   * one would have lifted the refusal and re-enabled Complete. Everything
   * else is unchanged: a successful read always re-stamps (a refused order
   * whose facts come back can lift its refusal; a newly changed one gains
   * it); a failed read on an unrefused order still stamps the unknown
   * deduction (fail closed); the answer is recorded (`answeredSeq`) either
   * way, so "Checking #N…" ends; the promise resolves and never rejects.
   *
   * F3 S1R-b FR3 (FD2-2): the promise says whether the order WAS checked. It
   * resolves `true` only when this check's answer was a known deduction for
   * this order and was stamped onto the selection; `false` otherwise (the
   * read failed, the server answered unknown, a refusal was kept, a later
   * check superseded this one, the selection moved, or the page is gone). The
   * Order details panel shows "Checked at" only after a `true`.
   */
  const [answeredSeq, setAnsweredSeq] = useState<number | null>(null);
  const checkReadSeqRef = useRef(0);
  /** The generation the latest check was issued under (FR2, FD1-2). */
  const checkIssuedSeqRef = useRef<number | null>(null);
  const recheckOrderFacts = useCallback(
    (orderId: string): Promise<boolean> => {
      const seq = useWorkbench.getState().selectionSeq;
      const mine = ++checkReadSeqRef.current;
      checkIssuedSeqRef.current = seq;
      setAnsweredSeq(null);
      return readOrderDeduction(orderId).then((reply) => {
        if (!pageAliveRef.current || mine !== checkReadSeqRef.current) return false;
        // FR2 (QA-2): a check that cannot disprove a refusal never removes it.
        // A failed read and an answer the server could not work out both give
        // the unknown deduction; on a refused order (cancelled, fully taken
        // out, or changed since open) they keep its facts as they are. A known
        // answer always re-stamps, so a refusal can still lift or appear.
        const facts = orderFactsFrom(reply, orderId);
        const current = useWorkbench.getState().selectedExternalOrder;
        const keepRefusal =
          facts.deduction.state === "unknown" && current?.id === orderId && orderGates(current).refusal !== null;
        const stamped = !keepRefusal && restampOrderFacts(seq, orderId, facts);
        setAnsweredSeq(seq);
        // FR3 (FD2-2): checked only by a known answer that was stamped.
        return stamped && facts.deduction.state !== "unknown";
      });
    },
    [restampOrderFacts]
  );

  /**
   * F3 S1 FR2 (FD1-2): A NEW GENERATION WHILE THE DIALOG IS OPEN IS CHECKED
   * AGAIN. The check is scoped to its generation, so a selection change while
   * the dialog is open (the flip-back's bare `invalidateInFlightReads`, a
   * rebuild's build) ended it unanswered, and Complete went live on facts
   * nobody re-read. So while the dialog is open for a store order, every new
   * generation re-issues the check, and "Checking #N…" holds Complete again
   * until its own answer lands. `restampOrderFacts` keeps the generation, so
   * an answer never re-issues it: one read per generation (pinned). FR3
   * (FD2-3): the hold itself is derived, so it starts in the commit that
   * carries the new generation; this effect only issues the read.
   */
  const checkOrderId = showCompleteDialog ? (selectedExternalOrder?.id ?? null) : null;
  const checkingOrder = checkOrderId !== null && answeredSeq !== selectionSeq;
  useEffect(() => {
    if (checkOrderId === null) return;
    // The store's generation now, not this render's: the open's own check was
    // issued under it in the click that opened the dialog.
    if (checkIssuedSeqRef.current === useWorkbench.getState().selectionSeq) return;
    void recheckOrderFacts(checkOrderId);
  }, [checkOrderId, selectionSeq, recheckOrderFacts]);

  /**
   * Undo fulfilment M3 (plan 2026-12-07-undo-fulfilment REV 1.4, U-7 as
   * amended by UF-G1R-3 + UF-OCR-3): AFTER A DONE UNDO FROM THE ORDER DETAILS
   * PANEL, THE CART IS REBUILT FROM THE ORDER. The panel exists only for the
   * order in the cart, so the cart must never be left holding the fulfilled
   * facts the undo just reversed. Handed to `ToPackList` (both render sites)
   * as `onUndoFulfilmentDone`, and on to the panel's dialog.
   *   0. FR3-7 (a) (UF-UCR-7): THE CART IS HELD from the first step until
   *      the rebuild answers (`undoRebuildSeq`, through `orderUpdating`: the
   *      cart is read-only, nothing can be added and Complete waits), so no
   *      hand edit lands mid-rebuild and the names below stay the cart's.
   *   1. The names of the lines added by hand, captured first: the rebuild
   *      replaces the cart, and the toast says which went.
   *   2. `refetchProducts()`, AWAITED, so the build reads the stock after
   *      the undo (a product the fulfilment emptied has its units back).
   *      FR3-7 (b) (UF-UCR-8, UF-UOC-13): its answer is READ. No fresh rows
   *      (the read failed): NO rebuild, the order's facts are re-checked
   *      instead, and no toast. Fresh rows: the build is handed them (with
   *      the location they were read for) as its stock, so it uses them
   *      whether or not the page has rendered them yet.
   *      FR4-1 (UF-FD3-1 = UF-QA-1): handed, never written into the shared
   *      `stockForBuildRef`. And when that read answers, the world may have
   *      moved: the location is no longer the one it read (the live
   *      `selectedLocationIdRef`), or the selection is no longer the one the
   *      hold began under (a location rebuild built, the flip-back, any other
   *      new generation). Then the undo STANDS DOWN: the hold is released and
   *      nothing is rebuilt or said. A switch leaves the order pending its
   *      location rebuild, which builds from the stock on screen there. When
   *      the order is still selected and NO location rebuild is pending for
   *      it (`needsLocationRebuild`, read live: the flip-back), its facts are
   *      re-checked instead, as on the `false` path below, so the undo shows
   *      at once; a pending rebuild speaks for itself and is not re-checked.
   *   3. `refetchExternalOrder({ quiet: true, stock })`, whose answer decides:
   *      `true` toasts the rebuild (naming the lines that went); `false` (the
   *      order read failed, the cart untouched) re-checks the order's facts,
   *      so the changed-since-open refusal shows at once through its own
   *      sentence, with no toast of its own; `"stale"` does nothing.
   * The rebuild's own rules stand untouched: latest wins, and a rebuild whose
   * deduction read comes back unknown keeps a refusal it cannot disprove (S1R-b
   * FR3), so a fully taken out order stays refused until Check again.
   *
   * Only while the order is STILL the selected one at each step, and no open
   * is in flight (the operator's newer choice, as the location rebuild
   * yields to it): otherwise the operator has moved on and nothing happens.
   * `refetchExternalOrder` reads the order id it was made with, so a call
   * after the selection moved would rebuild an order nobody has open. It
   * never rejects (each step below never does).
   */
  const handleUndoFulfilmentDone = async (orderId: string): Promise<void> => {
    const stillSelected = () =>
      pageAliveRef.current && useWorkbench.getState().selectedExternalOrder?.id === orderId && !openInFlightNow();
    if (!stillSelected()) return;
    // FR3-7 (a): hold the cart for the rebuild's duration (this selection only).
    const heldAt = useWorkbench.getState().selectionSeq;
    setUndoRebuildSeq(heldAt);
    const release = () => {
      if (pageAliveRef.current) setUndoRebuildSeq((held) => (held === heldAt ? null : held));
    };
    const removed = useWorkbench.getState().orderItems.filter(isHandAdded).map((item) => item.product.name);
    // The rows this refetch brings are this render's location's (its key).
    const rowsLocation = selectedLocationId;
    const freshRows = await refetchProducts();
    // FR4-1: stand down when the location or the selection moved meanwhile.
    if (
      !stillSelected() ||
      selectedLocationIdRef.current !== rowsLocation ||
      useWorkbench.getState().selectionSeq !== heldAt
    ) {
      release();
      // FR4 ruling (residual 1): still this order with no location rebuild
      // to speak for it (the flip-back): its facts are re-checked, so the
      // undo shows at once. No rebuild, no toast. Read live, after the await.
      if (
        stillSelected() &&
        !needsLocationRebuild(useWorkbench.getState().selectedExternalOrder, selectedLocationIdRef.current)
      ) {
        await recheckOrderFacts(orderId);
      }
      return;
    }
    // FR3-7 (b): the rows that read brought, from its own key; none when it failed.
    const rows = freshRows
      ? queryClient.getQueryData<ProductWithQuantity[]>([
          "inventory-products",
          rowsLocation,
          PRODUCTS_SORT.sortBy,
          PRODUCTS_SORT.sortOrder,
        ])
      : undefined;
    if (rows === undefined) {
      release();
      await recheckOrderFacts(orderId);
      return;
    }
    const result = await refetchExternalOrder({ quiet: true, stock: { products: rows, locationId: rowsLocation } });
    release();
    if (result === "stale" || !stillSelected()) return;
    if (result) {
      toast.info(removed.length > 0 ? `${CART_REBUILT_SENTENCE} ${removedFromCart(removed)}` : CART_REBUILT_SENTENCE);
      return;
    }
    await recheckOrderFacts(orderId);
  };

  /**
   * F3 S1 (plan M3-4; Kris round 3): the selected store order's own gates. A
   * cancelled or fully deducted order is view-only: Complete is disabled and
   * the notice slot says why (the dialog refuses too, and asks for the
   * acknowledgements the other gates need).
   */
  const { refusal: orderRefusal } = orderGates(selectedExternalOrder);
  const completeNotice = orderUpdating ? noticeSentence : orderRefusal;

  // FR2-1: while the order is being updated the cart is read-only — it is about
  // to be replaced, and a line added now would be lost without a word. Adding
  // is refused here (the picker never opens) and again at the add (the belt).
  const handleProductClick = (product: ProductWithQuantity) => {
    if (orderUpdating) return;
    if (product.currentQuantity > 0) {
      setSelectedProduct(product);
    }
  };

  const handleQuantityConfirm = (quantity: number) => {
    // F1-11 (F0 FD2-5): the picker closes either way, so a refused add says why.
    // FR1-3: with no location, why is the location, not an update.
    // F3 S1: and while an order is opening, that it is opening (the notice
    // slot's own order: the open first).
    if (orderUpdating) {
      toast.info(
        openingLive
          ? "This order is opening — add items once it's done."
          : (noLocationNotice ?? "This order is updating — add items once it's done.")
      );
      return;
    }
    if (selectedProduct) {
      // Manual additions always use 'manual' source
      addItem(selectedProduct, quantity, 'manual');
      toast.success(`Added ${quantity} x ${selectedProduct.name}`);
    }
  };

  const handleCompleteOrder = () => {
    // FR1-1 (d): a cart that does not yet describe this location's stock is
    // never completed. The button is disabled and says why; this is the belt.
    // F3 S1 (plan M3-4): nor is a view-only store order.
    if (orderUpdating || orderRefusal !== null) return;
    if (orderItems.length === 0) {
      toast.error("No items in order");
      return;
    }
    if (!orderReference.trim()) {
      toast.error("Please enter an order reference");
      return;
    }
    setShowCompleteDialog(true);
    // FR1 (B1): a store order's facts are re-read as its dialog opens.
    if (selectedExternalOrder) void recheckOrderFacts(selectedExternalOrder.id);
  };

  const handleClearOrder = () => {
    if (orderItems.length > 0) {
      if (confirm("Are you sure you want to clear the current order?")) {
        clearOrder();
        toast.info("Order cleared");
        setMobileCartOpen(false);
      }
    }
  };

  const handleStockFilterChange = (filter: StockFilter) => {
    setStockFilter(filter);
    // Update checkboxes to match
    setShowInStockOnly(filter === "in-stock");
    setShowLowStockOnly(filter === "low-stock");
    setShowOutOfStockOnly(filter === "out-of-stock");
  };

  const clearFilters = () => {
    setStockFilter("all");
    setShowInStockOnly(false);
    setShowLowStockOnly(false);
    setShowOutOfStockOnly(false);
    setSearchTerm("");
  };

  // Filter products based on search and stock filters
  const filteredProducts = useMemo(() => {
    return products.filter((product) => {
      // Search filter - check if any word in product name starts with search term
      if (searchTerm) {
        const searchLower = searchTerm.toLowerCase();
        const words = product.name.toLowerCase().split(/\s+/);
        const matchesSearch = words.some((word) => word.startsWith(searchLower));
        if (!matchesSearch) return false;
      }

      // Stock filters. "Low" uses the shared inheritance model + INCLUSIVE
      // predicate (R-L13) instead of a hard-coded ≤ 10.
      if (showInStockOnly && product.currentQuantity <= 0) return false;
      if (
        showLowStockOnly &&
        !isLowStock(
          product.currentQuantity,
          effectiveLowStockThreshold(product.lowStockThreshold, lowStockDefault)
        )
      )
        return false;
      if (showOutOfStockOnly && product.currentQuantity !== 0) return false;

      return true;
    });
  }, [products, searchTerm, showInStockOnly, showLowStockOnly, showOutOfStockOnly, lowStockDefault]);

  // Group filtered products by baseName
  const groupedProducts = useMemo(
    () => groupProductsByBaseName(filteredProducts),
    [filteredProducts]
  );

  // Dynamic button text based on order source
  const completeButtonText = isWCOrder ? "Complete & Fulfill" : "Complete & Deduct";

  return (
    <div className="flex flex-col h-full max-h-screen overflow-hidden">
      {/* Header */}
      <PageHeader title="Workbench" description="Quick order processing" />

      {/* Main Content - Two Column Layout. A section, not a page-level main
          landmark; the app shell owns the single page main (U4). */}
      <section aria-label="Order workbench" className="flex-1 flex flex-col lg:flex-row overflow-hidden">
        {/* Left Side - Product Grid */}
        <div className="flex-1 p-4 sm:p-6 overflow-y-auto">
          <div className="max-w-6xl mx-auto">
            {/* Mobile: Order source toggle above search */}
            {isMobile && modeReady && (
              <div className="mb-3">
                {/* F3 S1 (plan M3-4): To pack first, Manual second; the values
                    are unchanged. Rendered only once the mode is resolved. */}
                <Tabs
                  value={orderSource}
                  onValueChange={handleOrderSourceChange}
                >
                  <TabsList className="w-full">
                    <TabsTrigger value="wc-order" className="flex-1">To pack</TabsTrigger>
                    <TabsTrigger value="manual" className="flex-1">Manual</TabsTrigger>
                  </TabsList>
                  {orderSource === 'wc-order' && (
                    <TabsContent value="wc-order" className="mt-2">
                      {/* F3 S1 (R2-8): the open error and its Retry sit under
                          the row that was tapped, inside the list. */}
                      <ToPackList
                        onOrderSelected={openExternalOrder}
                        selectedOrder={selectedExternalOrder}
                        onClear={clearExternalOrder}
                        opening={openingLive ? opening : null}
                        openError={openError}
                        onRetryOpen={retryOpen}
                        onRecheckOrderFacts={recheckOrderFacts}
                        onUndoFulfilmentDone={handleUndoFulfilmentDone}
                        noLocation={selectedLocationId === null}
                        locationList={locationList}
                        stockLoading={!stockArrived && !stockFailed}
                        stockFailed={stockFailed}
                        onRetryStock={refetchProducts}
                      />
                      {unmappedExternalItems.length > 0 && (
                        <div className="mt-2">
                          <UnmappedItemsAlert
                            items={unmappedExternalItems}
                            integrationId={selectedExternalOrder?.integrationId}
                            onItemMapped={refetchExternalOrder}
                          />
                        </div>
                      )}
                    </TabsContent>
                  )}
                </Tabs>
                {/* Mobile: slim selected order banner when in WC mode */}
                {isMobile && isWCOrder && orderSource === 'manual' && (
                  <div className="mt-2 flex items-center justify-between rounded-md border border-blue-200 bg-blue-50/50 dark:border-blue-900 dark:bg-blue-950/30 px-3 py-1.5">
                    <span className="text-xs font-mono">
                      WC #{selectedExternalOrder.orderNumber}
                      {selectedExternalOrder.customerName && (
                        <span className="ml-1.5 text-muted-foreground font-sans">
                          {selectedExternalOrder.customerName}
                        </span>
                      )}
                    </span>
                    <button
                      onClick={clearExternalOrder}
                      className="text-xs text-muted-foreground hover:text-destructive ml-2"
                    >
                      x
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Search and Filters */}
            <div
              className={cn(
                "mb-4 md:mb-6 space-y-4",
                "sticky top-0 z-10 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60",
                "transition-all duration-300",
                isMobile && isScrolled ? "py-2" : "pb-4"
              )}
            >
              {/* Search Bar */}
              <div className="flex gap-2">
                <SearchInput
                  placeholder={isMobile && isScrolled ? "Search..." : "Search products..."}
                  value={searchTerm}
                  onSearch={setSearchTerm}
                  className={cn(
                    "flex-1 transition-all duration-300",
                    isMobile && !isScrolled ? "max-w-none" : "max-w-md"
                  )}
                />
                {isMobile && (
                  <MobileFilterSheet
                    stockFilter={stockFilter}
                    onStockFilterChange={handleStockFilterChange}
                    onClearFilters={clearFilters}
                    activeFilterCount={stockFilter !== "all" ? 1 : 0}
                  />
                )}
              </div>

              {/* Filter Toggles - Desktop Only */}
              {!isMobile && (
                <div className="flex flex-wrap gap-4">
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id="in-stock"
                      checked={showInStockOnly}
                      onCheckedChange={(checked) => {
                        setShowInStockOnly(!!checked);
                        if (checked) {
                          setShowLowStockOnly(false);
                          setShowOutOfStockOnly(false);
                        }
                      }}
                    />
                    <Label
                      htmlFor="in-stock"
                      className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 cursor-pointer"
                    >
                      Show in stock only
                    </Label>
                  </div>

                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id="low-stock"
                      checked={showLowStockOnly}
                      onCheckedChange={(checked) => {
                        setShowLowStockOnly(!!checked);
                        if (checked) {
                          setShowInStockOnly(false);
                          setShowOutOfStockOnly(false);
                        }
                      }}
                    />
                    <Label
                      htmlFor="low-stock"
                      className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 cursor-pointer"
                    >
                      Show low stock only
                    </Label>
                  </div>

                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id="out-of-stock"
                      checked={showOutOfStockOnly}
                      onCheckedChange={(checked) => {
                        setShowOutOfStockOnly(!!checked);
                        if (checked) {
                          setShowInStockOnly(false);
                          setShowLowStockOnly(false);
                        }
                      }}
                    />
                    <Label
                      htmlFor="out-of-stock"
                      className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 cursor-pointer"
                    >
                      Show out of stock only
                    </Label>
                  </div>
                </div>
              )}
            </div>
            {/* F1-15 (F0 FD1-3): with no location there is no stock to show —
                the location ladder says why (never another location's rows).
                A failed read with nothing loaded says so, with Retry; a failed
                refresh over loaded rows keeps the rows. */}
            {selectedLocationId === null ? (
              <div className="text-center py-12">
                <p className="text-muted-foreground">
                  {noLocationSentence(locationList, "Choose a location to see products.")}
                </p>
              </div>
            ) : loading ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
                {Array.from({ length: 12 }).map((_, i) => (
                  <Skeleton key={i} className="h-40 rounded-lg" />
                ))}
              </div>
            ) : productsError && productsData === undefined ? (
              <div className="flex flex-col items-center gap-3 py-12 text-center">
                <p className="text-sm text-destructive">{"Couldn't load products."}</p>
                <Button variant="outline" size="sm" onClick={() => void refetchProducts()}>
                  Retry
                </Button>
              </div>
            ) : filteredProducts.length === 0 ? (
              <div className="text-center py-12">
                <p className="text-muted-foreground">
                  {products.length === 0
                    ? "No products available"
                    : "No products match your filters"}
                </p>
              </div>
            ) : (
              <div className="space-y-6 pb-20 md:pb-0">
                {groupedProducts.map((group) => (
                  <div key={group.label.toLowerCase()}>
                    <div className="flex items-center gap-3 mb-3 sticky top-16 md:relative md:top-0 bg-background/95 backdrop-blur py-2 -mx-1 px-1">
                      <h3 className="text-label uppercase tracking-wider text-muted-foreground">
                        {group.label}
                      </h3>
                      <div className="flex-1 h-px bg-border" />
                      <span className="text-caption text-muted-foreground tabular-nums">
                        {group.products.length}
                      </span>
                    </div>
                    <div
                      className={cn(
                        "grid gap-3 sm:gap-4",
                        isMobile
                          ? "grid-cols-2"
                          : "grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5"
                      )}
                    >
                      {group.products.map((product) => (
                        <ProductTile
                          key={product.id}
                          product={product}
                          onClick={handleProductClick}
                          className={isMobile ? "aspect-square" : ""}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Side - Order Panel (Desktop Only). It fills the space under
            the page header and no more, so it must always leave room for Clear
            and Complete (2026-12-02 hotfix: on a 1080p screen a full To pack
            list pushed them below the edge, where nothing could scroll to
            them). The top block (the queue and the current order) is the part
            that gives; the cart keeps a floor of 8rem; the actions never
            shrink. With room to spare, nothing changes. `min-h-0` lets the
            stacked tablet layout shrink it too; its own `overflow-y-auto` is
            the last resort when even the cart's floor and the actions do not
            fit (a very high zoom).
            F3 PANEL-1: inside the top block one flex column runs down to the
            To pack list's region (the Current Order block, the Tabs root and
            the To pack panel each `min-h-0`), so when the screen is short the
            region is the part that shrinks and scrolls, down to its floor,
            while the queue, the header, the help, Find any order and the
            search keep their height: one scroller, not a list scrolling
            inside a scrolling block. Below the region's floor the top block
            scrolls, as before. The top block owns the border and the paint so
            they follow its scroll box, and it never scrolls sideways
            (PANEL-4). */}
        {!isMobile && (
          <div
            data-testid="order-panel"
            className="w-full lg:w-96 border-t lg:border-t-0 lg:border-l border-border bg-muted/5 flex min-h-0 flex-col overflow-y-auto"
          >
            <div
              data-testid="order-panel-top"
              className="flex min-h-0 shrink flex-col overflow-y-auto overflow-x-hidden border-b bg-background"
            >
              {/* Order Queue: keeps its content height. */}
              <OrderQueue />

              {/* Order Header with Order Source Toggle */}
              <div className="p-4 flex min-h-0 flex-col">
                <h2 className="text-lg font-semibold mb-3">Current Order</h2>

                {/* Order Source Tabs — F3 S1 (plan M3-4): To pack first, Manual
                    second (values unchanged), rendered once the mode is resolved. */}
                {modeReady && (
                  <Tabs
                    value={orderSource}
                    onValueChange={handleOrderSourceChange}
                    className="flex min-h-0 flex-col"
                  >
                    <TabsList className="w-full mb-3">
                      <TabsTrigger value="wc-order" className="flex-1">To pack</TabsTrigger>
                      <TabsTrigger value="manual" className="flex-1">Manual</TabsTrigger>
                    </TabsList>

                    {/* Manual tab: preserve existing text input */}
                    <TabsContent value="manual">
                      <div className="space-y-2">
                        <Label htmlFor="order-reference">Order Reference</Label>
                        <Input
                          id="order-reference"
                          placeholder="Enter order number..."
                          value={orderReference}
                          onChange={(e) => setOrderReference(e.target.value)}
                          className="font-mono"
                        />
                      </div>
                    </TabsContent>

                    {/* To pack tab: the queue (F3 S1, plan M3-3). F3 PANEL-1
                        (G1-2): a flex column only while active; Radix keeps
                        the inactive panel mounted with `hidden`, which a bare
                        `flex` would override. */}
                    <TabsContent value="wc-order" className="min-h-0 flex-col data-[state=active]:flex">
                      <ToPackList
                        onOrderSelected={openExternalOrder}
                        selectedOrder={selectedExternalOrder}
                        onClear={clearExternalOrder}
                        opening={openingLive ? opening : null}
                        openError={openError}
                        onRetryOpen={retryOpen}
                        onRecheckOrderFacts={recheckOrderFacts}
                        onUndoFulfilmentDone={handleUndoFulfilmentDone}
                        noLocation={selectedLocationId === null}
                        locationList={locationList}
                        stockLoading={!stockArrived && !stockFailed}
                        stockFailed={stockFailed}
                        onRetryStock={refetchProducts}
                      />
                      {unmappedExternalItems.length > 0 && (
                        <div className="mt-2">
                          <UnmappedItemsAlert
                            items={unmappedExternalItems}
                            integrationId={selectedExternalOrder?.integrationId}
                            onItemMapped={refetchExternalOrder}
                          />
                        </div>
                      )}
                    </TabsContent>
                  </Tabs>
                )}
              </div>
            </div>

            {/* Order Items — read-only while the order is being updated (FR2-1). */}
            <div data-testid="order-panel-cart" className="flex-1 min-h-32 overflow-hidden">
              <OrderList readOnly={orderUpdating} />
            </div>

            {/* Order Actions — never shrink: Clear and Complete stay on screen. */}
            <div data-testid="order-panel-actions" className="shrink-0 p-4 border-t bg-background space-y-3">
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">Total items:</span>
                <span className="font-medium">{getTotalItems()}</span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">Total quantity:</span>
                <span className="font-medium">{getTotalQuantity()} units</span>
              </div>

              {/* FR1-1 (d): why Complete is waiting (FR1-3: or that there is no
                  location; F3 S1: or which order is opening, or why a store
                  order is view-only). */}
              {completeNotice && (
                <p className="text-xs text-muted-foreground">{completeNotice}</p>
              )}

              <div className="flex gap-2 pt-2">
                <Button
                  variant="outline"
                  onClick={handleClearOrder}
                  disabled={orderItems.length === 0}
                  className="flex-1"
                >
                  <RotateCcw className="h-4 w-4 mr-2" />
                  Clear
                </Button>
                <Button
                  onClick={handleCompleteOrder}
                  disabled={
                    orderItems.length === 0 || !orderReference.trim() || orderUpdating || orderRefusal !== null
                  }
                  className="flex-1 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
                >
                  {completeButtonText}
                </Button>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Quantity Picker Dialog */}
      <QuantityPicker
        product={selectedProduct}
        open={!!selectedProduct}
        onClose={() => setSelectedProduct(null)}
        onConfirm={handleQuantityConfirm}
      />

      {/* Mobile FAB — F0-1 (d): it also shows for a store order whose lines
          are all skipped, the phone's only way into the sheet that lists them. */}
      {isMobile && (
        <FloatingCartButton
          itemCount={getTotalItems()}
          skippedCount={isWCOrder ? unmappedExternalItems.length : 0}
          onClick={() => setMobileCartOpen(true)}
        />
      )}

      {/* Mobile Cart Sheet */}
      {isMobile && (
        <MobileCartSheet
          open={mobileCartOpen}
          onOpenChange={setMobileCartOpen}
          orderReference={orderReference}
          onOrderReferenceChange={setOrderReference}
          totalItems={getTotalItems()}
          totalQuantity={getTotalQuantity()}
          onClearOrder={handleClearOrder}
          onCompleteOrder={handleCompleteOrder}
          canComplete={
            orderItems.length > 0 && !!orderReference.trim() && !orderUpdating && orderRefusal === null
          }
          updatingNotice={completeNotice}
          cartReadOnly={orderUpdating}
          queuePosition={getQueuePosition()}
          onItemMapped={refetchExternalOrder}
        />
      )}

      {/* Complete Order Dialog */}
      <CompleteOrderDialog
        open={showCompleteDialog}
        onOpenChange={setShowCompleteDialog}
        checkingOrder={checkingOrder}
        onSuccess={({
          orderReference: completedRef,
          items: deductedItems,
          batchIds,
          fulfilledForUndo,
          externalOrderId,
        }) => {
          refetchProducts();
          setMobileCartOpen(false);
          // Show undo toast for 10 seconds (Amendment 7: includes unfulfill for WC orders)
          showUndoToast(completedRef, deductedItems, batchIds, {
            fulfilledForUndo,
            externalOrderId,
          });
          // Advance to the next order in the queue (Amendment 6: forces manual
          // mode). F3 S1 (plan M2-1; G1-11): the queue holds typed references,
          // so it advances only after a MANUAL completion; after a store order
          // the workbench stays on its store-order list.
          if (!externalOrderId) {
            const next = advanceQueue();
            if (next) {
              toast.info(`Loaded next order: ${next}`);
            }
          }
        }}
      />

      {/* THE MOVE DIALOG, at PAGE level (pack CB2c.4) — never inside the sonner
          toast node, which unmounts with the toast at 10 s and would take a
          half-made decision with it. */}
      <MoveBatchDialog
        target={moveTarget}
        onOpenChange={(next) => {
          if (next) return;
          setMoveTarget(null);
          // F15: the decision is over one way or the other, so the toast gets
          // its clock back — a fresh 10 s on the Undo. After a move that
          // SUCCEEDED there is no closure left to call: that Undo was dismissed
          // on purpose and never comes back.
          reissueUndoToastRef.current?.(10000);
        }}
        onConfirm={confirmMove}
      />
    </div>
  );
}
