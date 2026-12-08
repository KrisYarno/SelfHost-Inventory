/** @jest-environment jsdom */
//
// Facelift F0-7 (plan 2026-11-17-facelift-f0, F0-7 + the REV 2 folds) — Orders
// "Load More" loads more.
//
// Before: the query was fixed at page 1, pageSize 50, and "Load More" had no
// handler: with more than 50 orders the button appeared and did nothing, and
// older orders were reachable only by search. Now the page keeps a pageSize
// (start 50); "Load More" raises it by 50 while the current list stays on screen
// and the button reads `Loading…` (disabled). The client caps it at 200 (the
// API's pageSize is unbounded), where the button gives way to a sentence — but
// only when there IS more. Any change of company, status, platform or search
// starts again at 50.

import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

jest.mock("next/link", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const MockLink = React.forwardRef<HTMLAnchorElement, any>(({ children, href, ...r }, ref) => (
    <a ref={ref} href={typeof href === "string" ? href : "#"} {...r}>
      {children}
    </a>
  ));
  MockLink.displayName = "NextLinkMock";
  return { __esModule: true, default: MockLink };
});
// FR3-6: the real-dialog suite below needs a token (the sheet offers Undo only with one).
let mockCsrfToken: string | null = null;
jest.mock("@/hooks/use-csrf", () => ({
  ...jest.requireActual("@/hooks/use-csrf"),
  useCSRF: () => ({ token: mockCsrfToken }),
}));
// The REAL sheet (FR3-6's real-dialog suite only) reads the session and the location.
jest.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { isAdmin: false } }, status: "authenticated" }),
}));
jest.mock("@/contexts/location-context", () => ({
  useLocation: () => ({
    locations: [{ id: 2, name: "Office" }],
    selectedLocation: { id: 2, name: "Office" },
    selectedLocationId: 2,
    isLoading: false,
    loadFailed: false,
    setSelectedLocationId: jest.fn(),
    retryLocations: jest.fn(),
  }),
}));
// Undo fulfilment M2 (UF-OC-10): the page reads `?order=` and closes it with
// `router.replace`. With no param (every suite above the deep-link one) the
// page behaves exactly as before.
let mockSearchParams = new URLSearchParams();
const mockReplace = jest.fn();
jest.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
  usePathname: () => "/orders",
}));
const mockToastError = jest.fn();
jest.mock("sonner", () => ({ toast: { error: (...a: unknown[]) => mockToastError(...a) } }));
// The card opens its order on a click; the sheet renders its order while open
// (undo fulfilment M2's deep-link suite). Neither changes a suite that never
// clicks a card and never sets `?order=`. FR3-6: with `mockRealSheet` set, the
// REAL sheet renders (and with it the real Undo fulfilment dialog).
let mockRealSheet = false;
jest.mock("@/components/orders/external-order-card", () => ({
  ExternalOrderCard: ({ order, onSelect }: { order: { orderNumber: string }; onSelect: (o: unknown) => void }) => (
    <div data-testid="order-card" onClick={() => onSelect(order)}>
      {order.orderNumber}
    </div>
  ),
}));
jest.mock("@/components/orders/external-order-details-sheet", () => {
  const actual = jest.requireActual("@/components/orders/external-order-details-sheet");
  return {
    ExternalOrderDetailsSheet: (p: {
      order: { id: string; orderNumber: string };
      open: boolean;
      onOpenChange: (open: boolean) => void;
    }) =>
      mockRealSheet ? (
        <actual.ExternalOrderDetailsSheet {...p} />
      ) : p.open ? (
        <div data-testid="order-sheet" data-order-id={p.order.id}>
          {p.order.orderNumber}
          <button onClick={() => p.onOpenChange(false)}>close sheet</button>
        </div>
      ) : null,
  };
});
jest.mock("@/components/orders/order-filters", () => ({
  OrderFilters: (p: {
    onCompanyChange: (id: string) => void;
    onStatusChange: (s: string) => void;
    onPlatformChange: (pl: string) => void;
    onSearchChange: (q: string) => void;
  }) => (
    <div>
      <button onClick={() => p.onCompanyChange("c2")}>change company</button>
      <button onClick={() => p.onStatusChange("PENDING")}>change status</button>
      <button onClick={() => p.onPlatformChange("WOOCOMMERCE")}>change platform</button>
      <button onClick={() => p.onSearchChange("10")}>change search</button>
    </div>
  ),
}));

import OrdersPage from "@/app/(app)/orders/page";

const CAP_MESSAGE = "Showing the newest 200 — search or filter to find older orders.";

let totalOrders = 500;
/** When set, every orders request is refused (500). */
let refuseOrders = false;
/** When set, the next orders request hangs until `release()` is called. */
let holdNext = false;
/** F1-7: how `/api/companies/user` answers (`hold` never answers; `held` answers on `releaseCompanies()`). */
let companiesMode: "ok" | "empty" | "refuse" | "hold" | "held" = "ok";
let release: () => void = () => {};
let releaseCompanies: () => void = () => {};
let fetchMock: jest.Mock;

function ordersBody(url: URL) {
  const pageSize = Number(url.searchParams.get("pageSize"));
  const count = Math.min(pageSize, totalOrders);
  return {
    orders: Array.from({ length: count }, (_, i) => ({ id: `o${i + 1}`, orderNumber: `#${i + 1}` })),
    total: totalOrders,
    page: 1,
    pageSize,
    hasMore: totalOrders > pageSize,
  };
}

beforeEach(() => {
  totalOrders = 500;
  holdNext = false;
  refuseOrders = false;
  companiesMode = "ok";
  mockToastError.mockReset();
  fetchMock = jest.fn((input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://x");
    if (url.pathname === "/api/companies/user") {
      if (companiesMode === "hold") return new Promise<Response>(() => {});
      if (companiesMode === "held") {
        return new Promise<Response>((resolve) => {
          releaseCompanies = () =>
            resolve({
              ok: true,
              json: async () => ({ companies: [{ id: "c1", name: "Co 1" }, { id: "c2", name: "Co 2" }] }),
            } as Response);
        });
      }
      if (companiesMode === "refuse") {
        return Promise.resolve({ ok: false, status: 500, json: async () => ({ error: "boom" }) } as Response);
      }
      if (companiesMode === "empty") {
        return Promise.resolve({ ok: true, json: async () => ({ companies: [] }) } as Response);
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ companies: [{ id: "c1", name: "Co 1" }, { id: "c2", name: "Co 2" }] }),
      } as Response);
    }
    if (url.pathname === "/api/orders/external") {
      if (refuseOrders) {
        return Promise.resolve({ ok: false, status: 500, json: async () => ({ error: "boom" }) } as Response);
      }
      const response = { ok: true, json: async () => ordersBody(url) } as Response;
      if (holdNext) {
        holdNext = false;
        return new Promise<Response>((resolve) => {
          release = () => resolve(response);
        });
      }
      return Promise.resolve(response);
    }
    throw new Error(`unexpected fetch ${url.pathname}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

const orderRequests = () =>
  fetchMock.mock.calls
    .map(([u]) => new URL(String(u), "http://x"))
    .filter((u) => u.pathname === "/api/orders/external");
const lastOrderRequest = () => orderRequests()[orderRequests().length - 1];

let qc: QueryClient;
function renderPage() {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <OrdersPage />
    </QueryClientProvider>,
  );
}

/**
 * `count` cards on screen, the default company chosen, AND no orders read in
 * flight (Refresh is disabled while one is). The page first lists the
 * no-company read, then an effect picks the default company and reads again.
 */
async function loaded(count: number) {
  await waitFor(() => {
    expect(lastOrderRequest().searchParams.get("companyId")).not.toBeNull();
    expect(screen.getAllByTestId("order-card")).toHaveLength(count);
    expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
  });
}

describe("F0-7 — Orders Load More", () => {
  it("starts at pageSize 50; a click requests 50 more and keeps the list while it loads", async () => {
    renderPage();
    await loaded(50);
    expect(lastOrderRequest().searchParams.get("pageSize")).toBe("50");
    expect(screen.getByText("Showing 50 of 500 orders")).toBeInTheDocument();

    holdNext = true;
    fireEvent.click(screen.getByRole("button", { name: "Load More" }));

    await waitFor(() => expect(lastOrderRequest().searchParams.get("pageSize")).toBe("100"));
    const busy = await screen.findByRole("button", { name: "Loading…" });
    expect(busy).toBeDisabled();
    expect(screen.getAllByTestId("order-card")).toHaveLength(50);
    expect(screen.queryByRole("button", { name: "Load More" })).toBeNull();

    release();
    await loaded(100);
    expect(screen.getByRole("button", { name: "Load More" })).toBeEnabled();
    expect(screen.getByText("Showing 100 of 500 orders")).toBeInTheDocument();
  });

  it("at the cap of 200 the button gives way to the sentence", async () => {
    renderPage();
    await loaded(50);
    for (const n of [100, 150, 200]) {
      fireEvent.click(screen.getByRole("button", { name: "Load More" }));
      await loaded(n);
    }
    expect(lastOrderRequest().searchParams.get("pageSize")).toBe("200");
    expect(screen.getByText(CAP_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load More" })).toBeNull();
    expect(screen.getByText("Showing 200 of 500 orders")).toBeInTheDocument();
  });

  it("the last click before the cap still reads `Loading…` until the 200 arrive", async () => {
    renderPage();
    await loaded(50);
    for (const n of [100, 150]) {
      fireEvent.click(screen.getByRole("button", { name: "Load More" }));
      await loaded(n);
    }
    holdNext = true;
    fireEvent.click(screen.getByRole("button", { name: "Load More" }));
    expect(await screen.findByRole("button", { name: "Loading…" })).toBeDisabled();
    expect(screen.queryByText(CAP_MESSAGE)).toBeNull();

    release();
    expect(await screen.findByText(CAP_MESSAGE)).toBeInTheDocument();
  });

  it("the cap sentence renders only when there IS more", async () => {
    totalOrders = 200;
    renderPage();
    await loaded(50);
    for (const n of [100, 150, 200]) {
      fireEvent.click(screen.getByRole("button", { name: "Load More" }));
      await loaded(n);
    }
    expect(screen.queryByText(CAP_MESSAGE)).toBeNull();
    expect(screen.queryByRole("button", { name: "Load More" })).toBeNull();
  });

  it.each([
    ["company", "change company"],
    ["status", "change status"],
    ["platform", "change platform"],
    ["search", "change search"],
  ])("a change of %s starts again at pageSize 50", async (_what, button) => {
    renderPage();
    await loaded(50);
    fireEvent.click(screen.getByRole("button", { name: "Load More" }));
    await loaded(100);

    const before = orderRequests().length;
    fireEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(orderRequests().length).toBeGreaterThan(before));
    // the search is debounced: wait for the request that carries it
    if (button === "change search") {
      await waitFor(() => expect(lastOrderRequest().searchParams.get("search")).toBe("10"));
    }
    for (const u of orderRequests().slice(before)) {
      expect(u.searchParams.get("pageSize")).toBe("50");
    }
  });
});

// ---------------------------------------------------------------------------
// Facelift F0 FR1-9 — the error panel only when nothing is loaded
// ---------------------------------------------------------------------------

describe("FR1-9 — Orders after a failed poll", () => {
  it("a failed poll over loaded rows keeps the rows, with no error panel", async () => {
    renderPage();
    await loaded(50);

    refuseOrders = true;
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["external-orders"], type: "active" });
    });
    const active = qc.getQueryCache().findAll({ queryKey: ["external-orders"], type: "active" });
    expect(active.map((q) => q.state.status)).toEqual(["error"]);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    expect(screen.getAllByTestId("order-card")).toHaveLength(50);
    expect(screen.getByText("Showing 50 of 500 orders")).toBeInTheDocument();
    expect(screen.queryByText("Failed to Load Orders")).toBeNull();
    // A failed POLL is not a failed Load More: no Load More toast.
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("a failed first read with nothing loaded still shows the error panel and its Retry", async () => {
    refuseOrders = true;
    renderPage();
    // The no-company read fails first, then the default company's: wait for that.
    await waitFor(() => {
      expect(lastOrderRequest().searchParams.get("companyId")).toBe("c1");
      expect(screen.getByText("Failed to Load Orders")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryAllByTestId("order-card")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Facelift F0 FR1-9, the orchestrator's ruling on the Load More half. Load More
// changes the query key; when the bigger read fails, react-query drops the
// placeholder rows, so the list used to vanish behind the error panel. Now the
// size goes back to what it was (the last SUCCESSFUL list, still cached), the
// operator is told, and Load More is offered again.
// ---------------------------------------------------------------------------

describe("FR1-9 ruling — a failed Load More", () => {
  const activeKeyPageSize = () =>
    (
      qc.getQueryCache().findAll({ queryKey: ["external-orders"], type: "active" })[0]
        ?.queryKey[1] as { pageSize?: number } | undefined
    )?.pageSize;

  it("puts the size back, keeps the previous rows, says so, and offers Load More again", async () => {
    renderPage();
    await loaded(50);

    refuseOrders = true;
    fireEvent.click(screen.getByRole("button", { name: "Load More" }));
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith("Couldn't load more orders — try again."));
    expect(mockToastError).toHaveBeenCalledTimes(1);

    // The 100-row read was asked for, failed, and the list is back at 50.
    expect(orderRequests().some((u) => u.searchParams.get("pageSize") === "100")).toBe(true);
    expect(activeKeyPageSize()).toBe(50);
    expect(screen.getAllByTestId("order-card")).toHaveLength(50);
    expect(screen.getByText("Showing 50 of 500 orders")).toBeInTheDocument();
    expect(screen.queryByText("Failed to Load Orders")).toBeNull();
    const again = screen.getByRole("button", { name: "Load More" });
    expect(again).toBeEnabled();

    // The next click asks for 100 again (from 50), not 150.
    refuseOrders = false;
    fireEvent.click(again);
    await loaded(100);
    expect(lastOrderRequest().searchParams.get("pageSize")).toBe("100");
    expect(mockToastError).toHaveBeenCalledTimes(1);
  });

  it("a successful Load More says nothing", async () => {
    renderPage();
    await loaded(50);
    fireEvent.click(screen.getByRole("button", { name: "Load More" }));
    await loaded(100);
    await act(async () => {});
    expect(mockToastError).not.toHaveBeenCalled();
    expect(activeKeyPageSize()).toBe(100);
  });
});

// ---------------------------------------------------------------------------
// Facelift F1-6 + F1-7 (plan 2026-11-18-facelift-f1 REV 2) — Orders renders
// through the `Page` frame (wide: today's full width, now with a gutter), and
// its two reads say their states through `QueryState`: error only with no
// data, empty only on an answer. The companies read used to treat a FAILED
// read as "No Companies Found".
// ---------------------------------------------------------------------------

const FRAME_WIDE = "px-4 sm:px-6 py-4 mx-auto max-w-none";
const DESCRIPTION = "Manage external orders from Shopify and WooCommerce";

describe("F1-6 — Orders in the Page frame", () => {
  it("renders through Page (wide) with its unchanged title, description and Refresh (labelled) as the action", async () => {
    renderPage();
    await loaded(50);
    const h1 = screen.getByRole("heading", { level: 1, name: "Orders" });
    expect(h1.getAttribute("class")).toBe("text-h2 sm:text-h1 min-w-0");
    const frame = h1.closest("header")!.parentElement as HTMLElement;
    expect(frame.getAttribute("class")).toBe(FRAME_WIDE);
    const description = screen.getByText(DESCRIPTION);
    expect(description).toHaveClass("hidden", "sm:block");
    const refresh = screen.getByRole("button", { name: "Refresh" });
    expect(refresh).toHaveAttribute("aria-label", "Refresh");
    expect(h1.closest("header")).toContainElement(refresh);
  });
});

describe("F1-7 — the companies read", () => {
  it("loading renders inside Page title=Orders (title only), as a status", async () => {
    companiesMode = "hold";
    renderPage();
    const h1 = await screen.findByRole("heading", { level: 1, name: "Orders" });
    expect(h1.closest("header")!.parentElement!.getAttribute("class")).toBe(FRAME_WIDE);
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByText(DESCRIPTION)).toBeNull();
    expect(screen.queryByText("No Companies Found")).toBeNull();
  });

  it("a failed read says `Couldn't load your companies.` with Retry — never `No Companies Found`", async () => {
    companiesMode = "refuse";
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load your companies.");
    expect(screen.queryByText("No Companies Found")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Orders" })).toBeInTheDocument();

    companiesMode = "ok";
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await loaded(50);
    expect(screen.queryByText("Couldn't load your companies.")).toBeNull();
  });

  it("a successful [] says `No Companies Found`, inside Page title=Orders", async () => {
    companiesMode = "empty";
    renderPage();
    expect(await screen.findByText("No Companies Found")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Orders" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("F1-7 — the orders list", () => {
  it("a failed first read is a role=alert panel with the pinned title and text", async () => {
    refuseOrders = true;
    renderPage();
    await waitFor(() => expect(lastOrderRequest().searchParams.get("companyId")).toBe("c1"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Failed to Load Orders");
    expect(alert).toHaveTextContent("Please check your connection and try again");
  });

  it("placeholder [] while the next filter loads is not `No Orders Found`; the empty ANSWER is", async () => {
    totalOrders = 0;
    renderPage();
    await waitFor(() => {
      expect(lastOrderRequest().searchParams.get("companyId")).toBe("c1");
      expect(screen.getByText("No Orders Found")).toBeInTheDocument();
    });

    holdNext = true;
    fireEvent.click(screen.getByRole("button", { name: "change status" }));
    await waitFor(() => expect(lastOrderRequest().searchParams.get("status")).toBe("PENDING"));
    expect(screen.queryByText("No Orders Found")).toBeNull();
    expect(screen.getByText("Showing 0 of 0 orders")).toBeInTheDocument();

    release();
    expect(await screen.findByText("No Orders Found")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Facelift F1-17 (plan 2026-11-18-facelift-f1; F0 GR-10 note, G1-14) — the
// Orders search reset. The page debounces its own search (300 ms) and passes
// the debounced value with `debounceSearch: false`; a NEW search starts again
// at the first 50 in the same render its debounced value changes. Before, each
// keystroke reset the size at once (the list shrank before the search applied),
// and a Load More inside the debounce window sent the new search at the bigger
// size.
// ---------------------------------------------------------------------------

describe("F1-17 — the Orders search reset", () => {
  it("no request carries the new search at the old size (a Load More inside the debounce window)", async () => {
    renderPage();
    await loaded(50);

    // Type, then Load More before the 300 ms debounce has run.
    fireEvent.click(screen.getByRole("button", { name: "change search" }));
    fireEvent.click(screen.getByRole("button", { name: "Load More" }));
    await waitFor(() => expect(lastOrderRequest().searchParams.get("search")).toBe("10"));
    await act(async () => {});

    const withNewSearch = orderRequests().filter((u) => u.searchParams.get("search") === "10");
    expect(withNewSearch.length).toBeGreaterThan(0);
    for (const u of withNewSearch) {
      expect(u.searchParams.get("pageSize")).toBe("50");
    }
    await loaded(50);
  });

  it("a keystroke does not shrink the list before the search applies", async () => {
    renderPage();
    await loaded(50);
    fireEvent.click(screen.getByRole("button", { name: "Load More" }));
    await loaded(100);
    const before = orderRequests().length;

    fireEvent.click(screen.getByRole("button", { name: "change search" }));
    // Still the 100 listed under the old search: nothing has changed yet.
    expect(screen.getAllByTestId("order-card")).toHaveLength(100);
    expect(orderRequests()).toHaveLength(before);

    // The debounced search applies at the first 50, in one request.
    await waitFor(() => expect(lastOrderRequest().searchParams.get("search")).toBe("10"));
    expect(orderRequests().slice(before).map((u) => [u.searchParams.get("search"), u.searchParams.get("pageSize")])).toEqual([
      ["10", "50"],
    ]);
    await loaded(50);
  });
});

// ---------------------------------------------------------------------------
// Facelift FR1-8 (REV 6, OCR-9) — the empty copy keys on the DEBOUNCED search
// and on the active filters. Before, it read the RAW search box (so a keystroke
// flipped the copy over a list that was still the unfiltered answer) and only
// the status (so a platform filter with no orders said "connect a store").
// ---------------------------------------------------------------------------

describe("FR1-8 — the Orders empty copy", () => {
  const FILTERED = "No orders match your current filters. Try adjusting your search or status filter.";
  const CONNECT = /Orders will appear here once you connect a Shopify or WooCommerce store\./;

  async function emptyAnswer() {
    totalOrders = 0;
    renderPage();
    await waitFor(() => {
      expect(lastOrderRequest().searchParams.get("companyId")).toBe("c1");
      expect(screen.getByText("No Orders Found")).toBeInTheDocument();
    });
  }

  it("no filter set: the store-connection copy (unchanged)", async () => {
    await emptyAnswer();
    expect(screen.getByText(CONNECT)).toBeInTheDocument();
    expect(screen.queryByText(FILTERED)).toBeNull();
  });

  it("a platform filter with no orders: the filtered copy, never `connect a store`", async () => {
    await emptyAnswer();
    fireEvent.click(screen.getByRole("button", { name: "change platform" }));
    await waitFor(() => expect(lastOrderRequest().searchParams.get("platform")).toBe("WOOCOMMERCE"));
    expect(await screen.findByText(FILTERED)).toBeInTheDocument();
    expect(screen.queryByText(CONNECT)).toBeNull();
  });

  it("a status filter with no orders: the filtered copy (unchanged)", async () => {
    await emptyAnswer();
    fireEvent.click(screen.getByRole("button", { name: "change status" }));
    await waitFor(() => expect(lastOrderRequest().searchParams.get("status")).toBe("PENDING"));
    expect(await screen.findByText(FILTERED)).toBeInTheDocument();
  });

  it("the search counts once it is the search the list was ASKED for — not on the keystroke", async () => {
    await emptyAnswer();
    fireEvent.click(screen.getByRole("button", { name: "change search" }));
    // Typed, not yet applied: the list is still the unfiltered answer, so the
    // copy is still the unfiltered one.
    expect(screen.getByText(CONNECT)).toBeInTheDocument();
    expect(screen.queryByText(FILTERED)).toBeNull();

    // The debounced search applies, and ITS empty answer is a filtered one.
    await waitFor(() => expect(lastOrderRequest().searchParams.get("search")).toBe("10"));
    expect(await screen.findByText(FILTERED)).toBeInTheDocument();
    expect(screen.queryByText(CONNECT)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Undo fulfilment M2 (plan 2026-12-07-undo-fulfilment REV 1.4, U-7, UF-OC-10)
// — THE DEEP LINK `/orders?order=<id>`. The page opens that order's sheet from
// its OWN read (`useExternalOrder`, `["external-order", id]`), never from the
// loaded list, so an order outside the list still opens. A failed read (a
// missing order, or another company's: one 404) says "That order isn't
// available." and opens nothing. Closing removes the param with
// `router.replace`. A card opens its sheet exactly as before. After an undo,
// the sheet shows fresh data (the dialog invalidates `["external-order", id]`
// and `["external-orders"]`).
// ---------------------------------------------------------------------------

describe("UF-OC-10 — the Orders deep link ?order=<id>", () => {
  const NOT_AVAILABLE = "That order isn't available.";
  /** How `/api/orders/external/<id>` answers. */
  let detail: (id: string) => Promise<Response>;
  /** When set, the list's first order comes back with this number. */
  let freshListNumber: string | null;
  /** Every request, the detail reads included (the list's also reach `fetchMock`). */
  let wrapped: jest.Mock;
  const detailReads = () =>
    wrapped.mock.calls
      .map(([u]) => new URL(String(u), "http://x").pathname)
      .filter((p) => /^\/api\/orders\/external\/[^/]+$/.test(p));

  beforeEach(() => {
    mockReplace.mockReset();
    freshListNumber = null;
    detail = async (id) =>
      ({ ok: true, status: 200, json: async () => ({ id, orderNumber: "7777", items: [] }) }) as unknown as Response;
    const base = fetchMock;
    wrapped = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://x");
      const match = url.pathname.match(/^\/api\/orders\/external\/([^/]+)$/);
      if (match) return detail(match[1]);
      const res = await base(input, init);
      if (url.pathname === "/api/orders/external" && freshListNumber !== null) {
        const body = await res.json();
        body.orders[0] = { ...body.orders[0], orderNumber: freshListNumber };
        return { ok: true, json: async () => body } as Response;
      }
      return res;
    });
    global.fetch = wrapped as unknown as typeof fetch;
  });

  afterEach(() => {
    mockSearchParams = new URLSearchParams();
    mockRealSheet = false;
    mockCsrfToken = null;
  });

  it("opens the sheet for an order NOT in the loaded list, from its own read", async () => {
    mockSearchParams = new URLSearchParams("order=deep-1");
    renderPage();
    await loaded(50);
    const sheet = await screen.findByTestId("order-sheet");
    expect(sheet).toHaveAttribute("data-order-id", "deep-1");
    expect(sheet).toHaveTextContent("7777");
    expect(detailReads()).toContain("/api/orders/external/deep-1");
    expect(orderRequests().every((u) => u.searchParams.get("search") === null)).toBe(true);
  });

  it("a 404 (missing, or another company's): `That order isn't available.` once, and nothing opens", async () => {
    mockSearchParams = new URLSearchParams("order=gone-1");
    detail = async () => ({ ok: false, status: 404, json: async () => ({ error: "Order not found" }) }) as unknown as Response;
    renderPage();
    await loaded(50);
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(NOT_AVAILABLE));
    expect(mockToastError).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("order-sheet")).toBeNull();
  });

  it("closing removes ?order with router.replace (no reload), keeping any other param", async () => {
    mockSearchParams = new URLSearchParams("order=deep-1&foo=bar");
    renderPage();
    await loaded(50);
    await screen.findByTestId("order-sheet");
    fireEvent.click(screen.getByRole("button", { name: "close sheet" }));
    expect(mockReplace).toHaveBeenCalledWith("/orders?foo=bar", { scroll: false });
    expect(screen.queryByTestId("order-sheet")).toBeNull();
  });

  it("closing the only param replaces with the bare path", async () => {
    mockSearchParams = new URLSearchParams("order=deep-1");
    renderPage();
    await loaded(50);
    await screen.findByTestId("order-sheet");
    fireEvent.click(screen.getByRole("button", { name: "close sheet" }));
    expect(mockReplace).toHaveBeenCalledWith("/orders", { scroll: false });
  });

  it("after an undo the deep-linked sheet shows fresh data (the `[\"external-order\", id]` invalidation)", async () => {
    mockSearchParams = new URLSearchParams("order=deep-1");
    renderPage();
    await loaded(50);
    expect(await screen.findByTestId("order-sheet")).toHaveTextContent("7777");
    detail = async (id) =>
      ({ ok: true, status: 200, json: async () => ({ id, orderNumber: "7778", items: [] }) }) as unknown as Response;
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ["external-order", "deep-1"] });
    });
    await waitFor(() => expect(screen.getByTestId("order-sheet")).toHaveTextContent("7778"));
  });

  it("a card still opens its own sheet exactly as before: no detail read, no URL change", async () => {
    renderPage();
    await loaded(50);
    fireEvent.click(screen.getAllByTestId("order-card")[0]);
    const sheet = await screen.findByTestId("order-sheet");
    expect(sheet).toHaveAttribute("data-order-id", "o1");
    expect(detailReads()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "close sheet" }));
    expect(screen.queryByTestId("order-sheet")).toBeNull();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("after an undo a card-opened sheet shows fresh data (the `[\"external-orders\"]` invalidation and the rebind)", async () => {
    renderPage();
    await loaded(50);
    fireEvent.click(screen.getAllByTestId("order-card")[0]);
    expect(await screen.findByTestId("order-sheet")).toHaveTextContent("#1");
    freshListNumber = "#1 fresh";
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ["external-orders"] });
    });
    await waitFor(() => expect(screen.getByTestId("order-sheet")).toHaveTextContent("#1 fresh"));
  });
  // -------------------------------------------------------------------------
  // Undo fulfilment FR3 (UF-UCR-2, UF-UCR-3, UF-UCR-10, UF-UCR-12, UF-UOC-8,
  // UF-UOC-12): the deep link says WHY a read failed, reads only a param of
  // the expected shape, opens only the order it asked for, is never served
  // from the cache, is refreshed through the real dialog after a done undo,
  // and its sheet never remounts when the companies read lands after it.
  // -------------------------------------------------------------------------

  const DEEP_LINK_LOAD_FAILED = "Couldn't load that order. Try again.";
  const SESSION_ENDED = "Your session has ended. Sign in again to continue.";

  it.each<[string, () => Promise<Response>, string]>([
    ["a 401", async () => ({ ok: false, status: 401, json: async () => ({}) }) as unknown as Response, SESSION_ENDED],
    ["a 403", async () => ({ ok: false, status: 403, json: async () => ({}) }) as unknown as Response, SESSION_ENDED],
    ["a 500", async () => ({ ok: false, status: 500, json: async () => ({}) }) as unknown as Response, DEEP_LINK_LOAD_FAILED],
    ["a 502 with no JSON", async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError("<"); } }) as unknown as Response, DEEP_LINK_LOAD_FAILED],
    ["a network error", async () => { throw new TypeError("Failed to fetch"); }, DEEP_LINK_LOAD_FAILED],
    ["a 200 whose body is not JSON", async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("<"); } }) as unknown as Response, DEEP_LINK_LOAD_FAILED],
  ])("[FR3-4] %s: its own sentence, once, and nothing opens", async (_label, answer, sentence) => {
    mockSearchParams = new URLSearchParams("order=deep-1");
    detail = answer;
    renderPage();
    await loaded(50);
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(sentence));
    expect(mockToastError).toHaveBeenCalledTimes(1);
    expect(mockToastError).not.toHaveBeenCalledWith(NOT_AVAILABLE);
    expect(screen.queryByTestId("order-sheet")).toBeNull();
  });

  it.each<[string, string]>([
    ["a path", "../admin"],
    ["a space", "ord 1"],
    ["a query", "ord?x=1"],
    ["an encoded slash", "ord%2F1"],
    ["192 characters", "a".repeat(192)],
  ])("[FR3-5] a malformed param (%s): `That order isn't available.`, and NO read", async (_label, value) => {
    mockSearchParams = new URLSearchParams();
    mockSearchParams.set("order", value);
    renderPage();
    await loaded(50);
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(NOT_AVAILABLE));
    expect(mockToastError).toHaveBeenCalledTimes(1);
    expect(detailReads()).toEqual([]);
    expect(qc.getQueryCache().findAll({ queryKey: ["external-order"] }).filter((q) => q.queryKey[1] !== null)).toEqual([]);
    expect(screen.queryByTestId("order-sheet")).toBeNull();
  });

  it("[FR3-5] the longest well-formed id (191 of A-Z a-z 0-9 _ -) is read", async () => {
    const id = `${"A-z_9".repeat(38)}x`;
    expect(id).toHaveLength(191);
    mockSearchParams = new URLSearchParams(`order=${id}`);
    renderPage();
    await loaded(50);
    expect(await screen.findByTestId("order-sheet")).toHaveAttribute("data-order-id", id);
    expect(detailReads()).toEqual([`/api/orders/external/${id}`]);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ["an object with no id", { orderNumber: "7777", items: [] }],
    ["a numeric id", { id: 7, orderNumber: "7777", items: [] }],
    ["an array", [{ id: "deep-1" }]],
    ["null", null],
    ["another order's id", { id: "deep-2", orderNumber: "7777", items: [] }],
  ])("[FR3-5] a 200 that is not the order asked for (%s) opens nothing, and says it couldn't be loaded", async (_label, body) => {
    mockSearchParams = new URLSearchParams("order=deep-1");
    detail = async () => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
    renderPage();
    await loaded(50);
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(DEEP_LINK_LOAD_FAILED));
    expect(mockToastError).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("order-sheet")).toBeNull();
  });

  it("[FR3-5, UF-UCR-10] the reply's id matches the param case aside: it opens, and the sheet carries the REPLY's id", async () => {
    mockSearchParams = new URLSearchParams("order=DEEP-1");
    detail = async () =>
      ({ ok: true, status: 200, json: async () => ({ id: "deep-1", orderNumber: "7777", items: [] }) }) as unknown as Response;
    renderPage();
    await loaded(50);
    expect(await screen.findByTestId("order-sheet")).toHaveAttribute("data-order-id", "deep-1");
    expect(detailReads()).toEqual(["/api/orders/external/DEEP-1"]);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("[FR3-6, UF-UOC-12] the deep-link read is never served from the cache (staleTime 0)", async () => {
    mockSearchParams = new URLSearchParams("order=deep-1");
    renderPage();
    await loaded(50);
    await screen.findByTestId("order-sheet");
    const query = qc.getQueryCache().find({ queryKey: ["external-order", "deep-1"] })!;
    expect((query.options as { staleTime?: number }).staleTime).toBe(0);
  });

  it("[FR3-6, UF-UOC-12] the sheet does NOT remount when the companies read lands after the order", async () => {
    companiesMode = "held";
    mockSearchParams = new URLSearchParams("order=deep-1");
    renderPage();
    // The order answers first: the sheet opens over the companies' loading frame.
    const sheet = await screen.findByTestId("order-sheet");
    expect(screen.queryAllByTestId("order-card")).toHaveLength(0);
    await act(async () => {
      releaseCompanies();
    });
    await loaded(50);
    expect(screen.getByTestId("order-sheet")).toBe(sheet);
  });

  describe("[FR3-6, UF-UCR-12] after a done undo, the REAL dialog refreshes the deep-linked sheet", () => {
    const deepOrder = (fulfilledQty: number, orderNumber: string) => ({
      id: "deep-1",
      companyId: "c1",
      integrationId: "int-1",
      externalId: "9001",
      orderNumber,
      nativeStatus: "processing",
      internalStatus: "processing",
      total: 1,
      currency: "USD",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      stockedOut: fulfilledQty > 0,
      items: [
        {
          id: "it-0",
          orderId: "deep-1",
          name: "Line",
          quantity: 2,
          fulfilledQty,
          price: 1,
          isMapped: true,
          externalProductId: "p",
          productLink: { internalProductId: 501, internalProduct: { id: 501, name: "Widget" } },
        },
      ],
    });
    const UNDO_REPLY = {
      scope: "ok",
      generatedAt: "2026-12-07T10:00:00.000Z",
      orderId: "deep-1",
      orderNumber: "9001",
      storeName: "Awake",
      cancelled: false,
      lines: [
        {
          itemId: "it-0",
          lineName: "Line",
          productId: 501,
          productName: "Widget",
          components: null,
          locationId: 2,
          locationName: "Office",
          maxUnits: 2,
          isBundle: false,
        },
      ],
      refused: [],
      manualLeg: { units: 0 },
    };
    let undoCalls: string[];

    beforeEach(() => {
      mockRealSheet = true;
      mockCsrfToken = "tok-1";
      undoCalls = [];
      const inner = wrapped;
      wrapped = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://x");
        if (url.pathname === "/api/inventory/current-fast") {
          return { ok: true, status: 200, json: async () => ({ inventory: [{ productId: 501, quantity: 5 }] }) } as unknown as Response;
        }
        if (/^\/api\/orders\/[^/]+\/(undo-fulfilment|unfulfill)$/.test(url.pathname)) {
          undoCalls.push(`${init?.method ?? "GET"} ${url.pathname}`);
          if (url.pathname.endsWith("/unfulfill")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ restored: [{ itemId: "it-0", quantity: 2, locationId: 2 }], ledgerChecked: true }),
            } as unknown as Response;
          }
          return { ok: true, status: 200, json: async () => UNDO_REPLY } as unknown as Response;
        }
        return inner(input, init);
      });
      global.fetch = wrapped as unknown as typeof fetch;
    });

    it("the param differs from the order's id in case, so the dialog's own invalidation misses the read: the sheet's onDone (the page's refresh) re-reads it", async () => {
      mockSearchParams = new URLSearchParams("order=DEEP-1");
      let reply = deepOrder(2, "7777");
      detail = async () => ({ ok: true, status: 200, json: async () => reply }) as unknown as Response;
      renderPage();
      // (The real sheet is modal: the page behind it is aria-hidden, so the list is not waited for by role.)
      await screen.findByText("#7777");
      expect(detailReads()).toEqual(["/api/orders/external/DEEP-1"]);

      fireEvent.click(await screen.findByRole("button", { name: "Undo fulfilment…" }));
      const dialog = await screen.findByRole("dialog", { name: /^Undo fulfilment/ });
      const confirm = await within(dialog).findByRole("button", { name: "Put back 2 units" });
      await waitFor(() => expect(confirm).toBeEnabled());
      // The dialog reads and writes under the REPLY's own id.
      expect(undoCalls).toEqual(["GET /api/orders/deep-1/undo-fulfilment"]);

      reply = deepOrder(0, "7778");
      fireEvent.click(confirm);
      expect(await within(dialog).findByText("Put back 2 units.")).toBeInTheDocument();
      expect(undoCalls).toContain("POST /api/orders/deep-1/unfulfill");
      await waitFor(() => expect(detailReads()).toEqual(["/api/orders/external/DEEP-1", "/api/orders/external/DEEP-1"]));
      // The sheet behind the dialog shows the fresh order.
      await waitFor(() => expect(screen.getByText("#7778")).toBeInTheDocument());
      expect(screen.queryByText("#7777")).toBeNull();
    });
  });
});
