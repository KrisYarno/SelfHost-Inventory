"use client";

import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCSRF, withCSRFHeaders } from "@/hooks/use-csrf";
import { invalidateInventoryCaches } from "@/hooks/use-inventory-mutations";
import { useSubmitLatch } from "@/hooks/use-submit-latch";
import { QUEUE_READ_TIMEOUT_MS } from "@/hooks/use-workbench-queue";
import { readApiError } from "@/lib/api-error";
import { MOVE_TIMEOUT_MS, timeoutSignal } from "@/lib/reconciliation/move-timeout";
import { isUndoFulfilmentReply, type UndoFulfilmentReply } from "@/types/undo-fulfilment";

/**
 * THE UNDO FULFILMENT DIALOG'S SERVER STATE (plan 2026-12-07-undo-fulfilment
 * REV 1.4: U-1, U-4 and U-9 as amended by UF-OCR-8, FR1 UF-CR-1 and UF-OCC-6).
 *
 * THE READ (`useUndoFulfilmentRead`), over
 * `GET /api/orders/[orderId]/undo-fulfilment`: which fulfilled lines of ONE
 * order can be put back, how many units each, and at which ONE location.
 *   - The key is `['undo-fulfilment', orderId]`. Read only while the dialog is
 *     open (`enabled`), `staleTime: 0`. NOTHING re-reads it behind the
 *     operator (FR3, UF-UCR-1): no refetch on window focus, on reconnect or on
 *     mount. It is read again only when the dialog asks: Try again, and after
 *     every outcome but `rate-limited`. (A re-read keeps the operator's row
 *     edits for every line it leaves unchanged: the dialog's rule.)
 *   - Every answer that is not a usable reply FAILS CLOSED: a 401 or 403 is
 *     `session-ended`, a 429 is `rate-limited`, and EVERYTHING else is
 *     `unavailable` (a 404 — an older server without this route, or the order
 *     is gone — a 5xx, a network error, a timeout, a body that does not parse,
 *     a 200 that fails `isUndoFulfilmentReply`). A failed read is never "nothing
 *     to undo" (UF-OC-17).
 *
 * THE WRITE (`useUndoFulfilmentSubmit`), `POST /api/orders/[orderId]/unfulfill`
 * with `expect: "ledger"`: the route re-checks the body against the ledger
 * inside its order lock and refuses the whole request on any mismatch (U-9). It
 * NEVER throws to the caller: every answer is one outcome.
 *   - `done`: a 200 whose `restored[]` reads. `restoredByKey` sums each
 *     entry's `quantity` per `itemId|locationId` (a bundle entry's quantity is
 *     bundles); `ledgerChecked` is the route's echo (UF-OCR-8).
 *   - `refused`: an answer that wrote nothing — a 4xx with a code, or any 404.
 *   - `rate-limited` (429) and `session-ended` (401, 403).
 *   - `unknown`: a network error, a 5xx, a non-404 4xx with no readable code,
 *     a POST still unanswered at the house write clock (`MOVE_TIMEOUT_MS`,
 *     through the house `timeoutSignal`; FR3, UF-UOC-1: a stalled POST never
 *     holds the latch, and so the dialog, for good), and a 2xx this client
 *     cannot read. The F23 / B25-FR1 rule
 *     (`app/(app)/workbench/page.tsx`): a 200 the page cannot READ is still a
 *     200, so stock may have moved — nothing is claimed, and the caches are
 *     told all the same.
 *   - THE REFRESH (U-4): after every outcome but `rate-limited`, the orders
 *     list and this order, every explain read, this order's pre-fulfil
 *     validation, the order sheet's live stock, this read, and the inventory
 *     set (`invalidateInventoryCaches`, which carries the To pack queue's
 *     `['workbench-queue']`).
 *   - ONE POST PER TAP: `useSubmitLatch`. A second `submit` while one is in
 *     flight resolves `undefined` and sends nothing.
 */

// ---------------------------------------------------------------------------
// The read
// ---------------------------------------------------------------------------

/** Why the read gave no reply. */
export type UndoReadFailure = "session-ended" | "rate-limited" | "unavailable";

export type UndoReadView =
  | { state: "loading" }
  | { state: "ok"; reply: UndoFulfilmentReply }
  | { state: "error"; kind: UndoReadFailure };

class UndoReadError extends Error {
  readonly kind: UndoReadFailure;
  constructor(kind: UndoReadFailure, status: number | null) {
    super(
      status === null
        ? "The undo-fulfilment reply is not an undo-fulfilment reply"
        : `The undo-fulfilment read answered ${status}`
    );
    this.name = "UndoReadError";
    this.kind = kind;
  }
}

async function readUndoFulfilment(orderId: string): Promise<UndoFulfilmentReply> {
  const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/undo-fulfilment`, {
    cache: "no-store",
    signal: timeoutSignal(QUEUE_READ_TIMEOUT_MS),
  });
  if (res.status === 401 || res.status === 403) throw new UndoReadError("session-ended", res.status);
  if (res.status === 429) throw new UndoReadError("rate-limited", res.status);
  // A 404 among them: an older server (no route) or a missing order. Never "nothing to undo".
  if (!res.ok) throw new UndoReadError("unavailable", res.status);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new UndoReadError("unavailable", null);
  }
  if (!isUndoFulfilmentReply(body)) throw new UndoReadError("unavailable", null);
  return body;
}

/**
 * The read's view, in this order: a reply from this key's latest read (kept
 * while a refetch runs); reading (the first read, or a Try again after a
 * failure); the latest read failed, even with an older reply in the cache
 * (never an old list under a failed read); not read yet.
 */
function viewOf(query: {
  status: "pending" | "error" | "success";
  fetchStatus: "fetching" | "paused" | "idle";
  data: UndoFulfilmentReply | undefined;
  error: unknown;
}): UndoReadView {
  if (query.status === "success" && query.data !== undefined) return { state: "ok", reply: query.data };
  if (query.status === "pending" || query.fetchStatus !== "idle") return { state: "loading" };
  return { state: "error", kind: query.error instanceof UndoReadError ? query.error.kind : "unavailable" };
}

export function useUndoFulfilmentRead(
  orderId: string,
  enabled: boolean
): UndoReadView & { refetch: () => void; fetching: boolean } {
  const query = useQuery<UndoFulfilmentReply>({
    queryKey: ["undo-fulfilment", orderId],
    queryFn: () => readUndoFulfilment(orderId),
    enabled,
    staleTime: 0,
    // A reopen reads again and never shows the last open's lines first.
    gcTime: 0,
    // The operator asks for a read (Try again); a refusal is never retried behind their back.
    retry: false,
    // FR3 (UF-UCR-1): and no silent re-read at all.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
  });
  const { refetch } = query;
  const again = useCallback(() => {
    void refetch();
  }, [refetch]);
  return { ...viewOf(query), refetch: again, fetching: query.fetchStatus !== "idle" };
}

// ---------------------------------------------------------------------------
// The write
// ---------------------------------------------------------------------------

/** One body item (U-4, FR1 UF-CR-1). */
export type UndoSubmitItem = {
  itemId: string;
  /** A bundle line sends its first component's: the route's bundle branch never reads it (UF-OCR-5). */
  productId: number;
  quantity: number;
  locationId: number;
  /** The `maxUnits` the dialog showed. Under the flag the route refuses with 409 when it is no longer the line's. */
  expectedUnits: number;
};

export type UndoSubmitOutcome =
  | { kind: "done"; restoredByKey: Record<string, number>; ledgerChecked: boolean }
  /** `code` is null for a 404 with no readable code; `status` tells a 404 apart. */
  | { kind: "refused"; code: string | null; status: number }
  | { kind: "rate-limited" }
  | { kind: "session-ended" }
  | { kind: "unknown" };

/** The `restoredByKey` key for one (item, location). */
export function restoredKey(itemId: string, locationId: number): string {
  return `${itemId}|${locationId}`;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isPositiveInt(x: unknown): x is number {
  return typeof x === "number" && Number.isSafeInteger(x) && x > 0;
}

/**
 * `restored[]` summed per (itemId, locationId), or null when it does not read.
 * Every entry, a bundle's included, carries `itemId`, `quantity` and
 * `locationId` (the route's public shape).
 */
function readRestored(body: unknown): Record<string, number> | null {
  if (!isRecord(body) || !Array.isArray(body.restored)) return null;
  const byKey: Record<string, number> = {};
  for (const entry of body.restored) {
    if (
      !isRecord(entry) ||
      typeof entry.itemId !== "string" ||
      !isPositiveInt(entry.quantity) ||
      !isPositiveInt(entry.locationId)
    ) {
      return null;
    }
    const key = restoredKey(entry.itemId, entry.locationId);
    byKey[key] = (byKey[key] ?? 0) + entry.quantity;
  }
  return byKey;
}

async function postUnfulfill(
  orderId: string,
  body: { items: UndoSubmitItem[]; notes: string; expect: "ledger" },
  csrfToken: string | null
): Promise<UndoSubmitOutcome> {
  let res: Response;
  try {
    res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/unfulfill`, {
      method: "POST",
      headers: withCSRFHeaders({ "Content-Type": "application/json" }, csrfToken),
      body: JSON.stringify(body),
      // FR3 (UF-UOC-1): the house write clock. Its abort rejects the fetch (or
      // the body read below): an outcome this client does not have.
      signal: timeoutSignal(MOVE_TIMEOUT_MS),
    });
  } catch {
    // A network error, or the clock's abort: the request may have landed.
    return { kind: "unknown" };
  }
  if (res.status === 429) return { kind: "rate-limited" };
  if (res.status === 401 || res.status === 403) return { kind: "session-ended" };

  let parsed: unknown;
  let readable = true;
  try {
    parsed = await res.json();
  } catch {
    readable = false;
  }

  if (res.status === 200) {
    const restoredByKey = readable ? readRestored(parsed) : null;
    if (restoredByKey === null) return { kind: "unknown" };
    return {
      kind: "done",
      restoredByKey,
      ledgerChecked: isRecord(parsed) && parsed.ledgerChecked === true,
    };
  }
  // A 404 wrote nothing, whatever its body (UF-OCC-6c): the order is missing or not the caller's.
  if (res.status === 404) {
    return { kind: "refused", code: readable ? readApiError(parsed).code : null, status: 404 };
  }
  if (res.status >= 400 && res.status < 500 && readable) {
    const { code } = readApiError(parsed);
    if (code !== null) return { kind: "refused", code, status: res.status };
  }
  // A 5xx, an unreadable 4xx, any other 2xx or 3xx: no answer this client can stand behind.
  return { kind: "unknown" };
}

export function useUndoFulfilmentSubmit(orderId: string) {
  const queryClient = useQueryClient();
  const { token: csrfToken } = useCSRF();
  const { busy, run, guardOpenChange } = useSubmitLatch();

  const refresh = useCallback(() => {
    void invalidateInventoryCaches(queryClient);
    void queryClient.invalidateQueries({ queryKey: ["external-orders"] });
    void queryClient.invalidateQueries({ queryKey: ["external-order", orderId] });
    void queryClient.invalidateQueries({ queryKey: ["workbench-explain"] });
    void queryClient.invalidateQueries({ queryKey: ["fulfillment-validation", orderId] });
    void queryClient.invalidateQueries({ queryKey: ["inventory-current-fast"] });
    void queryClient.invalidateQueries({ queryKey: ["undo-fulfilment", orderId] });
  }, [queryClient, orderId]);

  /**
   * Sends ONE POST under the latch and resolves its outcome; resolves
   * `undefined`, sending nothing, while another is in flight.
   */
  const submit = useCallback(
    (items: UndoSubmitItem[], notes: string) =>
      run(async () => {
        const outcome = await postUnfulfill(orderId, { items, notes, expect: "ledger" }, csrfToken);
        if (outcome.kind !== "rate-limited") refresh();
        return outcome;
      }),
    [run, orderId, csrfToken, refresh]
  );

  return {
    submit,
    /** True while a POST is in flight (for rendering). */
    busy,
    /** Wrap the dialog's `onOpenChange` and Cancel: no dismissal while a POST is in flight. */
    guardOpenChange,
    /** The CSRF token has loaded; without it the route would answer 403. */
    ready: typeof csrfToken === "string" && csrfToken !== "",
  };
}
