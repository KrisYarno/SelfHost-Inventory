"use client";

import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCSRF, withCSRFHeaders } from "@/hooks/use-csrf";
import type { DeductionIntent } from "@/lib/inventory/intent";

export interface ApiMutationError extends Error {
  code?: string;
  data?: Record<string, unknown>;
}

/** Cross-page coherence contract: every inventory mutation invalidates these.
 *  Deliberately EXCLUDED: admin ['paginated-logs'] (forensic view; own refresh).
 *  productId optional: omit -> invalidate ALL product-location-quantity entries
 *  (for batch/multi-product mutations like journal submit and workbench deduct).
 *  Facelift F3 S1 (plan M3-2): and the workbench's To pack queue, since every
 *  completion and every Undo moves an order between its buckets. App-wide on
 *  purpose and cheap: only a mounted queue refetches. */
export function invalidateInventoryCaches(queryClient: QueryClient, productId?: number) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ["inventory-variants"] }),
    queryClient.invalidateQueries({
      queryKey:
        productId !== undefined
          ? ["product-location-quantity", productId]
          : ["product-location-quantity"],
    }),
    queryClient.invalidateQueries({ queryKey: ["inventory-products"] }),
    queryClient.invalidateQueries({ queryKey: ["inventory-logs"] }),
    queryClient.invalidateQueries({ queryKey: ["inventory-transfers"] }),
    queryClient.invalidateQueries({ queryKey: ["products"] }),
    queryClient.invalidateQueries({ queryKey: ["dashboard-metrics"] }),
    queryClient.invalidateQueries({ queryKey: ["dashboard-location-stock"] }),
    queryClient.invalidateQueries({ queryKey: ["workbench-queue"] }),
  ]);
}

function useInvalidateInventory() {
  const queryClient = useQueryClient();
  return (productId: number) => invalidateInventoryCaches(queryClient, productId);
}

async function postJSON(url: string, body: unknown, csrfToken: string | null) {
  const res = await fetch(url, {
    method: "POST",
    headers: withCSRFHeaders({ "Content-Type": "application/json" }, csrfToken),
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`) as ApiMutationError;
    err.code = data?.code;
    err.data = data;
    throw err;
  }
  return data;
}

// Field names mirror the dialogs' live POST bodies (zod strips extras server-side):
// quick-adjust-dialog sends { productId, locationId, delta, reason, notes, intent? };
// § P2-B3-1R (MS-1-6): the transfer dialog no longer adds stock, so no client
// sends the server's transfer auto-add flag (its route arm stays, registered).
//
// § P2-B3-2 (C2-5): TWO arms. The delta arm is the interface below, unchanged;
// the count arm is the dialog's Count (the route's only client for it).
export type AdjustInput = AdjustDeltaInput | AdjustCountInput;

interface AdjustDeltaInput {
  productId: number;
  locationId: number;
  delta: number;
  reason?: string;
  notes?: string;
  // W2-1 (pack T7): the intent chip. `reasonCode` is GONE from this input — the
  // adjust route refuses the old vocabulary with a 400, so typing it here would
  // advertise a field the API rejects. The server derives the ledger row's
  // reasonCode from this value.
  intent?: DeductionIntent;
  // W2-1: an order id for the `order` intent. Resolved and membership-checked
  // server-side — sending it is a claim, never a fact.
  selectedExternalOrderId?: string;
  // P2-B3-1: the order number typed on a Remove under `order` — never with an id; the server resolves it.
  orderReference?: string;
}
// The Count: how many are on the shelf, and the row version the dialog read
// before the operator counted (a stale one is the route's 409). No `delta` —
// the server computes it under the prelock — and no order fields.
type AdjustCountInput = {
  intent: "count";
  productId: number;
  locationId: number;
  countedQuantity: number;
  expectedVersion: number;
  notes?: string;
};
// stock-in-dialog sends { productId, locationId, quantity, notes? } — the Note
// (§ P2-B3-1R, MS-1-1). There is no order/reference number: the route never
// recorded one, so the field that sent it is gone.
export interface StockInInput {
  productId: number;
  locationId: number;
  quantity: number;
  notes?: string;
}
// transfer-dialog sends { productId, fromLocationId, toLocationId, quantity }.
export interface TransferInput {
  productId: number;
  fromLocationId: number;
  toLocationId: number;
  quantity: number;
}

export function useAdjustInventory() {
  const invalidate = useInvalidateInventory();
  const { token: csrfToken } = useCSRF();
  return useMutation({
    mutationFn: (input: AdjustInput) => postJSON("/api/inventory/adjust", input, csrfToken),
    onSuccess: (_data, input) => invalidate(input.productId),
  });
}

export function useStockIn() {
  const invalidate = useInvalidateInventory();
  const { token: csrfToken } = useCSRF();
  return useMutation({
    mutationFn: (input: StockInInput) => postJSON("/api/inventory/stock-in", input, csrfToken),
    onSuccess: (_data, input) => invalidate(input.productId),
  });
}

export function useTransferInventory() {
  const invalidate = useInvalidateInventory();
  const { token: csrfToken } = useCSRF();
  return useMutation({
    mutationFn: (input: TransferInput) => postJSON("/api/inventory/transfer", input, csrfToken),
    onSuccess: (_data, input) => invalidate(input.productId),
  });
}
