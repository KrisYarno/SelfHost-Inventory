/** @jest-environment jsdom */
//
// Facelift F3 S1R-b (plan B-12 as amended by REV 2 R2-3, R2-4 and REV 2.1
// FV-5; spec §15.6, §15.6.1) — the Order details panel's explain read.
//
//   - the key: ['workbench-explain', orderId, selectionSeq], so a new
//     selection is a new read; no placeholderData, so the new key shows no
//     reply until its own lands;
//   - `enabled`: nothing is read while the panel is closed;
//   - the options: staleTime 0, gcTime 0 (a reopen reads again), retry false,
//     no polling, no refetch on focus or reconnect; the fetch is no-store with
//     a timeout signal;
//   - the classification (R2-4): a 404 with no JSON code, a 404 NOT_FOUND,
//     401/403, offline (paused), and everything else (503, 429, 400, 500, 502,
//     504, a timeout, a network error, a body that does not parse, a 200 that
//     fails `isExplainReply`) as one failure;
//   - B-12: the hook never touches the workbench store (and so never the
//     page's answeredSeq or Complete).
//
// A REAL QueryClient over a fetch stub.

import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import * as fs from "fs";
import * as path from "path";
import * as React from "react";

import { useOrderExplain } from "@/hooks/use-order-explain";
import { useWorkbench } from "@/hooks/use-workbench";
import { makeExplainReply } from "../../fixtures/workbench-explain";

type Answer = () => Promise<Response>;
const ok = (body: unknown): Answer => async () => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const refused = (status: number, body?: unknown): Answer => async () =>
  ({
    ok: false,
    status,
    json: async () => {
      if (body === undefined) throw new SyntaxError("Unexpected token < in JSON");
      return body;
    },
  }) as unknown as Response;

let fetchMock: jest.Mock;
/** The next answers, in order; the last one repeats. */
let answers: Answer[];

const explainCalls = () =>
  fetchMock.mock.calls
    .map(([u, init]) => ({ url: new URL(String(u), "http://x"), init: init as RequestInit }))
    .filter(({ url }) => url.pathname === "/api/workbench/explain");

let client: QueryClient;
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

beforeEach(() => {
  client = new QueryClient();
  answers = [ok(makeExplainReply({ orderId: "ord-1" }))];
  fetchMock = jest.fn(async () => (answers.length > 1 ? answers.shift()! : answers[0])());
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  client.clear();
  onlineManager.setOnline(true);
});

type Props = { orderId: string; selectionSeq: number; enabled: boolean };
const renderExplain = (initial: Props = { orderId: "ord-1", selectionSeq: 4, enabled: true }) =>
  renderHook((props: Props) => useOrderExplain(props), { wrapper, initialProps: initial });

describe("[B-12, R2-3] the key, the URL and the options", () => {
  it("key ['workbench-explain', orderId, selectionSeq]; `?orderId=` encoded; no-store; a timeout signal", async () => {
    const { result } = renderExplain({ orderId: "ord 1/2", selectionSeq: 4, enabled: true });
    await waitFor(() => expect(result.current.view.kind).not.toBe("loading"));

    expect(client.getQueryCache().findAll().map((q) => q.queryKey)).toEqual([["workbench-explain", "ord 1/2", 4]]);
    const [call] = explainCalls();
    expect(call.url.searchParams.get("orderId")).toBe("ord 1/2");
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/workbench/explain?orderId=ord%201%2F2");
    expect(call.init.cache).toBe("no-store");
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("the options: staleTime 0, gcTime 0, retry false, no polling, no refetch on focus or reconnect, no placeholderData", async () => {
    const { result } = renderExplain();
    await waitFor(() => expect(result.current.view.kind).toBe("reply"));
    const query = client.getQueryCache().find({ queryKey: ["workbench-explain", "ord-1", 4] })!;
    expect(query.options).toMatchObject({
      staleTime: 0,
      gcTime: 0,
      retry: false,
      refetchInterval: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    });
    expect((query.options as { placeholderData?: unknown }).placeholderData).toBeUndefined();
  });

  it("a new selectionSeq is a new read, and shows NO reply until its own lands (no placeholderData)", async () => {
    const { result, rerender } = renderExplain();
    await waitFor(() => expect(result.current.view.kind).toBe("reply"));
    expect(explainCalls()).toHaveLength(1);

    let release!: () => void;
    answers = [() => new Promise<Response>((resolve) => (release = () => resolve(ok(makeExplainReply({ orderId: "ord-1", truncated: true }))() as unknown as Response)))];
    rerender({ orderId: "ord-1", selectionSeq: 5, enabled: true });
    expect(result.current.view.kind).toBe("loading");
    await waitFor(() => expect(explainCalls()).toHaveLength(2));
    expect(client.getQueryCache().find({ queryKey: ["workbench-explain", "ord-1", 5] })).toBeDefined();

    await act(async () => {
      release();
    });
    await waitFor(() => expect(result.current.view.kind).toBe("reply"));
    expect(result.current.view.kind === "reply" && result.current.view.reply.truncated).toBe(true);
  });

  it("[enabled] nothing is read while the panel is closed", async () => {
    const { result, rerender } = renderExplain({ orderId: "ord-1", selectionSeq: 4, enabled: false });
    await act(async () => {
      await Promise.resolve();
    });
    expect(explainCalls()).toHaveLength(0);
    expect(result.current.inFlight).toBe(false);
    rerender({ orderId: "ord-1", selectionSeq: 4, enabled: true });
    await waitFor(() => expect(result.current.view.kind).toBe("reply"));
    expect(explainCalls()).toHaveLength(1);
  });

  it("[gcTime 0] a reopen (unmount, mount again) reads again and starts from loading", async () => {
    const first = renderExplain();
    await waitFor(() => expect(first.result.current.view.kind).toBe("reply"));
    first.unmount();
    // gcTime 0: the entry goes as soon as its last observer does.
    await waitFor(() => expect(client.getQueryCache().findAll()).toHaveLength(0));

    const second = renderExplain();
    expect(second.result.current.view.kind).toBe("loading");
    await waitFor(() => expect(second.result.current.view.kind).toBe("reply"));
    expect(explainCalls()).toHaveLength(2);
  });

  it("dataUpdatedAt is the read's time; inFlight follows the fetch", async () => {
    let release!: () => void;
    answers = [() => new Promise<Response>((resolve) => (release = () => resolve(ok(makeExplainReply({ orderId: "ord-1" }))() as unknown as Response)))];
    const { result } = renderExplain();
    await waitFor(() => expect(result.current.inFlight).toBe(true));
    const before = Date.now();
    await act(async () => {
      release();
    });
    await waitFor(() => expect(result.current.view.kind).toBe("reply"));
    expect(result.current.inFlight).toBe(false);
    expect(result.current.dataUpdatedAt).toBeGreaterThanOrEqual(before);
  });
});

describe("[R2-4] the classification", () => {
  const failureOf = async (answer: Answer) => {
    answers = [answer];
    const { result } = renderExplain();
    await waitFor(() => expect(result.current.view.kind).toBe("failure"));
    const view = result.current.view;
    return view.kind === "failure" ? view.failure : null;
  };

  it("a 404 with no JSON body: unavailable (a server without the route)", async () => {
    expect(await failureOf(refused(404))).toBe("unavailable");
  });

  it("a 404 whose JSON names no code: unavailable", async () => {
    expect(await failureOf(refused(404, { error: "Not found" }))).toBe("unavailable");
  });

  it("a 404 NOT_FOUND: not-found (missing and foreign are one answer)", async () => {
    expect(await failureOf(refused(404, { error: "Order not found", code: "NOT_FOUND" }))).toBe("not-found");
  });

  it.each([401, 403])("a %i: session-ended", async (status) => {
    expect(await failureOf(refused(status, { error: "x", code: "UNAUTHORIZED" }))).toBe("session-ended");
  });

  it.each<[string, Answer]>([
    ["503 EXPLAIN_UNAVAILABLE", refused(503, { error: "Details are unavailable right now.", code: "EXPLAIN_UNAVAILABLE" })],
    ["429", refused(429, { error: "Too many requests" })],
    ["400 VALIDATION_ERROR", refused(400, { error: "x", code: "VALIDATION_ERROR" })],
    ["500", refused(500)],
    ["502", refused(502)],
    ["504", refused(504)],
    ["a timeout", async () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError"))],
    ["a network error", async () => Promise.reject(new TypeError("Failed to fetch"))],
    [
      "a 200 that does not parse",
      async () => ({ ok: true, status: 200, json: async () => Promise.reject(new SyntaxError("bad")) }) as unknown as Response,
    ],
    ["a 200 that is not an explain reply", ok({ scope: "ok", orderId: "ord-1" })],
    ["a 200 error envelope", ok({ error: "x", code: "NOT_FOUND" })],
  ])("%s: failed", async (_label, answer) => {
    expect(await failureOf(answer)).toBe("failed");
  });

  it("a 200 explain reply is the reply (unknown keys ignored; a missing truncated accepted)", async () => {
    const reply = { ...makeExplainReply({ orderId: "ord-1" }), extra: 1 } as Record<string, unknown>;
    delete reply.truncated;
    answers = [ok(reply)];
    const { result } = renderExplain();
    await waitFor(() => expect(result.current.view.kind).toBe("reply"));
  });

  it("offline: the read is paused, and the view says so (not loading, not a failure)", async () => {
    onlineManager.setOnline(false);
    const { result } = renderExplain();
    await waitFor(() => expect(result.current.view.kind).toBe("offline"));
    expect(explainCalls()).toHaveLength(0);
    expect(result.current.inFlight).toBe(true);
  });

  it("[FV-5 (b)] a failed read after a good one is the failure, never the old reply", async () => {
    answers = [ok(makeExplainReply({ orderId: "ord-1" })), refused(503, { error: "x", code: "EXPLAIN_UNAVAILABLE" })];
    const { result } = renderExplain();
    await waitFor(() => expect(result.current.view.kind).toBe("reply"));
    await act(async () => {
      await result.current.refetch();
    });
    // The hook re-renders after a deferred notification.
    await waitFor(() => expect(result.current.view).toEqual({ kind: "failure", failure: "failed" }));
  });

  it("[FV-5 (c)] a refetch over a reply keeps the reply while it runs", async () => {
    const { result } = renderExplain();
    await waitFor(() => expect(result.current.view.kind).toBe("reply"));
    let release!: () => void;
    answers = [() => new Promise<Response>((resolve) => (release = () => resolve(ok(makeExplainReply({ orderId: "ord-1" }))() as unknown as Response)))];
    act(() => {
      void result.current.refetch();
    });
    await waitFor(() => expect(result.current.inFlight).toBe(true));
    expect(result.current.view.kind).toBe("reply");
    await act(async () => {
      release();
    });
    await waitFor(() => expect(result.current.inFlight).toBe(false));
  });

  it("a Try again after a failure reads as loading until it lands", async () => {
    answers = [refused(503, { code: "EXPLAIN_UNAVAILABLE" })];
    const { result } = renderExplain();
    await waitFor(() => expect(result.current.view.kind).toBe("failure"));
    let release!: () => void;
    answers = [() => new Promise<Response>((resolve) => (release = () => resolve(ok(makeExplainReply({ orderId: "ord-1" }))() as unknown as Response)))];
    act(() => {
      void result.current.refetch();
    });
    await waitFor(() => expect(result.current.view.kind).toBe("loading"));
    await act(async () => {
      release();
    });
    await waitFor(() => expect(result.current.view.kind).toBe("reply"));
  });
});

describe("[B-12] the read never touches the store (so never answeredSeq or Complete)", () => {
  it("the workbench store is the same object before and after a read, a failure and a refetch", async () => {
    const before = useWorkbench.getState();
    answers = [ok(makeExplainReply({ orderId: "ord-1" })), refused(503, { code: "EXPLAIN_UNAVAILABLE" })];
    const { result } = renderExplain();
    await waitFor(() => expect(result.current.view.kind).toBe("reply"));
    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => expect(result.current.view.kind).toBe("failure"));
    expect(useWorkbench.getState()).toBe(before);
  });

  it("the hook's source imports neither the store nor the page, and writes nothing", () => {
    // The code only: the header names what the hook never touches.
    const text = fs
      .readFileSync(path.join(process.cwd(), "hooks/use-order-explain.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(text).toMatch(/useQuery/);
    expect(text).not.toMatch(/use-workbench["']/);
    expect(text).not.toMatch(/workbench\/page/);
    expect(text).not.toMatch(/answeredSeq|restampOrderFacts|setState/);
    expect(text).not.toMatch(/method:\s*["'](POST|PUT|PATCH|DELETE)/);
  });
});
