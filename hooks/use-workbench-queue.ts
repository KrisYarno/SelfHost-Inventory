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

/** Enough of a row to render it: the fields the list reads without a fallback. */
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
    Array.isArray(x.deduction.reasons)
  );
}

function isListReply(x: unknown): x is QueueListReply {
  return (
    isRecord(x) &&
    (x.scope === "ok" || x.scope === "no-memberships") &&
    typeof x.generatedAt === "string" &&
    (x.counts === null || isRecord(x.counts)) &&
    isRecord(x.definitions) &&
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

async function readQueue<T>(params: URLSearchParams, isReply: (x: unknown) => x is T): Promise<T> {
  const res = await fetch(`/api/workbench/queue?${params.toString()}`, {
    cache: "no-store",
    signal: timeoutSignal(QUEUE_READ_TIMEOUT_MS),
  });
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
    isError: query.isError,
    isFetching: query.isFetching,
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
    refetchOnWindowFocus: true,
    retry: false,
  });
  return {
    data: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    isFetching: query.isFetching,
    refetch: query.refetch,
    fetchNextPage: query.fetchNextPage,
    hasNextPage: query.hasNextPage,
  };
}
