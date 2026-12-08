/** @jest-environment jsdom */
//
// Facelift F1-17 (plan 2026-11-18-facelift-f1; F0 GR-10 note, G1-14) —
// `useExternalOrders` gains `{ debounceSearch = true }`.
//
// The Orders page debounces its own search, so it can reset its page size in
// the same render the debounced value changes; it passes that value with
// `debounceSearch: false`, and the hook must read it AS GIVEN — a second 300 ms
// inside the hook would put the reset and the search in different renders
// again. Every other caller (the workbench's order selector) keeps the hook's
// own debounce, unchanged.

import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as React from "react";

import { ExternalOrderReadError, useExternalOrder, useExternalOrders } from "@/hooks/use-external-orders";
import type { ExternalOrderFilters } from "@/types/external-orders";

let fetchMock: jest.Mock;
beforeEach(() => {
  fetchMock = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ orders: [], total: 0, page: 1, pageSize: 10, hasMore: false }),
  })) as unknown as jest.Mock;
  global.fetch = fetchMock as unknown as typeof fetch;
});

const wrapper = ({ children }: { children: React.ReactNode }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
};

const searches = () =>
  fetchMock.mock.calls.map(([u]) => new URL(String(u), "http://x").searchParams.get("search"));

function renderOrders(options?: { debounceSearch?: boolean }) {
  return renderHook(
    ({ filters }: { filters: ExternalOrderFilters }) => useExternalOrders(filters, options),
    { wrapper, initialProps: { filters: { search: "", pageSize: 10 } } },
  );
}

describe("F1-17 — useExternalOrders' `debounceSearch` option", () => {
  it("`debounceSearch: false`: a new search is read as given — its request goes out at once", async () => {
    const { rerender } = renderOrders({ debounceSearch: false });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    rerender({ filters: { search: "9001", pageSize: 10 } });
    await act(async () => {});
    expect(searches()).toContain("9001");
  });

  it("the default (the workbench's call, unchanged): the hook still debounces 300 ms", async () => {
    const { rerender } = renderOrders();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    rerender({ filters: { search: "9001", pageSize: 10 } });
    await act(async () => {});
    expect(searches()).not.toContain("9001");
    await waitFor(() => expect(searches()).toContain("9001"));
  });
});

// ---------------------------------------------------------------------------
// Undo fulfilment FR3 (UF-UCR-2, UF-UCR-3, UF-UOC-12) — `useExternalOrder`,
// the Orders deep link's read: the id is ENCODED into the path (it is a
// URL-controlled value); a non-ok answer throws `ExternalOrderReadError`
// carrying its status, with the message every caller saw before; a caller may
// set `staleTime` (the deep link: 0), and without it the app default stands.
// ---------------------------------------------------------------------------

describe("FR3 — useExternalOrder", () => {
  let client: QueryClient;
  const own = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  it("encodes the id into the path", async () => {
    fetchMock.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ id: "a b/c?d" }) }));
    const { result } = renderHook(() => useExternalOrder("a b/c?d"), { wrapper: own });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/orders/external/a%20b%2Fc%3Fd");
  });

  it.each([404, 401, 403, 500])("a %i throws ExternalOrderReadError with that status and the old message", async (status) => {
    fetchMock.mockImplementation(async () => ({ ok: false, status, json: async () => ({ error: "x" }) }));
    const { result } = renderHook(() => useExternalOrder("ord-1"), { wrapper: own });
    await waitFor(() => expect(result.current.isError).toBe(true));
    const error = result.current.error;
    expect(error).toBeInstanceOf(ExternalOrderReadError);
    expect(error).toBeInstanceOf(Error);
    expect((error as ExternalOrderReadError).status).toBe(status);
    expect((error as Error).message).toBe("Failed to fetch order details");
  });

  it("`staleTime` is the caller's when given (the deep link's 0), and absent otherwise", async () => {
    fetchMock.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ id: "ord-1" }) }));
    const withStale = renderHook(() => useExternalOrder("ord-1", { staleTime: 0 }), { wrapper: own });
    await waitFor(() => expect(withStale.result.current.isSuccess).toBe(true));
    expect((client.getQueryCache().find({ queryKey: ["external-order", "ord-1"] })!.options as { staleTime?: number }).staleTime).toBe(0);
    withStale.unmount();
    client.clear();

    const without = renderHook(() => useExternalOrder("ord-1"), { wrapper: own });
    await waitFor(() => expect(without.result.current.isSuccess).toBe(true));
    expect((client.getQueryCache().find({ queryKey: ["external-order", "ord-1"] })!.options as { staleTime?: number }).staleTime).toBeUndefined();
  });
});
