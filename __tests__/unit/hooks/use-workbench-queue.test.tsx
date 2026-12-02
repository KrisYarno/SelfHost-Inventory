/** @jest-environment jsdom */
//
// Facelift F3 S1, plan REV 4 M3-2 (OC-11, G1-17; spec §4.2 F3-OC-10) — the To
// pack queue's reads.
//
//   - the keys: ['workbench-queue', view]; only Show all puts the search in
//     its key, so typing in To pack never churns a read;
//   - the gating: nothing is read while a hook is disabled (the Older fold
//     before its first expand, every view behind the selected order's banner);
//   - the poll: To pack ONLY, every 30 s; after each failed read in a row the
//     wait doubles, up to 2 minutes, and a good read puts it back to 30 s;
//   - I5: a reply that is not the queue's shape is an error, never a list.
//   - F3 S1R-a (plan F6, FV-1; skew): an S1 server's reply (no
//     `counts.unknown`, no `definitions.unknown`, no `owedUnits`) is still a
//     reply; each of those keys, when sent, has its own shape; and the S1
//     list guards, frozen at 828b2fa, accept every S1R reply.
//   - F3 S1R-a2 (plan A2-3, A2-4, FV-2, FV-4): the company choice rides the key
//     (sorted) and the URL only when set, so the old key and URL pins above
//     stand byte-identical; the echo's guard; the S1 and S1R-a1 (59bcac4)
//     list guards, frozen verbatim, accept every a2 reply.
//
// A REAL QueryClient over a fetch router, and fake timers for the clock.

import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, focusManager, onlineManager } from "@tanstack/react-query";
import * as React from "react";

import { useWorkbenchQueue, useWorkbenchQueueAll } from "@/hooks/use-workbench-queue";
import {
  makeA1ListReply,
  makeNoMembershipsListReply,
  makeQueueAllReply,
  makeQueueAllRow,
  makeQueueDeduction,
  makeQueueListReply,
  makeQueueRow,
  makeS1ListReply,
} from "../../fixtures/workbench-queue";
import { isAllReply as s1IsAllReply, isListReply as s1IsListReply } from "../../fixtures/s1-guards-828b2fa";
import { isAllReply as a1IsAllReply, isListReply as a1IsListReply } from "../../fixtures/s1r-a1-guards-59bcac4";

type Answer = () => Promise<Response>;
const ok = (body: unknown): Answer => async () => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const refused = (status: number): Answer => async () =>
  ({ ok: false, status, json: async () => ({ error: "busy", code: "QUEUE_UNAVAILABLE" }) }) as unknown as Response;

let fetchMock: jest.Mock;
/** The next answers for `/api/workbench/queue`, in order; the last one repeats. */
let answers: Answer[];

const queueCalls = () =>
  fetchMock.mock.calls
    .map(([u, init]) => ({ url: new URL(String(u), "http://x"), init: init as RequestInit }))
    .filter(({ url }) => url.pathname === "/api/workbench/queue");
const viewCalls = (view: string) => queueCalls().filter(({ url }) => url.searchParams.get("view") === view);

let client: QueryClient;
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

beforeEach(() => {
  client = new QueryClient();
  answers = [ok(makeQueueListReply())];
  fetchMock = jest.fn(async () => (answers.length > 1 ? answers.shift()! : answers[0])());
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  client.clear();
  jest.useRealTimers();
});

/**
 * Advance the fake clock and let every read it starts settle. The hook's own
 * re-render follows a deferred notification, so the poll cases read the
 * query's state from the cache, which is exact at every tick.
 */
const advance = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};

describe("M3-2 — the keys, the URLs and the options", () => {
  it("To pack: key ['workbench-queue', 'to-pack'], `?view=to-pack`, no-store, with a timeout signal", async () => {
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());

    expect(client.getQueryCache().findAll().map((q) => q.queryKey)).toEqual([["workbench-queue", "to-pack"]]);
    const [call] = queueCalls();
    expect(call.url.search).toBe("?view=to-pack");
    expect(call.init.cache).toBe("no-store");
    expect(call.init.signal).toBeInstanceOf(AbortSignal);

    const query = client.getQueryCache().find({ queryKey: ["workbench-queue", "to-pack"] })!;
    expect(query.options).toMatchObject({ staleTime: 10_000, retry: false, refetchOnWindowFocus: true });
  });

  it("Older: key ['workbench-queue', 'older'], `?view=older`", async () => {
    const { result } = renderHook(() => useWorkbenchQueue({ view: "older", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(client.getQueryCache().findAll().map((q) => q.queryKey)).toEqual([["workbench-queue", "older"]]);
    expect(queueCalls().map(({ url }) => url.search)).toEqual(["?view=older"]);
  });

  it("Show all: the search is in its key and its URL; 'Load more' sends the cursor", async () => {
    answers = [ok(makeQueueAllReply({ hasMore: true, nextCursor: "ord-20" })), ok(makeQueueAllReply())];
    const { result } = renderHook(() => useWorkbenchQueueAll({ search: "90", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());

    expect(client.getQueryCache().findAll().map((q) => q.queryKey)).toEqual([["workbench-queue", "all", "90"]]);
    expect(queueCalls()[0].url.search).toBe("?view=all&search=90");
    expect(result.current.hasNextPage).toBe(true);

    await act(async () => {
      await result.current.fetchNextPage();
    });
    expect(queueCalls()[1].url.search).toBe("?view=all&search=90&cursor=ord-20");
    await waitFor(() => expect(result.current.data!.pages).toHaveLength(2));
    expect(result.current.hasNextPage).toBe(false);
  });

  it("Show all with no search sends no search parameter", async () => {
    answers = [ok(makeQueueAllReply())];
    const { result } = renderHook(() => useWorkbenchQueueAll({ search: "", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(queueCalls()[0].url.search).toBe("?view=all");
  });

  it("the To pack read never carries a search (search there is the list's own, client-side)", async () => {
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(queueCalls().every(({ url }) => !url.searchParams.has("search"))).toBe(true);
  });
});

describe("M3-2 — the enabled gating", () => {
  it.each(["to-pack", "older"] as const)("%s, disabled: nothing is read, and it is not loading", async (view) => {
    const { result } = renderHook(() => useWorkbenchQueue({ view, enabled: false }), { wrapper });
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.data).toBeUndefined();
  });

  it("Show all, disabled: nothing is read", async () => {
    renderHook(() => useWorkbenchQueueAll({ search: "90", enabled: false }), { wrapper });
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enabling it later reads it then (the Older fold's first expand)", async () => {
    const { rerender, result } = renderHook(
      ({ enabled }: { enabled: boolean }) => useWorkbenchQueue({ view: "older", enabled }),
      { wrapper, initialProps: { enabled: false } }
    );
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(viewCalls("older")).toHaveLength(1);
  });
});

describe("M3-2 — the poll: To pack only, 30 s, with backoff", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  it("To pack polls every 30 s", async () => {
    renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await advance(0);
    expect(viewCalls("to-pack")).toHaveLength(1);
    await advance(29_999);
    expect(viewCalls("to-pack")).toHaveLength(1);
    await advance(1);
    expect(viewCalls("to-pack")).toHaveLength(2);
    await advance(30_000);
    expect(viewCalls("to-pack")).toHaveLength(3);
  });

  it("Older and Show all never poll", async () => {
    answers = [ok(makeQueueListReply())];
    renderHook(() => useWorkbenchQueue({ view: "older", enabled: true }), { wrapper });
    await advance(0);
    expect(viewCalls("older")).toHaveLength(1);
    await advance(5 * 60_000);
    expect(viewCalls("older")).toHaveLength(1);

    answers = [ok(makeQueueAllReply())];
    renderHook(() => useWorkbenchQueueAll({ search: "", enabled: true }), { wrapper });
    await advance(0);
    expect(viewCalls("all")).toHaveLength(1);
    await advance(5 * 60_000);
    expect(viewCalls("all")).toHaveLength(1);
  });

  it("each failed read in a row doubles the wait, up to 120 s; a good read puts it back to 30 s", async () => {
    // ok, then 503 x3, then ok, then ok...
    answers = [
      ok(makeQueueListReply()),
      refused(503),
      refused(503),
      refused(503),
      ok(makeQueueListReply()),
      ok(makeQueueListReply()),
    ];
    renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    const state = () => client.getQueryCache().find({ queryKey: ["workbench-queue", "to-pack"] })!.state;
    await advance(0);
    expect(viewCalls("to-pack")).toHaveLength(1);

    // First failure at 30 s.
    await advance(30_000);
    expect(viewCalls("to-pack")).toHaveLength(2);
    expect(state().status).toBe("error");
    // The rows already read stay (the stale line is the list's).
    expect(state().data).toBeDefined();

    // One failure in a row: the next read waits 60 s, not 30.
    await advance(30_000);
    expect(viewCalls("to-pack")).toHaveLength(2);
    await advance(30_000);
    expect(viewCalls("to-pack")).toHaveLength(3);

    // Two in a row: 120 s.
    await advance(119_999);
    expect(viewCalls("to-pack")).toHaveLength(3);
    await advance(1);
    expect(viewCalls("to-pack")).toHaveLength(4);

    // Three in a row: still 120 s (the cap).
    await advance(119_999);
    expect(viewCalls("to-pack")).toHaveLength(4);
    await advance(1);
    expect(viewCalls("to-pack")).toHaveLength(5);
    expect(state().status).toBe("success");

    // A good read: back to 30 s.
    await advance(30_000);
    expect(viewCalls("to-pack")).toHaveLength(6);
  });
});

describe("M3-2 (I5) — a reply that is not the queue's shape is an error, never a list", () => {
  it.each<[string, unknown]>([
    ["an error envelope", { error: "Unauthorized" }],
    ["orders missing", { ...makeQueueListReply(), orders: undefined }],
    ["a row without its store", { ...makeQueueListReply(), orders: [{ id: "x", orderNumber: "1" }] }],
    ["an empty object", {}],
  ])("%s", async (_label, body) => {
    answers = [ok(body)];
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it("a refusal (503) is an error", async () => {
    answers = [refused(503)];
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it("the no-memberships reply is a reply (counts null)", async () => {
    answers = [ok(makeQueueListReply({ scope: "no-memberships", counts: null, orders: [] }))];
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data!.scope).toBe("no-memberships");
  });
});

describe("M3-2 — every inventory write invalidates the queue", () => {
  it("invalidating ['workbench-queue'] reads a mounted To pack again", async () => {
    const { invalidateInventoryCaches } = jest.requireActual<typeof import("@/hooks/use-inventory-mutations")>(
      "@/hooks/use-inventory-mutations"
    );
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(viewCalls("to-pack")).toHaveLength(1);
    await act(async () => {
      await invalidateInventoryCaches(client);
    });
    expect(viewCalls("to-pack")).toHaveLength(2);
  });
});

describe("F3 S1 FR1 (OC-8) — Show all does not refetch on window focus; To pack and Older still do", () => {
  afterEach(() => {
    act(() => focusManager.setFocused(undefined));
  });

  it("the options: Show all's refetchOnWindowFocus is false (the list views' true is pinned above)", async () => {
    answers = [ok(makeQueueAllReply())];
    const all = renderHook(() => useWorkbenchQueueAll({ search: "", enabled: true }), { wrapper });
    await waitFor(() => expect(all.result.current.data).toBeDefined());
    const allQuery = client.getQueryCache().find({ queryKey: ["workbench-queue", "all", ""] })!;
    expect(allQuery.options).toMatchObject({ refetchOnWindowFocus: false, retry: false, staleTime: 10_000 });
  });

  it("a refocus past the stale time re-reads a list view (Older, which does not poll), never Show all", async () => {
    jest.useFakeTimers();
    answers = [ok(makeQueueAllReply())];
    renderHook(() => useWorkbenchQueueAll({ search: "", enabled: true }), { wrapper });
    await advance(0);
    expect(viewCalls("all")).toHaveLength(1);

    answers = [ok(makeQueueListReply())];
    renderHook(() => useWorkbenchQueue({ view: "older", enabled: true }), { wrapper });
    await advance(0);
    expect(viewCalls("older")).toHaveLength(1);

    await advance(10_001);
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await advance(0);
    expect(viewCalls("older")).toHaveLength(2);
    expect(viewCalls("all")).toHaveLength(1);
  });
});

describe("F3 S1 FR1 (OC-5) — a 401 or a 403 is the session ending, not a refresh that failed", () => {
  it.each([401, 403])("To pack answered %i: an error with sessionEnded", async (code) => {
    answers = [refused(code)];
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.sessionEnded).toBe(true);
    expect(result.current.data).toBeUndefined();
  });

  it.each([401, 403])("Show all answered %i: sessionEnded too", async (code) => {
    answers = [refused(code)];
    const { result } = renderHook(() => useWorkbenchQueueAll({ search: "", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.sessionEnded).toBe(true);
  });

  it.each([429, 500, 503])("%i is a failed read, not an ended session", async (code) => {
    answers = [refused(code)];
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.sessionEnded).toBe(false);
  });

  it("a good read after it clears it", async () => {
    answers = [refused(401), ok(makeQueueListReply())];
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.sessionEnded).toBe(true));
    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.sessionEnded).toBe(false);
  });
});

describe("F3 S1 FR1 (CR1-6) — the read states the list needs to never render a blank region", () => {
  afterEach(() => {
    act(() => onlineManager.setOnline(true));
  });

  it("offline before the first read: no data, pending, and paused (no fetch goes out)", async () => {
    act(() => onlineManager.setOnline(false));
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.data).toBeUndefined();
    expect(result.current.isPending).toBe(true);
    expect(result.current.fetchStatus).toBe("paused");
    // isLoading is false here: it alone would have rendered nothing.
    expect(result.current.isLoading).toBe(false);

    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.fetchStatus).toBe("idle");
  });

  it("Show all, offline: paused as well", async () => {
    act(() => onlineManager.setOnline(false));
    const { result } = renderHook(() => useWorkbenchQueueAll({ search: "", enabled: true }), { wrapper });
    await act(async () => {});
    expect(result.current.isPending).toBe(true);
    expect(result.current.fetchStatus).toBe("paused");
  });
});

// ---------------------------------------------------------------------------
// F3 S1R-a (plan A2, F6, REV 2.1 FV-1): the skew, both ways
// ---------------------------------------------------------------------------

const PARTLY_ROW = makeQueueRow({
  id: "p-1",
  bucket: "partly",
  deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 3, takenUnits: 1 }),
});
const UNKNOWN_ROW = makeQueueRow({
  id: "u-1",
  bucket: "unknown",
  deduction: makeQueueDeduction({ state: "unknown", reasons: ["match-error"], takenUnits: null, elsewhereUnits: null }),
});

/** An S1 server's Show all page: every row's deduction without `owedUnits`. */
function s1AllReply() {
  const reply = makeQueueAllReply({
    orders: [makeQueueAllRow({ id: "a" }), makeQueueAllRow({ id: "b", deductionWord: "unknown" })],
  });
  return {
    ...reply,
    orders: reply.orders.map((row) => {
      const deduction: Record<string, unknown> = { ...row.deduction };
      delete deduction.owedUnits;
      return { ...row, deduction };
    }),
  };
}

describe("[F3 S1R-a skew (b)] the S1R guards read an S1 server's reply (rollback)", () => {
  it("To pack: no counts.unknown, no definitions.unknown, no owedUnits — a reply, not an error", async () => {
    const s1 = makeS1ListReply({ orders: [makeQueueRow(), PARTLY_ROW, UNKNOWN_ROW] });
    expect(Object.keys((s1 as { counts: object }).counts)).not.toContain("unknown");
    answers = [ok(s1)];
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.isError).toBe(false);
    expect(result.current.data!.orders.map((row) => row.id)).toEqual(["order-1", "p-1", "u-1"]);
  });

  it("Show all: rows without owedUnits — a reply, not an error", async () => {
    answers = [ok(s1AllReply())];
    const { result } = renderHook(() => useWorkbenchQueueAll({ search: "", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.isError).toBe(false);
  });

  it("the S1R reply itself, with every owedUnits shape the server sends (a count, 0, null)", async () => {
    answers = [ok(makeQueueListReply({ orders: [makeQueueRow(), PARTLY_ROW, UNKNOWN_ROW] }))];
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data!.orders.map((row) => row.deduction.owedUnits)).toEqual([2, 2, null]);
  });
});

describe("[F3 S1R-a] a key the S1R server adds, sent in the wrong shape, is still an error (I5)", () => {
  const withOwed = (owedUnits: unknown) =>
    makeQueueListReply({ orders: [makeQueueRow({ deduction: { ...makeQueueDeduction(), owedUnits } as never })] });
  it.each<[string, unknown]>([
    ["counts.unknown as a string", makeQueueListReply({ counts: { toPack: 1, partly: 0, older: 0, unknown: "1" as never } })],
    ["a negative counts.unknown", makeQueueListReply({ counts: { toPack: 1, partly: 0, older: 0, unknown: -1 } })],
    ["definitions.unknown as a number", makeQueueListReply({ definitions: { toPack: "a", partly: "b", older: "c", unknown: 5 as never } })],
    ["owedUnits as a string", withOwed("2")],
    ["a negative owedUnits", withOwed(-1)],
    ["a fractional owedUnits", withOwed(1.5)],
  ])("%s", async (_label, body) => {
    answers = [ok(body)];
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it("Show all: a row's owedUnits in the wrong shape is an error too", async () => {
    const reply = makeQueueAllReply({
      orders: [makeQueueAllRow({ deduction: { ...makeQueueDeduction(), owedUnits: "2" } as never })],
    });
    answers = [ok(reply)];
    const { result } = renderHook(() => useWorkbenchQueueAll({ search: "", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});

describe("[F3 S1R-a skew (a), list half] the 828b2fa list guards, frozen verbatim, accept every S1R reply", () => {
  it("To pack and Older: every bucket, owedUnits as a count and as null, counts and definitions with unknown", () => {
    const reply = makeQueueListReply({
      orders: [makeQueueRow(), PARTLY_ROW, UNKNOWN_ROW],
      counts: { toPack: 1, partly: 1, older: 4, unknown: 1 },
    });
    expect(Object.keys(reply.definitions)).toContain("unknown");
    expect(s1IsListReply(reply)).toBe(true);
    expect(s1IsListReply(makeQueueListReply({ scope: "no-memberships", counts: null, orders: [] }))).toBe(true);
  });

  it("Show all: every deduction word, owedUnits included", () => {
    const words = ["deducted", "partly", "not-deducted", "unknown", "not-eligible"] as const;
    const reply = makeQueueAllReply({
      orders: words.map((deductionWord, i) => makeQueueAllRow({ id: `r-${i}`, deductionWord })),
    });
    expect(s1IsAllReply(reply)).toBe(true);
  });

  it("the frozen guards are the real S1 guards: they still reject what S1 rejected (not vacuous)", () => {
    expect(s1IsListReply({})).toBe(false);
    expect(s1IsListReply({ ...makeQueueListReply(), orders: [{ id: "x", orderNumber: "1" }] })).toBe(false);
    expect(s1IsListReply({ ...makeQueueListReply(), definitions: null })).toBe(false);
    expect(s1IsAllReply({ ...makeQueueAllReply(), hasMore: "no" })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// F3 S1R-a2 (plan A2-3, A2-4, REV 2.1 FV-2, FV-4; skew): the company choice
// ---------------------------------------------------------------------------

describe("[F3 S1R-a2 A2-4] the company choice in the key and the URL", () => {
  it.each(["to-pack", "older"] as const)("%s, companies null: the key and the URL are today's, byte for byte", async (view) => {
    const { result } = renderHook(() => useWorkbenchQueue({ view, enabled: true, companies: null }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(client.getQueryCache().findAll().map((q) => q.queryKey)).toEqual([["workbench-queue", view]]);
    expect(queueCalls().map(({ url }) => url.search)).toEqual([`?view=${view}`]);
  });

  it.each(["to-pack", "older"] as const)("%s, a filter: its ids SORTED in the key and the URL", async (view) => {
    const { result } = renderHook(() => useWorkbenchQueue({ view, enabled: true, companies: ["co-b", "co-a"] }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(client.getQueryCache().findAll().map((q) => q.queryKey)).toEqual([
      ["workbench-queue", view, { companies: ["co-a", "co-b"] }],
    ]);
    const [call] = queueCalls();
    expect(call.url.search).toBe(`?view=${view}&companies=co-a%2Cco-b`);
    expect(call.url.searchParams.get("companies")).toBe("co-a,co-b");
  });

  it("one choice is one key, whatever its order; another choice is another read", async () => {
    const { rerender, result } = renderHook(
      ({ companies }: { companies: string[] | null }) => useWorkbenchQueue({ view: "to-pack", enabled: true, companies }),
      { wrapper, initialProps: { companies: ["b", "a"] as string[] | null } },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    rerender({ companies: ["a", "b"] });
    await act(async () => {});
    expect(viewCalls("to-pack")).toHaveLength(1);
    rerender({ companies: ["a"] });
    await waitFor(() => expect(viewCalls("to-pack")).toHaveLength(2));
    expect(viewCalls("to-pack")[1].url.searchParams.get("companies")).toBe("a");
    rerender({ companies: null });
    await waitFor(() => expect(viewCalls("to-pack")).toHaveLength(3));
    expect(viewCalls("to-pack")[2].url.search).toBe("?view=to-pack");
  });

  it("an empty list names no company: every company (no `companies=`, which the route refuses)", async () => {
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true, companies: [] }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(client.getQueryCache().findAll().map((q) => q.queryKey)).toEqual([["workbench-queue", "to-pack"]]);
    expect(queueCalls()[0].url.search).toBe("?view=to-pack");
  });

  it("the caller does not see its own array sorted in place", async () => {
    const mine = ["z", "a"];
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true, companies: mine }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(mine).toEqual(["z", "a"]);
  });

  it("['workbench-queue'] prefix invalidations still reach a filtered read", async () => {
    const { invalidateInventoryCaches } = jest.requireActual<typeof import("@/hooks/use-inventory-mutations")>(
      "@/hooks/use-inventory-mutations"
    );
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true, companies: ["co-a"] }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.data).toBeDefined());
    await act(async () => {
      await invalidateInventoryCaches(client);
    });
    expect(viewCalls("to-pack")).toHaveLength(2);
    expect(viewCalls("to-pack")[1].url.searchParams.get("companies")).toBe("co-a");
  });

  it("disabled with a filter: nothing is read", async () => {
    renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: false, companies: ["co-a"] }), { wrapper });
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("[F3 S1R-a2 A2-3, FV-4] the echo: absent, null, or { ids, of } with 1 <= ids.length <= of; anything else is an error", () => {
  it.each<[string, unknown]>([
    ["null (no filter, or nothing matched)", null],
    ["one of two", { ids: ["co-a"], of: 2 }],
    ["every membership (never normalised)", { ids: ["co-a", "co-b"], of: 2 }],
    ["one of one", { ids: ["co-a"], of: 1 }],
  ])("%s is a reply", async (_label, companyFilter) => {
    answers = [ok({ ...makeQueueListReply(), companyFilter })];
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data!.companyFilter).toEqual(companyFilter);
  });

  it("ABSENT (an S1R-a1 server's reply) is a reply", async () => {
    const a1 = makeA1ListReply({ orders: [makeQueueRow(), PARTLY_ROW, UNKNOWN_ROW] });
    expect(Object.prototype.hasOwnProperty.call(a1, "companyFilter")).toBe(false);
    answers = [ok(a1)];
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true, companies: ["co-a"] }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.isError).toBe(false);
  });

  it.each<[string, unknown]>([
    ["no ids", { ids: [], of: 2 }],
    ["more ids than memberships", { ids: ["a", "b", "c"], of: 2 }],
    ["of 0", { ids: ["a"], of: 0 }],
    ["a negative of", { ids: ["a"], of: -1 }],
    ["a fractional of", { ids: ["a"], of: 1.5 }],
    ["of as a string", { ids: ["a"], of: "2" }],
    ["of missing", { ids: ["a"] }],
    ["ids missing", { of: 2 }],
    ["an id that is not a string", { ids: [7], of: 2 }],
    ["ids as a string", { ids: "a", of: 2 }],
    ["a string", "all"],
    ["an array", ["co-a"]],
    ["false", false],
  ])("%s is an error, never a list", async (_label, companyFilter) => {
    answers = [ok({ ...makeQueueListReply(), companyFilter })];
    const { result } = renderHook(() => useWorkbenchQueue({ view: "to-pack", enabled: true }), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });
});

describe("[F3 S1R-a2 Skew] the S1 (828b2fa) and S1R-a1 (59bcac4) list guards, frozen verbatim, accept every a2 reply", () => {
  it("filtered, unfiltered and no-memberships", () => {
    const replies = [
      makeQueueListReply({ orders: [makeQueueRow(), PARTLY_ROW, UNKNOWN_ROW] }),
      makeQueueListReply({ orders: [makeQueueRow()], companyFilter: { ids: ["co-a"], of: 2 } }),
      makeQueueListReply({ orders: [makeQueueRow()], companyFilter: { ids: ["co-a", "co-b"], of: 2 } }),
      makeNoMembershipsListReply(),
    ];
    for (const reply of replies) {
      expect(s1IsListReply(reply)).toBe(true);
      expect(a1IsListReply(reply)).toBe(true);
    }
  });

  it("the frozen a1 guards are the real a1 guards (not vacuous)", () => {
    expect(a1IsListReply({})).toBe(false);
    expect(a1IsListReply({ ...makeQueueListReply(), orders: [{ id: "x", orderNumber: "1" }] })).toBe(false);
    expect(a1IsListReply({ ...makeQueueListReply(), definitions: { ...makeQueueListReply().definitions, unknown: 5 } })).toBe(
      false
    );
    expect(a1IsAllReply({ ...makeQueueAllReply(), hasMore: "no" })).toBe(false);
    expect(a1IsAllReply(makeQueueAllReply())).toBe(true);
  });
});
