"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useDebounce } from "./use-debounce";
import type {
  ExternalOrder,
  ExternalOrderFilters,
  ExternalOrdersResponse,
  PlatformType,
  InternalOrderStatus,
} from "@/types/external-orders";

/**
 * Custom hook for fetching external orders with filtering and pagination
 * Follows the same pattern as use-products.ts
 *
 * Facelift F1-17: `debounceSearch: false` reads `filters.search` as given, for a
 * caller that debounces it itself (the Orders page, which resets its page size
 * in the same render its debounced search changes).
 */
export function useExternalOrders(
  filters: ExternalOrderFilters,
  { debounceSearch = true }: { debounceSearch?: boolean } = {}
) {
  const debounced = useDebounce(filters.search || "", 300);
  const debouncedSearch = debounceSearch ? debounced : filters.search || "";

  const queryKey = [
    "external-orders",
    {
      ...filters,
      search: debouncedSearch,
    },
  ];

  return useQuery<ExternalOrdersResponse>({
    queryKey,
    queryFn: async () => {
      const params = new URLSearchParams();

      if (filters.companyId) params.set("companyId", filters.companyId);
      if (filters.platform && filters.platform !== "ALL") params.set("platform", filters.platform);
      if (filters.status && filters.status !== "all") params.set("status", filters.status);
      if (debouncedSearch) params.set("search", debouncedSearch);
      if (filters.page) params.set("page", filters.page.toString());
      if (filters.pageSize) params.set("pageSize", filters.pageSize.toString());
      if (filters.cursor) params.set("cursor", filters.cursor);

      const response = await fetch(`/api/orders/external?${params}`);
      if (!response.ok) {
        throw new Error("Failed to fetch external orders");
      }

      return response.json();
    },
    // Keep previous data while fetching new data (prevents flickering)
    placeholderData: (previousData) => previousData,
    // Auto-refresh every 30 seconds to catch new orders
    refetchInterval: 30 * 1000,
    // Consider data fresh for 10 seconds
    staleTime: 10 * 1000,
  });
}

/**
 * The order detail read's refusal (undo fulfilment FR3, UF-UCR-2): the same
 * message as before, now carrying the HTTP `status`, so a caller can tell a
 * missing order (404) from an ended session (401/403) and from anything else.
 */
export class ExternalOrderReadError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Failed to fetch order details");
    this.name = "ExternalOrderReadError";
    this.status = status;
  }
}

/**
 * Get details for a specific external order.
 *
 * The id is ENCODED into the path (FR3, UF-UCR-3): the Orders deep link hands
 * it a URL-controlled value. A non-ok answer throws `ExternalOrderReadError`
 * with its status. `staleTime` overrides the app default for a caller that
 * must never be served a cached order (the deep link: FR3, UF-UOC-12).
 */
export function useExternalOrder(orderId: string | null, { staleTime }: { staleTime?: number } = {}) {
  return useQuery<ExternalOrder>({
    queryKey: ["external-order", orderId],
    queryFn: async () => {
      if (!orderId) throw new Error("No order ID provided");

      const response = await fetch(`/api/orders/external/${encodeURIComponent(orderId)}`);
      if (!response.ok) {
        throw new ExternalOrderReadError(response.status);
      }

      return response.json();
    },
    enabled: !!orderId,
    ...(staleTime !== undefined ? { staleTime } : {}),
  });
}

/**
 * Hook to get user's companies for filtering.
 *
 * @param membershipsOnly When true, requests `?membershipsOnly=1` so the route returns ONLY the
 *   caller's actual memberships (skipping the zero-membership admin-sees-all convenience). The
 *   analytics company-scope selector passes `true` so the picker equals the rollup source (ER-D3);
 *   the orders page omits the arg, leaving the default (admin-sees-all) behavior unchanged.
 */
export function useUserCompanies(membershipsOnly = false) {
  return useQuery({
    queryKey: ["user-companies", { membershipsOnly }],
    queryFn: async () => {
      const url = membershipsOnly
        ? "/api/companies/user?membershipsOnly=1"
        : "/api/companies/user";
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error("Failed to fetch user companies");
      }
      return response.json();
    },
    // Cache companies data for longer since it changes infrequently
    staleTime: 5 * 60 * 1000, // 5 minutes
  });
}

/**
 * Get order statistics/counts by status
 */
export function useOrderStats(companyId: string | null, platform?: PlatformType | "ALL") {
  return useQuery({
    queryKey: ["order-stats", companyId, platform],
    queryFn: async () => {
      if (!companyId) return null;

      const params = new URLSearchParams();
      params.set("companyId", companyId);
      if (platform && platform !== "ALL") params.set("platform", platform);

      const response = await fetch(`/api/orders/external/stats?${params}`);
      if (!response.ok) {
        throw new Error("Failed to fetch order stats");
      }

      return response.json();
    },
    enabled: !!companyId,
    refetchInterval: 30 * 1000,
  });
}
