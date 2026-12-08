/** @jest-environment jsdom */
//
// Undo fulfilment M2 (plan 2026-12-07-undo-fulfilment REV 1.4: U-1, U-4, U-9
// as amended by UF-OCR-8, FR1 UF-CR-1 and UF-OCC-6) — the dialog's hooks.
//
//   - THE READ: the key ['undo-fulfilment', orderId], no-store, staleTime 0,
//     no refetch on focus, read only while enabled; 401/403 session-ended, 429
//     rate-limited, and EVERYTHING else unavailable, a 404 included (an older
//     server, or the order is gone): never "nothing to undo". A 200 that fails
//     the guard is unavailable too.
//   - THE WRITE: the exact body (`expect: "ledger"`, the caller's notes,
//     `expectedUnits` on every item), the CSRF header, every status mapping,
//     `restoredByKey` summed per (itemId, locationId), `ledgerChecked` read,
//     the exact refresh after every outcome but rate-limited, and one POST per
//     tap (the latch). It never throws.
//
// FR3 (UF-UCR-1, UF-UOC-1): the read never re-reads behind the operator (no
// refetch on focus, reconnect or mount); the POST runs on the house write
// clock (`MOVE_TIMEOUT_MS` through `timeoutSignal`), so a POST that never
// answers settles as `unknown` when it fires, and the latch lets go.
//
// A REAL QueryClient over a fetch stub.

import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as React from "react";

let mockToken: string | null = "tok-1";
jest.mock("@/hooks/use-csrf", () => ({
  ...jest.requireActual("@/hooks/use-csrf"),
  useCSRF: () => ({ token: mockToken, isLoading: false, error: null, refreshToken: async () => {} }),
}));

import {
  restoredKey,
  useUndoFulfilmentRead,
  useUndoFulfilmentSubmit,
  type UndoSubmitItem,
  type UndoSubmitOutcome,
} from "@/hooks/use-undo-fulfilment";
import { MOVE_TIMEOUT_MS } from "@/lib/reconciliation/move-timeout";
import type { UndoFulfilmentReply } from "@/types/undo-fulfilment";

type Answer = () => Promise<Response>;
const answer = (status: number, body: unknown): Answer => async () =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;
/** A body that is not JSON (an HTML page, a truncated reply). */
const notJson = (status: number): Answer => async () =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      throw new SyntaxError("Unexpected token < in JSON");
    },
  }) as unknown as Response;
const networkError: Answer = async () => {
  throw new TypeError("Failed to fetch");
};

function makeReply(over: Partial<UndoFulfilmentReply> = {}): UndoFulfilmentReply {
  return {
    scope: "ok",
    generatedAt: "2026-12-07T10:00:00.000Z",
    orderId: "ord-1",
    orderNumber: "1041",
    storeName: "Awake",
    cancelled: false,
    lines: [
      {
        itemId: "it-1",
        lineName: "TIRZ 30mg",
        productId: 501,
        productName: "TIRZ 30mg",
        components: null,
        locationId: 3,
        locationName: "Office",
        maxUnits: 8,
        isBundle: false,
      },
    ],
    refused: [],
    manualLeg: { units: 0 },
    ...over,
  };
}

let fetchMock: jest.Mock;
/** The next answers, in order; the last one repeats. */
let answers: Answer[];
let client: QueryClient;
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

beforeEach(() => {
  mockToken = "tok-1";
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  answers = [answer(200, makeReply())];
  fetchMock = jest.fn(async () => (answers.length > 1 ? answers.shift()! : answers[0])());
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  client.clear();
});

// ---------------------------------------------------------------------------
// The read
// ---------------------------------------------------------------------------

const renderRead = (enabled = true) =>
  renderHook(({ on }: { on: boolean }) => useUndoFulfilmentRead("ord-1", on), {
    wrapper,
    initialProps: { on: enabled },
  });

describe("useUndoFulfilmentRead — the key, the URL and the options", () => {
  it("GET /api/orders/ord-1/undo-fulfilment under ['undo-fulfilment', 'ord-1'], no-store", async () => {
    const { result } = renderRead();
    await waitFor(() => expect(result.current.state).toBe("ok"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/orders/ord-1/undo-fulfilment");
    expect((init as RequestInit).cache).toBe("no-store");
    expect((init as RequestInit).method ?? "GET").toBe("GET");
    expect(client.getQueryCache().findAll().map((q) => q.queryKey)).toEqual([["undo-fulfilment", "ord-1"]]);
  });

  it("staleTime 0 and no refetch on window focus", async () => {
    const { result } = renderRead();
    await waitFor(() => expect(result.current.state).toBe("ok"));
    const query = client.getQueryCache().find({ queryKey: ["undo-fulfilment", "ord-1"] })!;
    const options = query.options as { staleTime?: number; refetchOnWindowFocus?: boolean };
    expect(options.staleTime).toBe(0);
    expect(options.refetchOnWindowFocus).toBe(false);
  });

  it("FR3 (UF-UCR-1): no refetch on reconnect or on mount either — nothing re-reads behind the operator", async () => {
    const { result } = renderRead();
    await waitFor(() => expect(result.current.state).toBe("ok"));
    const query = client.getQueryCache().find({ queryKey: ["undo-fulfilment", "ord-1"] })!;
    const options = query.options as { refetchOnReconnect?: boolean; refetchOnMount?: boolean };
    expect(options.refetchOnReconnect).toBe(false);
    expect(options.refetchOnMount).toBe(false);

    // A second observer mounting over the cached reply reads nothing new.
    const second = renderHook(() => useUndoFulfilmentRead("ord-1", true), { wrapper });
    await act(async () => {});
    expect(second.result.current.state).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads nothing while disabled (the dialog is closed)", async () => {
    const { result } = renderRead(false);
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.state).toBe("loading");
  });

  it("a usable reply is { state: 'ok', reply }", async () => {
    const { result } = renderRead();
    await waitFor(() => expect(result.current.state).toBe("ok"));
    expect(result.current.state === "ok" && result.current.reply).toEqual(makeReply());
  });
});

describe("useUndoFulfilmentRead — every failure fails CLOSED", () => {
  it.each<[string, string, Answer]>([
    ["401", "session-ended", answer(401, { error: "Unauthorized" })],
    ["403", "session-ended", answer(403, { error: "Forbidden" })],
    ["429", "rate-limited", answer(429, { error: "Too many", code: "RATE_LIMITED" })],
    ["404 NOT_FOUND (the order is gone or foreign)", "unavailable", answer(404, { error: "Order not found", code: "NOT_FOUND" })],
    ["404 with an HTML page (an older server without the route)", "unavailable", notJson(404)],
    ["400", "unavailable", answer(400, { error: "bad", code: "VALIDATION_ERROR" })],
    ["500", "unavailable", answer(500, { error: "Internal server error" })],
    ["503 UNDO_READ_UNAVAILABLE", "unavailable", answer(503, { error: "x", code: "UNDO_READ_UNAVAILABLE" })],
    ["502 with no JSON", "unavailable", notJson(502)],
    ["a network error", "unavailable", networkError],
    ["a 200 whose body is not JSON", "unavailable", notJson(200)],
    ["a 200 that fails the guard (no scope)", "unavailable", answer(200, { lines: [], refused: [] })],
    ["a 200 that fails the guard (an unknown refusal reason)", "unavailable", answer(200, makeReply({ refused: [{ itemId: "x", lineName: "X", reason: "remapped" as never }] }))],
    ["a 200 that fails the guard (a bundle component without perBundle)", "unavailable", answer(200, makeReply({
      lines: [{ itemId: "b", lineName: "Box", productId: null, productName: null, components: [{ productId: 7, productName: "A", units: 2 } as never], locationId: 3, locationName: "Office", maxUnits: 1, isBundle: true }],
    }))],
  ])("%s → error %s", async (_name, kind, reply) => {
    answers = [reply];
    const { result } = renderRead();
    await waitFor(() => expect(result.current.state).toBe("error"));
    expect(result.current).toMatchObject({ state: "error", kind });
  });

  it("a 404 is NEVER read as 'nothing to undo' (no reply with empty lines)", async () => {
    answers = [answer(404, { error: "Not found" })];
    const { result } = renderRead();
    await waitFor(() => expect(result.current.state).toBe("error"));
    expect(result.current).not.toHaveProperty("reply");
    expect(result.current).toMatchObject({ state: "error", kind: "unavailable" });
  });

  it("refetch after a failure reads again: loading, then the reply", async () => {
    answers = [answer(500, {}), answer(200, makeReply())];
    const { result } = renderRead();
    await waitFor(() => expect(result.current.state).toBe("error"));
    act(() => result.current.refetch());
    await waitFor(() => expect(result.current.state).toBe("ok"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// The write
// ---------------------------------------------------------------------------

const ITEMS: UndoSubmitItem[] = [
  { itemId: "it-1", productId: 501, quantity: 8, locationId: 3, expectedUnits: 8 },
  { itemId: "it-2", productId: 701, quantity: 2, locationId: 3, expectedUnits: 3 },
];
const NOTES = "Undone from the Orders page";

const renderSubmit = () => renderHook(() => useUndoFulfilmentSubmit("ord-1"), { wrapper });

async function submitOnce(items: UndoSubmitItem[] = ITEMS, notes = NOTES): Promise<UndoSubmitOutcome | undefined> {
  const { result } = renderSubmit();
  let outcome: UndoSubmitOutcome | undefined;
  await act(async () => {
    outcome = await result.current.submit(items, notes);
  });
  return outcome;
}

const ok200 = (restored: unknown[], extra: Record<string, unknown> = { ledgerChecked: true }) =>
  answer(200, { success: true, restored, skipped: [], newOrderStatus: "", ...extra });

describe("useUndoFulfilmentSubmit — the request", () => {
  it("POST /api/orders/ord-1/unfulfill with EXACTLY { items, notes, expect: 'ledger' }", async () => {
    answers = [ok200([])];
    await submitOnce();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/orders/ord-1/unfulfill");
    expect((init as RequestInit).method).toBe("POST");
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      items: [
        { itemId: "it-1", productId: 501, quantity: 8, locationId: 3, expectedUnits: 8 },
        { itemId: "it-2", productId: 701, quantity: 2, locationId: 3, expectedUnits: 3 },
      ],
      notes: "Undone from the Orders page",
      expect: "ledger",
    });
  });

  it("every item keeps its expectedUnits on the wire", async () => {
    answers = [ok200([])];
    await submitOnce();
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    expect(body.items.map((item: { expectedUnits: number }) => item.expectedUnits)).toEqual([8, 3]);
  });

  it("the CSRF header and the JSON content type (withCSRFHeaders, the useFulfillOrder pattern)", async () => {
    answers = [ok200([])];
    await submitOnce();
    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(headers).toEqual({ "Content-Type": "application/json", "x-csrf-token": "tok-1" });
  });

  it("`ready` is false until the CSRF token has loaded", async () => {
    mockToken = null;
    const { result, rerender } = renderSubmit();
    expect(result.current.ready).toBe(false);
    mockToken = "tok-2";
    rerender();
    expect(result.current.ready).toBe(true);
  });
});

describe("useUndoFulfilmentSubmit — the outcomes (never a throw)", () => {
  it("200: done, with restoredByKey summed per (itemId, locationId), a bundle entry included", async () => {
    answers = [
      ok200([
        { itemId: "it-1", productId: 501, quantity: 5, locationId: 3, inventoryLogId: 1 },
        { itemId: "it-1", productId: 501, quantity: 2, locationId: 3, inventoryLogId: 2 },
        { itemId: "it-1", productId: 501, quantity: 1, locationId: 4, inventoryLogId: 3 },
        { itemId: "it-2", quantity: 2, locationId: 3, isBundle: true, componentIds: [701, 702] },
      ]),
    ];
    const outcome = await submitOnce();
    expect(outcome).toEqual({
      kind: "done",
      restoredByKey: { "it-1|3": 7, "it-1|4": 1, "it-2|3": 2 },
      ledgerChecked: true,
    });
    expect(restoredKey("it-1", 3)).toBe("it-1|3");
  });

  it("200 with restored: [] is done with an empty map", async () => {
    answers = [ok200([])];
    expect(await submitOnce()).toEqual({ kind: "done", restoredByKey: {}, ledgerChecked: true });
  });

  it("ledgerChecked is read: absent (an older server) → false; anything but true → false", async () => {
    answers = [ok200([{ itemId: "it-1", quantity: 1, locationId: 3 }], {})];
    expect(await submitOnce()).toMatchObject({ kind: "done", ledgerChecked: false });
    answers = [ok200([{ itemId: "it-1", quantity: 1, locationId: 3 }], { ledgerChecked: "true" })];
    expect(await submitOnce()).toMatchObject({ kind: "done", ledgerChecked: false });
  });

  it.each<[string, UndoSubmitOutcome, Answer]>([
    ["409 UNDO_LEDGER_MISMATCH", { kind: "refused", code: "UNDO_LEDGER_MISMATCH", status: 409 }, answer(409, { error: "x", code: "UNDO_LEDGER_MISMATCH" })],
    ["409 UNDO_TOO_LARGE", { kind: "refused", code: "UNDO_TOO_LARGE", status: 409 }, answer(409, { error: "x", code: "UNDO_TOO_LARGE" })],
    ["400 ORDER_CANCELLED", { kind: "refused", code: "ORDER_CANCELLED", status: 400 }, answer(400, { error: "x", code: "ORDER_CANCELLED" })],
    ["400 TOO_MANY_KEYS", { kind: "refused", code: "TOO_MANY_KEYS", status: 400 }, answer(400, { error: "x", code: "TOO_MANY_KEYS" })],
    ["400 VALIDATION_ERROR (the 100-item cap)", { kind: "refused", code: "VALIDATION_ERROR", status: 400 }, answer(400, { error: "x", code: "VALIDATION_ERROR" })],
    ["409 ORDER_GONE", { kind: "refused", code: "ORDER_GONE", status: 409 }, answer(409, { error: "x", code: "ORDER_GONE" })],
    ["404 with no code", { kind: "refused", code: null, status: 404 }, answer(404, { error: "Order not found" })],
    ["404 NOT_FOUND", { kind: "refused", code: "NOT_FOUND", status: 404 }, answer(404, { error: "Resource not found", code: "NOT_FOUND" })],
    ["404 with no JSON", { kind: "refused", code: null, status: 404 }, notJson(404)],
    ["422 with another code", { kind: "refused", code: "SOMETHING_ELSE", status: 422 }, answer(422, { error: "x", code: "SOMETHING_ELSE" })],
    ["429", { kind: "rate-limited" }, answer(429, { error: "x", code: "RATE_LIMITED" })],
    ["401", { kind: "session-ended" }, answer(401, { error: "x" })],
    ["403", { kind: "session-ended" }, answer(403, { error: "x", code: "CSRF_INVALID" })],
    ["500", { kind: "unknown" }, answer(500, { error: "Internal server error" })],
    ["503 BUSY", { kind: "unknown" }, answer(503, { error: "x", code: "BUSY" })],
    ["a network error", { kind: "unknown" }, networkError],
    ["a 400 with no JSON", { kind: "unknown" }, notJson(400)],
    ["a 409 with no code", { kind: "unknown" }, answer(409, { error: "x" })],
    ["a 200 with no JSON (a lost body)", { kind: "unknown" }, notJson(200)],
    ["a 200 with no restored[]", { kind: "unknown" }, answer(200, { success: true })],
    ["a 200 with an unreadable entry", { kind: "unknown" }, ok200([{ itemId: "it-1", quantity: "2", locationId: 3 }])],
    ["a 201", { kind: "unknown" }, answer(201, { restored: [] })],
  ])("%s → %j", async (_name, expected, reply) => {
    answers = [reply];
    expect(await submitOnce()).toEqual(expected);
  });
});

describe("useUndoFulfilmentSubmit — the refresh after each outcome", () => {
  const EXPECTED_KEYS = [
    // invalidateInventoryCaches (it carries the To pack queue)
    ["inventory-variants"],
    ["product-location-quantity"],
    ["inventory-products"],
    ["inventory-logs"],
    ["inventory-transfers"],
    ["products"],
    ["dashboard-metrics"],
    ["dashboard-location-stock"],
    ["workbench-queue"],
    // the undo's own
    ["external-orders"],
    ["external-order", "ord-1"],
    ["workbench-explain"],
    ["fulfillment-validation", "ord-1"],
    ["inventory-current-fast"],
    ["undo-fulfilment", "ord-1"],
  ]
    .map((key) => JSON.stringify(key))
    .sort();

  async function invalidatedAfter(reply: Answer): Promise<string[]> {
    answers = [reply];
    const spy = jest.spyOn(client, "invalidateQueries");
    await submitOnce();
    const keys = spy.mock.calls.map(([filters]) => JSON.stringify((filters as { queryKey: unknown }).queryKey)).sort();
    spy.mockRestore();
    return keys;
  }

  it.each<[string, Answer]>([
    ["done", ok200([{ itemId: "it-1", quantity: 1, locationId: 3 }])],
    ["done with nothing restored", ok200([])],
    ["refused", answer(409, { error: "x", code: "UNDO_LEDGER_MISMATCH" })],
    ["refused 404", answer(404, { error: "Order not found" })],
    ["session-ended", answer(401, {})],
    ["unknown", answer(500, {})],
    ["unknown (a network error)", networkError],
  ])("%s: exactly the listed keys", async (_name, reply) => {
    expect(await invalidatedAfter(reply)).toEqual(EXPECTED_KEYS);
  });

  it("rate-limited: nothing is invalidated", async () => {
    expect(await invalidatedAfter(answer(429, {}))).toEqual([]);
  });

  it("invalidateInventoryCaches already carries ['workbench-queue']", async () => {
    expect(EXPECTED_KEYS).toContain(JSON.stringify(["workbench-queue"]));
  });
});

describe("FR3 (UF-UOC-1): the POST runs on the house write clock", () => {
  /** A POST that never answers, unless its signal aborts it (as a real fetch does). */
  const hung = jest.fn((_url: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => reject(signal.reason ?? new DOMException("aborted", "AbortError")));
    })
  );

  afterEach(() => {
    jest.useRealTimers();
  });

  it("the POST carries a signal; a hung POST settles as `unknown` exactly when MOVE_TIMEOUT_MS passes, and the latch lets go", async () => {
    expect(MOVE_TIMEOUT_MS).toBe(60_000);
    fetchMock.mockImplementation(hung);
    const { result } = renderSubmit();
    jest.useFakeTimers();
    let outcome: UndoSubmitOutcome | undefined;
    let settled = false;
    act(() => {
      void result.current.submit(ITEMS, NOTES).then((o) => {
        outcome = o;
        settled = true;
      });
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0][1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
    expect(result.current.busy).toBe(true);

    await act(async () => {
      jest.advanceTimersByTime(MOVE_TIMEOUT_MS - 1);
    });
    expect(settled).toBe(false);
    expect(result.current.busy).toBe(true);

    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    jest.useRealTimers();
    await waitFor(() => expect(settled).toBe(true));
    expect(outcome).toEqual({ kind: "unknown" });
    expect(result.current.busy).toBe(false);
  });
});

describe("useUndoFulfilmentSubmit — one POST per tap (the latch)", () => {
  it("two submits while the first is in flight send ONE POST; the second resolves undefined", async () => {
    let release: () => void = () => {};
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve({ ok: true, status: 200, json: async () => ({ restored: [], ledgerChecked: true }) } as unknown as Response);
        })
    );
    const { result } = renderSubmit();
    let first: Promise<UndoSubmitOutcome | undefined> = Promise.resolve(undefined);
    let second: Promise<UndoSubmitOutcome | undefined> = Promise.resolve(undefined);
    act(() => {
      first = result.current.submit(ITEMS, NOTES);
      second = result.current.submit(ITEMS, NOTES);
    });
    await waitFor(() => expect(result.current.busy).toBe(true));
    expect(await second).toBeUndefined();
    await act(async () => {
      release();
      await first;
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await first).toEqual({ kind: "done", restoredByKey: {}, ledgerChecked: true });
    expect(result.current.busy).toBe(false);
  });

  it("the latch releases after an outcome: the next tap sends again", async () => {
    answers = [answer(500, {})];
    const { result } = renderSubmit();
    await act(async () => {
      await result.current.submit(ITEMS, NOTES);
    });
    await act(async () => {
      await result.current.submit(ITEMS, NOTES);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
