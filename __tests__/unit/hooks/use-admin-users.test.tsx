/** @jest-environment jsdom */
/**
 * Prod fixes 2026-12-07 FR1 (PF-OC-1): a user change refreshes the Companies
 * page's Users column.
 *
 * That column counts a company's ACTIVE members (`deletedAt` null; F-2′), so a
 * membership edit, a user delete and a rejection (both soft-delete the user) all
 * move it. The companies list is cached under `["admin", "companies"]`; before
 * this fix the user mutations in `hooks/use-admin.ts` invalidated only
 * `["admin", "users"]`, so the Users column kept its old count until a reload.
 *
 * Now `useUpdateUser`, `useDeleteUser`, `useBulkDeleteUsers`, `useRejectUser`
 * and `useBulkRejectUsers` invalidate BOTH keys on success. A refused write
 * invalidates neither. The approve hooks flip `isApproved` only (no membership,
 * no `deletedAt`), so they keep invalidating the users alone.
 */

import React from "react";
import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

jest.mock("@/hooks/use-csrf", () => ({
  useCSRF: () => ({ token: "csrf-token", isLoading: false, error: null }),
  withCSRFHeaders: (headers: Record<string, string>, token: string | null) => ({
    ...headers,
    ...(token ? { "x-csrf-token": token } : {}),
  }),
}));

import {
  useAdminCompanies,
  useApproveUser,
  useBulkApproveUsers,
  useBulkDeleteUsers,
  useBulkRejectUsers,
  useDeleteUser,
  useRejectUser,
  useUpdateUser,
} from "@/hooks/use-admin";

let client: QueryClient;
function Harness({ children }: { children: ReactNode }) {
  return React.createElement(QueryClientProvider, { client }, children);
}

const mockFetch = jest.fn();
let companyReads = 0;

beforeEach(() => {
  jest.clearAllMocks();
  companyReads = 0;
  // The app's own freshness window (lib/query-client): an answer is reused for 5 minutes.
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 }, mutations: { retry: false } },
  });
  mockFetch.mockImplementation(async (input: unknown) => {
    const url = new URL(String(input), "http://x");
    if (url.pathname === "/api/admin/companies") {
      companyReads += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ companies: [{ id: "co_a", name: "Awake", slug: "awake", createdAt: "", _count: { users: 2, integrations: 1 } }] }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  });
  global.fetch = mockFetch as unknown as typeof fetch;
});

const refusedResponse = () => ({ ok: false, status: 403, json: async () => ({ error: "Forbidden" }) });

type Mutation = () => { mutateAsync: (v: unknown) => Promise<unknown>; isError: boolean };

/** [hook, how it is called, the request it sends (url, method)] */
const USER_CHANGES = [
  ["useUpdateUser", () => useUpdateUser(), { id: 7, data: { companies: [{ companyId: "co_a" }] } }, "/api/admin/users/7", "PATCH"],
  ["useDeleteUser", () => useDeleteUser(), 7, "/api/admin/users/7", "DELETE"],
  ["useBulkDeleteUsers", () => useBulkDeleteUsers(), [7, 8], "/api/admin/users/bulk-delete", "POST"],
  ["useRejectUser", () => useRejectUser(), { userId: 7, reason: "no" }, "/api/admin/users/7/reject", "DELETE"],
  ["useBulkRejectUsers", () => useBulkRejectUsers(), [7, 8], "/api/admin/users/bulk-reject", "POST"],
] as const;

describe("PF-OC-1 — a user change re-reads the companies list (its Users column)", () => {
  it.each(USER_CHANGES)(
    "%s: success invalidates [\"admin\", \"companies\"], and still [\"admin\", \"users\"]",
    async (_name, hook, arg, url, method) => {
      const invalidate = jest.spyOn(client, "invalidateQueries");
      const { result } = renderHook(hook as Mutation, { wrapper: Harness });

      await act(async () => {
        await result.current.mutateAsync(arg);
      });

      expect(mockFetch).toHaveBeenCalledWith(url, expect.objectContaining({ method }));
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["admin", "users"] });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["admin", "companies"] });
    },
  );

  it.each(USER_CHANGES)(
    "%s: a cached companies answer (within its 5 minutes) is read again after the change",
    async (_name, hook, arg) => {
      // 1. The Companies page reads once, then is left.
      const list = renderHook(() => useAdminCompanies(), { wrapper: Harness });
      await waitFor(() => expect(list.result.current.isSuccess).toBe(true));
      list.unmount();
      expect(companyReads).toBe(1);

      // 2. The Users page changes a user.
      const change = renderHook(hook as Mutation, { wrapper: Harness });
      await act(async () => {
        await change.result.current.mutateAsync(arg);
      });
      change.unmount();

      // 3. Back on the Companies page: the answer is read again, not reused.
      const again = renderHook(() => useAdminCompanies(), { wrapper: Harness });
      await waitFor(() => expect(companyReads).toBe(2));
      await waitFor(() => expect(again.result.current.isFetching).toBe(false));
    },
  );

  it.each(USER_CHANGES)("%s: a refused change invalidates neither list", async (_name, hook, arg) => {
    mockFetch.mockResolvedValue(refusedResponse());
    const invalidate = jest.spyOn(client, "invalidateQueries");
    const { result } = renderHook(hook as Mutation, { wrapper: Harness });

    await act(async () => {
      await result.current.mutateAsync(arg).catch(() => {});
    });
    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(invalidate).not.toHaveBeenCalled();
  });

  it.each([
    ["useApproveUser", () => useApproveUser(), 7],
    ["useBulkApproveUsers", () => useBulkApproveUsers(), [7, 8]],
  ] as const)("%s (no membership or deletedAt change): still invalidates [\"admin\", \"users\"]", async (_name, hook, arg) => {
    const invalidate = jest.spyOn(client, "invalidateQueries");
    const { result } = renderHook(hook as Mutation, { wrapper: Harness });

    await act(async () => {
      await result.current.mutateAsync(arg);
    });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["admin", "users"] });
  });
});
