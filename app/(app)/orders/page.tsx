"use client";

import {
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Package, RefreshCw, Loader2, Plug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { QueryState } from "@/components/ui/query-state";
import { Page } from "@/components/layout/page";
import { ExternalOrderCard } from "@/components/orders/external-order-card";
import { OrderFilters } from "@/components/orders/order-filters";
import { ExternalOrderDetailsSheet } from "@/components/orders/external-order-details-sheet";
import { DEEP_LINK_LOAD_FAILED } from "@/components/orders/undo-fulfilment-dialog";
import {
  ExternalOrderReadError,
  useExternalOrder,
  useExternalOrders,
  useUserCompanies,
} from "@/hooks/use-external-orders";
import { useCSRF } from "@/hooks/use-csrf";
import { useDebounce } from "@/hooks/use-debounce";
import { SESSION_ENDED_SENTENCE } from "@/hooks/use-workbench-queue";
import { cn } from "@/lib/utils";
import type { ExternalOrder, PlatformType, InternalOrderStatus } from "@/types/external-orders";

// "Load More" asks for 50 more (F0-7). The API's pageSize is unbounded, so the
// client caps it: past 200, search or filter narrows the list instead.
const ORDERS_PAGE_STEP = 50;
const ORDERS_PAGE_CAP = 200;

// Undo fulfilment UF-OC-10 (plan 2026-12-07-undo-fulfilment, "Copy"): a deep
// link to an order that is missing or another company's.
const ORDER_NOT_AVAILABLE = "That order isn't available.";

/**
 * FR3 (UF-UCR-3): the only `?order=` values the page reads. Anything else is
 * never fetched; the page says the order isn't available.
 */
const DEEP_LINK_ID = /^[A-Za-z0-9_-]{1,191}$/;

/**
 * FR3 (UF-UCR-10): a reply opens only when it IS the order the link asked
 * for: an object whose `id` is a string equal to it, case aside.
 */
function isOrderFor(reply: unknown, id: string): reply is ExternalOrder {
  if (typeof reply !== "object" || reply === null) return false;
  const replyId = (reply as { id?: unknown }).id;
  return typeof replyId === "string" && replyId.toLowerCase() === id.toLowerCase();
}

/** FR3 (UF-UCR-2): a failed deep-link read says WHY, by its status. */
function deepLinkFailure(error: unknown): string {
  if (error instanceof ExternalOrderReadError) {
    if (error.status === 404) return ORDER_NOT_AVAILABLE;
    if (error.status === 401 || error.status === 403) return SESSION_ENDED_SENTENCE;
  }
  // Any other status, a network error, a body that does not parse.
  return DEEP_LINK_LOAD_FAILED;
}

export default function OrdersPage() {
  // State for filters
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(null);
  const [platform, setPlatform] = useState<PlatformType | "ALL">("ALL");
  const [status, setStatus] = useState<InternalOrderStatus | "all">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [pageSize, setPageSize] = useState(ORDERS_PAGE_STEP);
  // FR1-9 (ruled): the size the list had before the last Load More, until that
  // bigger read answers. Null when no Load More is outstanding.
  const [loadMoreFrom, setLoadMoreFrom] = useState<number | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<ExternalOrder | null>(null);
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const { token: csrfToken } = useCSRF();

  // THE DEEP LINK (undo fulfilment UF-OC-10, U-7): `?order=<id>` opens that
  // order's sheet from its OWN read (`["external-order", id]`), never from the
  // loaded list, so an order of another company, or older than the list, still
  // opens. Closing removes the param with `router.replace` (no reload). A card
  // still opens its sheet exactly as before, through `selectedOrder`.
  //
  // FR3: the param is URL-controlled, so only an id of the expected shape is
  // read (UF-UCR-3); any other says the order isn't available and fetches
  // nothing. The read is never served from the cache (`staleTime: 0`,
  // UF-UOC-12). Its reply opens the sheet only when it is an order whose `id`
  // is the one asked for, case aside, and from then on the sheet uses the
  // reply's own id (UF-UCR-10). A read that fails says why, once per link, and
  // opens nothing (UF-UCR-2): a 404, the order isn't available; a 401 or 403,
  // the session ended; anything else, or a reply that is not the order, it
  // couldn't be loaded.
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const rawDeepLink = searchParams?.get("order") || null;
  const deepLinkMalformed = rawDeepLink !== null && !DEEP_LINK_ID.test(rawDeepLink);
  const deepLinkId = deepLinkMalformed ? null : rawDeepLink;
  const deepLinkQuery = useExternalOrder(deepLinkId, { staleTime: 0 });
  const deepLinkReply = deepLinkId !== null ? deepLinkQuery.data : undefined;
  const deepLinkOrder =
    deepLinkId !== null && isOrderFor(deepLinkReply, deepLinkId) ? deepLinkReply : null;
  // The sheet closes at once; the param goes with the navigation that follows.
  const [closedDeepLink, setClosedDeepLink] = useState<string | null>(null);
  if (deepLinkId === null && closedDeepLink !== null) setClosedDeepLink(null);
  const deepLinkOpen = deepLinkOrder !== null && closedDeepLink !== deepLinkId;

  const toastedDeepLinkRef = useRef<string | null>(null);
  // What the link says (null: nothing, while it reads or once it opened).
  let deepLinkSentence: string | null = null;
  if (deepLinkMalformed) {
    deepLinkSentence = ORDER_NOT_AVAILABLE;
  } else if (deepLinkId !== null && deepLinkReply === undefined && deepLinkQuery.isError) {
    deepLinkSentence = deepLinkFailure(deepLinkQuery.error);
  } else if (deepLinkReply !== undefined && deepLinkOrder === null) {
    // A 200 that is not the order asked for (no string id, or another id).
    deepLinkSentence = DEEP_LINK_LOAD_FAILED;
  }
  useEffect(() => {
    if (deepLinkSentence === null || toastedDeepLinkRef.current === rawDeepLink) return;
    toastedDeepLinkRef.current = rawDeepLink;
    toast.error(deepLinkSentence);
  }, [deepLinkSentence, rawDeepLink]);

  const closeDeepLink = useCallback(() => {
    setClosedDeepLink(deepLinkId);
    const params = new URLSearchParams(searchParams?.toString() ?? "");
    params.delete("order");
    const query = params.toString();
    const base = pathname ?? "/orders";
    router.replace(query ? `${base}?${query}` : base, { scroll: false });
  }, [deepLinkId, searchParams, pathname, router]);

  // Fetch user's companies
  const companiesQuery = useUserCompanies();
  const companiesData = companiesQuery.data;
  const companies = useMemo(() => companiesData?.companies || [], [companiesData?.companies]);

  // Set default company when companies are loaded
  useEffect(() => {
    if (companies.length > 0 && !selectedCompanyId) {
      setSelectedCompanyId(companies[0].id);
    }
  }, [companies, selectedCompanyId]);

  // Facelift F1-17 (F0 GR-10): the page debounces its own search, and a NEW
  // search starts again at the first 50 in the SAME render its debounced value
  // changes (the stored-previous-value pattern) — a keystroke no longer shrinks
  // the list before the search applies, and no request ever carries the new
  // search at the old size.
  const debouncedSearch = useDebounce(searchQuery, 300);
  const [listedSearch, setListedSearch] = useState(debouncedSearch);
  if (debouncedSearch !== listedSearch) {
    setListedSearch(debouncedSearch);
    setPageSize(ORDERS_PAGE_STEP);
    setLoadMoreFrom(null);
  }

  // Fetch orders with filters
  const ordersQuery = useExternalOrders(
    {
      companyId: selectedCompanyId || undefined,
      platform,
      status,
      search: debouncedSearch,
      page: 1,
      pageSize,
    },
    { debounceSearch: false }
  );
  const { data: ordersData, error: ordersError, refetch, isFetching, isPlaceholderData } = ordersQuery;

  // Memoized so the identity is stable across renders — the rebind effect below
  // depends on `orders`, and a fresh array each render would re-run it endlessly.
  const orders = useMemo(() => ordersData?.orders || [], [ordersData?.orders]);
  const hasMore = ordersData?.hasMore || false;
  const atCap = pageSize >= ORDERS_PAGE_CAP;

  // Any change of what is listed starts again at the first 50. Reset in the
  // handlers (not an effect), so the new filter is never fetched at the old size.
  const resetPageSize = () => {
    setPageSize(ORDERS_PAGE_STEP);
    setLoadMoreFrom(null);
  };
  const handleLoadMore = () => {
    setLoadMoreFrom(pageSize);
    setPageSize((size) => Math.min(size + ORDERS_PAGE_STEP, ORDERS_PAGE_CAP));
  };

  // FR1-9 (orchestrator ruling): Load More asks under a NEW query key, and when
  // that read fails react-query drops the placeholder rows — the list would
  // vanish behind the error panel. So a failed Load More puts the size back:
  // the key returns to the last SUCCESSFUL list (still cached), the operator is
  // told, and Load More is offered again. A layout effect, so the failed key's
  // empty render is never painted. A failed POLL is not this: it keeps its rows.
  useLayoutEffect(() => {
    if (loadMoreFrom === null) return;
    if (ordersError && ordersData === undefined) {
      setPageSize(loadMoreFrom);
      setLoadMoreFrom(null);
      toast.error("Couldn't load more orders — try again.");
    } else if (ordersData !== undefined && !isPlaceholderData) {
      setLoadMoreFrom(null);
    }
  }, [loadMoreFrom, ordersError, ordersData, isPlaceholderData]);
  const handleCompanyChange = (companyId: string) => {
    setSelectedCompanyId(companyId);
    resetPageSize();
  };
  const handlePlatformChange = (next: PlatformType | "ALL") => {
    setPlatform(next);
    resetPageSize();
  };
  const handleStatusChange = (next: InternalOrderStatus | "all") => {
    setStatus(next);
    resetPageSize();
  };
  // F1-17: the size resets when the DEBOUNCED search changes (above), not here.
  const handleSearchChange = (query: string) => {
    setSearchQuery(query);
  };

  // Handle order selection
  const handleOrderSelect = useCallback((order: ExternalOrder) => {
    setSelectedOrder(order);
    setIsSheetOpen(true);
  }, []);

  // Handle refresh
  const handleRefresh = useCallback(async () => {
    await refetch();
  }, [refetch]);

  const { refetch: refetchDeepLink } = deepLinkQuery;
  const handleDeepLinkRefresh = useCallback(async () => {
    await Promise.all([refetchDeepLink(), refetch()]);
  }, [refetchDeepLink, refetch]);

  const deepLinkSheet = deepLinkOrder && (
    <ExternalOrderDetailsSheet
      order={deepLinkOrder}
      open={deepLinkOpen}
      onOpenChange={(open) => {
        if (!open) closeDeepLink();
      }}
      onRefresh={handleDeepLinkRefresh}
      csrfToken={csrfToken || undefined}
    />
  );

  // Issue 1b fix: when the orders list refetches, find the currently-selected
  // order in the new list and rebind selectedOrder to the fresh version.
  // Without this, the detail sheet keeps rendering stale data after a mapping
  // / fulfillment / recheck even though the underlying list updated.
  useEffect(() => {
    if (!selectedOrder) return;
    const fresh = orders.find((o) => o.id === selectedOrder.id);
    if (fresh && fresh !== selectedOrder) {
      setSelectedOrder(fresh);
    }
  }, [orders, selectedOrder]);

  // Facelift F1-7: the companies read says its own states inside the page
  // frame — loading, a failed read (never "no companies"), and an ANSWER of
  // none. A list with companies renders the page below.
  //
  // FR3 (UF-UOC-12): the deep-linked sheet sits at ONE position, beside
  // either frame, so the companies read landing after the order never
  // remounts it (both returns give [frame, sheet]).
  const withDeepLinkSheet = (frame: ReactNode) => (
    <>
      {frame}
      {deepLinkSheet}
    </>
  );

  if (companies.length === 0) {
    return withDeepLinkSheet(
      <Page title="Orders" width="wide">
        <QueryState
          query={companiesQuery}
          skeleton={
            <div className="flex items-center justify-center min-h-[400px]">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          }
          isEmpty={(data) => (data?.companies ?? []).length === 0}
          empty={
            <div className="flex flex-col items-center justify-center min-h-[400px] text-center px-4">
              <Package className="h-16 w-16 text-muted-foreground/50 mb-4" />
              <h2 className="text-2xl font-semibold mb-2">No Companies Found</h2>
              <p className="text-muted-foreground max-w-md">
                You need to be associated with a company to view orders. Please contact your administrator.
              </p>
            </div>
          }
          errorText="Couldn't load your companies."
        >
          {() => null}
        </QueryState>
      </Page>
    );
  }

  return withDeepLinkSheet(
    <Page
      title="Orders"
      description="Manage external orders from Shopify and WooCommerce"
      width="wide"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={handleRefresh}
          disabled={isFetching}
          className="gap-2"
          aria-label="Refresh"
        >
          <RefreshCw className={cn("h-4 w-4", isFetching && "animate-spin")} />
          <span className="hidden sm:inline">Refresh</span>
        </Button>
      }
    >
      <div className="space-y-6">
        {/* Filters */}
        <OrderFilters
          companies={companies}
          selectedCompanyId={selectedCompanyId}
          onCompanyChange={handleCompanyChange}
          platform={platform}
          onPlatformChange={handlePlatformChange}
          status={status}
          onStatusChange={handleStatusChange}
          searchQuery={searchQuery}
          onSearchChange={handleSearchChange}
        />

        {/* Orders List — F1-7: error only with nothing loaded (the list polls
            every 30 s, and a failed poll over loaded rows keeps the rows); empty
            only on an answer, never on placeholder rows. */}
        <div className="space-y-4">
          <QueryState
            query={ordersQuery}
            skeleton={
              <div className="space-y-3">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-32 w-full rounded-lg" />
                ))}
              </div>
            }
            isEmpty={(data) => (data.orders ?? []).length === 0}
            empty={
              <div className="flex flex-col items-center justify-center py-16 text-center">
                <div className="rounded-2xl bg-muted/50 p-6 mb-6">
                  <Package className="h-16 w-16 text-muted-foreground/40" />
                </div>
                <h3 className="text-h3 mb-2">No Orders Found</h3>
                {/* Facelift FR1-8 (OCR-9): keyed on the search the list was
                    ASKED for (the debounced one), the status and the platform —
                    the store-connection copy only when none is set. */}
                {debouncedSearch || status !== "all" || platform !== "ALL" ? (
                  <p className="text-body text-muted-foreground max-w-sm">
                    No orders match your current filters. Try adjusting your search or status filter.
                  </p>
                ) : (
                  <>
                    <p className="text-body text-muted-foreground max-w-sm mb-6">
                      Orders will appear here once you connect a Shopify or WooCommerce store.
                      Set up an integration to start syncing orders automatically.
                    </p>
                    <Button asChild variant="outline">
                      <Link href="/admin/integrations">
                        <Plug className="h-4 w-4 mr-2" />
                        Set Up Integration
                      </Link>
                    </Button>
                  </>
                )}
              </div>
            }
            errorTitle="Failed to Load Orders"
            errorText="Please check your connection and try again"
          >
            {() => (
              <>
                <div className="grid gap-3 grid-cols-1 lg:grid-cols-2 xl:grid-cols-3">
                  {orders.map((order) => (
                    <ExternalOrderCard
                      key={order.id}
                      order={order}
                      onSelect={handleOrderSelect}
                    />
                  ))}
                </div>

                {/* Load More: 50 more per click, the current list kept on screen
                    while the bigger page loads; at the cap, a sentence instead. */}
                {hasMore &&
                  (atCap && !isPlaceholderData ? (
                    <p className="pt-4 text-center text-sm text-muted-foreground">
                      Showing the newest 200 — search or filter to find older orders.
                    </p>
                  ) : (
                    <div className="flex justify-center pt-4">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={isPlaceholderData}
                        onClick={handleLoadMore}
                      >
                        {isPlaceholderData ? "Loading…" : "Load More"}
                      </Button>
                    </div>
                  ))}

                {/* Results summary */}
                <div className="text-center text-sm text-muted-foreground py-4">
                  Showing {orders.length} of {ordersData?.total || 0} orders
                </div>
              </>
            )}
          </QueryState>
        </div>

        {/* Order Details Sheet */}
        {selectedOrder && (
          <ExternalOrderDetailsSheet
            order={selectedOrder}
            open={isSheetOpen}
            onOpenChange={setIsSheetOpen}
            onRefresh={handleRefresh}
            csrfToken={csrfToken || undefined}
          />
        )}
      </div>
    </Page>
  );
}
