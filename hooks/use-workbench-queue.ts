"use client";

import { useRef } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { timeoutSignal } from "@/lib/reconciliation/move-timeout";
import type { QueueAllReply, QueueListReply } from "@/types/workbench-queue";

/**
 * THE TO PACK QUEUE'S READS (facelift F3 S1, plan M3-2; OC-11, G1-17), over
 * `GET /api/workbench/queue`.
 *
 *   - `useWorkbenchQueue({ view: 'to-pack' })` is the landing list. It polls
 *     every 30 s while it is mounted and on window focus; after each failed
 *     read in a row the wait doubles, up to 2 minutes, and a good read puts it
 *     back to 30 s (spec §4.2, F3-OC-10).
 *   - `useWorkbenchQueue({ view: 'older' })` is the "Older than 7 days" fold:
 *     read once the fold is first opened, never polled.
 *   - `useWorkbenchQueueAll({ search })` is Show all and the search
 *     fall-through: every status, 20 a page, "Load more".
 *
 * Search inside To pack and Older is the list's own, over the rows it holds,
 * so it never changes these keys; only Show all puts the search in its key.
 * `retry: false` everywhere: the poll IS the retry. Every key sits under
 * `['workbench-queue']`, which every inventory write invalidates
 * (`invalidateInventoryCaches`).
 *
 * A reply that is not the queue's shape is an error, never an empty list (I5).
 *
 * F3 S1 FR1: each hook says when its read failed because the session ended
 * (a 401 or a 403, OC-5: `sessionEnded`), so the list can say so instead of a
 * "couldn't refresh" that no retry will fix; and it hands over `isPending` and
 * `fetchStatus`, so a read that is paused (offline) or still pending never
 * leaves a blank region (CR1-6). Show all does not refetch on focus (OC-8):
 * a refocus would re-read every page loaded, from the first.
 *
 * F3 S1R-a (plan A2, F6, REV 2.1 FV-1): the wire gained `counts.unknown`,
 * `definitions.unknown` and each row's `deduction.owedUnits`. The types say
 * they are always there, because this server always sends them; an S1 server
 * (rollback skew) sends none of them, and its reply is still a reply. So the
 * guards below accept each one ABSENT, or as its own shape (a count; a string;
 * a count or null), and reject any other value; the list reads them with a
 * fallback (`owedOf`, the rows' own counts, the client's copy of the
 * definition). `__tests__/fixtures/s1-guards-828b2fa.ts` holds the S1 guards,
 * which an S1R reply must still pass (skew (a)).
 */

const QUEUE_POLL_MS = 30_000;
const QUEUE_POLL_MAX_MS = 120_000;
/** A read that hangs gives up, so the stale line can say so (the order reads' own 15 s). */
const QUEUE_READ_TIMEOUT_MS = 15_000;

const QUEUE_STALE_MS = 10_000;

type ListView = "to-pack" | "older";

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isCount(x: unknown): boolean {
  return typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
}

/**
 * Enough of a row to render it: the fields the list reads without a fallback.
 * F3 S1R-a: `deduction.owedUnits` is read with one (`owedOf`), so it may be
 * absent (an S1 server); when present it is a count or null, as the owner says.
 */
function isRenderableRow(x: unknown): boolean {
  return (
    isRecord(x) &&
    typeof x.id === "string" &&
    typeof x.orderNumber === "string" &&
    isRecord(x.store) &&
    typeof x.createdAt === "string" &&
    typeof x.lineCount === "number" &&
    typeof x.unitCount === "number" &&
    typeof x.undeductibleLineCount === "number" &&
    isRecord(x.deduction) &&
    Array.isArray(x.deduction.reasons) &&
    (x.deduction.owedUnits === undefined || x.deduction.owedUnits === null || isCount(x.deduction.owedUnits))
  );
}

/** F3 S1R-a: `counts.unknown` absent (an S1 server) or a count. */
function isCounts(x: unknown): boolean {
  return x === null || (isRecord(x) && (x.unknown === undefined || isCount(x.unknown)));
}

/** F3 S1R-a: `definitions.unknown` absent (an S1 server) or a string. */
function isDefinitions(x: unknown): boolean {
  return isRecord(x) && (x.unknown === undefined || typeof x.unknown === "string");
}

function isListReply(x: unknown): x is QueueListReply {
  return (
    isRecord(x) &&
    (x.scope === "ok" || x.scope === "no-memberships") &&
    typeof x.generatedAt === "string" &&
    isCounts(x.counts) &&
    isDefinitions(x.definitions) &&
    typeof x.truncated === "boolean" &&
    Array.isArray(x.orders) &&
    x.orders.every(isRenderableRow)
  );
}

function isAllReply(x: unknown): x is QueueAllReply {
  return (
    isRecord(x) &&
    (x.scope === "ok" || x.scope === "no-memberships") &&
    typeof x.generatedAt === "string" &&
    typeof x.hasMore === "boolean" &&
    (x.nextCursor === null || typeof x.nextCursor === "string") &&
    Array.isArray(x.orders) &&
    x.orders.every(isRenderableRow)
  );
}

/**
 * VERBATIM (F3 S1 FR1, OC-5): a read refused with a 401 or a 403. The list says
 * it in place of the stale line (or of the failed one), and the page says it
 * as the open error when the order's detail read is refused the same way, with
 * no Retry: nothing works again until a new sign-in. It lives here, beside the
 * fact it names, so the page and the list read one spelling.
 */
export const SESSION_ENDED_SENTENCE = "Your session has ended. Sign in again to continue.";

/** The read was refused because the session is gone (401) or not approved (403). */
export class QueueSessionEndedError extends Error {
  constructor(status: number) {
    super(`The queue answered ${status}`);
    this.name = "QueueSessionEndedError";
  }
}

async function readQueue<T>(params: URLSearchParams, isReply: (x: unknown) => x is T): Promise<T> {
  const res = await fetch(`/api/workbench/queue?${params.toString()}`, {
    cache: "no-store",
    signal: timeoutSignal(QUEUE_READ_TIMEOUT_MS),
  });
  if (res.status === 401 || res.status === 403) throw new QueueSessionEndedError(res.status);
  if (!res.ok) throw new Error(`The queue answered ${res.status}`);
  const body: unknown = await res.json();
  if (!isReply(body)) throw new Error("The queue's reply is not a queue reply");
  return body;
}

/** The wait before the next To pack poll, after `failures` failed reads in a row. */
function pollAfter(failures: number): number {
  return Math.min(QUEUE_POLL_MS * 2 ** failures, QUEUE_POLL_MAX_MS);
}

export function useWorkbenchQueue({ view, enabled }: { view: ListView; enabled: boolean }) {
  // Failed reads in a row, counted by the read itself: react-query's own
  // failure count starts again at every fetch, so it cannot see a streak.
  const failuresRef = useRef(0);
  const query = useQuery<QueueListReply>({
    queryKey: ["workbench-queue", view],
    queryFn: async () => {
      try {
        const reply = await readQueue(new URLSearchParams({ view }), isListReply);
        failuresRef.current = 0;
        return reply;
      } catch (err) {
        failuresRef.current += 1;
        throw err;
      }
    },
    enabled,
    staleTime: QUEUE_STALE_MS,
    refetchOnWindowFocus: true,
    retry: false,
    refetchInterval: view === "to-pack" ? () => pollAfter(failuresRef.current) : false,
  });
  return {
    data: query.data,
    isLoading: query.isLoading,
    isPending: query.isPending,
    isError: query.isError,
    isFetching: query.isFetching,
    fetchStatus: query.fetchStatus,
    sessionEnded: query.isError && query.error instanceof QueueSessionEndedError,
    refetch: query.refetch,
  };
}

export function useWorkbenchQueueAll({ search, enabled }: { search: string; enabled: boolean }) {
  const query = useInfiniteQuery({
    queryKey: ["workbench-queue", "all", search],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ view: "all" });
      if (search) params.set("search", search);
      if (pageParam) params.set("cursor", pageParam);
      return readQueue(params, isAllReply);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.hasMore && last.nextCursor ? last.nextCursor : undefined),
    enabled,
    staleTime: QUEUE_STALE_MS,
    // OC-8: an infinite query refetches EVERY loaded page on a refetch, so a
    // refocus would re-read them all. Show all is read on demand only.
    refetchOnWindowFocus: false,
    retry: false,
  });
  return {
    data: query.data,
    isLoading: query.isLoading,
    isPending: query.isPending,
    isError: query.isError,
    isFetching: query.isFetching,
    fetchStatus: query.fetchStatus,
    sessionEnded: query.isError && query.error instanceof QueueSessionEndedError,
    refetch: query.refetch,
    fetchNextPage: query.fetchNextPage,
    hasNextPage: query.hasNextPage,
  };
}
