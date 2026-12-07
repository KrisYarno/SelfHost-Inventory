"use client";

import { useQuery } from "@tanstack/react-query";
import { timeoutSignal } from "@/lib/reconciliation/move-timeout";
import { QUEUE_READ_TIMEOUT_MS } from "@/hooks/use-workbench-queue";
import { EXPLAIN_ERROR_CODES, isExplainReply, type ExplainReply } from "@/types/workbench-explain";

/**
 * THE ORDER DETAILS PANEL'S EXPLAIN READ (facelift F3 S1R-b, plan B-12 as
 * amended by REV 2 R2-3, R2-4 and REV 2.1 FV-5; spec §15.6, §15.6.1), over
 * `GET /api/workbench/explain?orderId=`: what was taken out for one order.
 *
 *   - THE KEY is `['workbench-explain', orderId, selectionSeq]`: a new
 *     selection (a rebuild, a re-open) is a new read, and with no
 *     `placeholderData` the panel never shows the last selection's movements
 *     under the new one (B-12: a stale result is never rendered).
 *   - Read only while the panel is open (`enabled`), on its open and on its
 *     Check again or Try again (the caller's `refetch`). `staleTime: 0` and
 *     `gcTime: 0`: a reopen shows the skeleton and reads again, never a cached
 *     list. `retry: false`, no polling, and no refetch on focus or reconnect
 *     (FV-5): the operator asks for a read.
 *   - The fetch is `no-store` with the queue reads' 15 s clock
 *     (`timeoutSignal(QUEUE_READ_TIMEOUT_MS)`).
 *   - Every answer that is not a usable reply is CLASSIFIED (R2-4): a 404
 *     whose body names no code (`unavailable`: a server without this route),
 *     a 404 `NOT_FOUND` (`not-found`: missing and foreign are one answer), a
 *     401 or 403 (`session-ended`), and everything else (`failed`: a 503, 429,
 *     400, 500, 502 or 504, a timeout, a network error, a body that does not
 *     parse, or a 200 that fails `isExplainReply`). A read that cannot go out
 *     (offline: `fetchStatus` paused) is `offline`.
 *
 * READ-ONLY, AND IT GATES NOTHING: this hook never touches the workbench
 * store, the page's `answeredSeq` or Complete (B-12); its suite pins it.
 */

/** Why the read gave no reply (R2-4). */
type ExplainFailure = "unavailable" | "not-found" | "session-ended" | "failed";

/** What the panel's "What was taken out" shows, from the read's state. */
type ExplainView =
  | { kind: "loading" }
  | { kind: "offline" }
  | { kind: "reply"; reply: ExplainReply }
  | { kind: "failure"; failure: ExplainFailure };

class ExplainReadError extends Error {
  readonly failure: ExplainFailure;
  constructor(failure: ExplainFailure, status: number | null) {
    super(status === null ? "The explain reply is not an explain reply" : `The explain read answered ${status}`);
    this.name = "ExplainReadError";
    this.failure = failure;
  }
}

/** The house error envelope's `code`, or null for a body with none (or no JSON at all). */
async function codeOf(res: Response): Promise<string | null> {
  try {
    const body: unknown = await res.json();
    if (typeof body === "object" && body !== null && !Array.isArray(body)) {
      const code = (body as Record<string, unknown>).code;
      return typeof code === "string" ? code : null;
    }
    return null;
  } catch {
    return null;
  }
}

async function readExplain(orderId: string): Promise<ExplainReply> {
  const res = await fetch(`/api/workbench/explain?orderId=${encodeURIComponent(orderId)}`, {
    cache: "no-store",
    signal: timeoutSignal(QUEUE_READ_TIMEOUT_MS),
  });
  if (res.status === 401 || res.status === 403) throw new ExplainReadError("session-ended", res.status);
  if (res.status === 404) {
    const code = await codeOf(res);
    throw new ExplainReadError(code === EXPLAIN_ERROR_CODES.notFound ? "not-found" : "unavailable", res.status);
  }
  if (!res.ok) throw new ExplainReadError("failed", res.status);
  const body: unknown = await res.json();
  if (!isExplainReply(body)) throw new ExplainReadError("failed", null);
  return body;
}

/**
 * The read's view, in this order:
 *   1. a reply from THIS key's latest read: the reply, while a refetch runs
 *      too (FV-5 (c): Check again keeps the list on screen);
 *   2. paused (offline);
 *   3. reading (the first read, or a Try again after a failure): loading;
 *   4. the latest read failed: its failure, even with an older reply in the
 *      cache (FV-5 (b): never the old movements under a failed read);
 *   5. not read yet: loading.
 */
function viewOf(query: {
  status: "pending" | "error" | "success";
  fetchStatus: "fetching" | "paused" | "idle";
  data: ExplainReply | undefined;
  error: unknown;
}): ExplainView {
  if (query.status === "success" && query.data !== undefined) return { kind: "reply", reply: query.data };
  if (query.fetchStatus === "paused") return { kind: "offline" };
  if (query.fetchStatus === "fetching" || query.status === "pending") return { kind: "loading" };
  const failure = query.error instanceof ExplainReadError ? query.error.failure : "failed";
  return { kind: "failure", failure };
}

export function useOrderExplain({
  orderId,
  selectionSeq,
  enabled,
}: {
  orderId: string;
  /** The workbench store's selection generation (B-12): part of the key. */
  selectionSeq: number;
  /** Only while the panel is open. */
  enabled: boolean;
}) {
  const query = useQuery<ExplainReply>({
    queryKey: ["workbench-explain", orderId, selectionSeq],
    queryFn: () => readExplain(orderId),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return {
    view: viewOf(query),
    /** When the shown reply was read (the footer's "Checked at"). */
    dataUpdatedAt: query.dataUpdatedAt,
    /** A read is going out, or waiting to (paused): Check again holds. */
    inFlight: query.fetchStatus !== "idle",
    refetch: query.refetch,
  };
}
