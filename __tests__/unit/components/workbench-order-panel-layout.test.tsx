/** @jest-environment jsdom */
//
// 2026-12-02 hotfix (prod 96dde77): THE ORDER PANEL ALWAYS LEAVES ROOM FOR
// CLEAR AND COMPLETE. The desktop panel is exactly as tall as the screen. On a
// 1080p screen a full To pack list (its region then capped at 40vh) plus the
// queue and the Current Order header outgrew it: the cart shrank to 0 and the
// actions were pushed below the edge, clipped by the section's
// overflow-hidden, with nothing that could scroll to them. Measured on dev in
// a real browser (1920x940, a full list): Complete's bottom at 1016 px on a
// 940 px screen; with this layout, 924 and visible at 1920x940/1000,
// 1536x730, 1366x650 and the stacked 900x1000/1000x700.
//
// jsdom has no layout, so this suite pins the STRUCTURE that the browser
// measurement proved: the queue and the current order share one block that
// may shrink and scroll (min-h-0, overflow-y-auto); the cart keeps a floor
// (min-h-32) and takes the spare room (flex-1); the actions never shrink
// (shrink-0) and are not inside the scrolling block; the panel itself may
// shrink (min-h-0) so the stacked tablet layout fits too, and scrolls itself
// only when even the cart's floor and the actions do not fit (very high zoom;
// review G1-3).
//
// F3 PANEL-1 (plan REV 1.1): one scroll area. The hotfix left the list (then
// capped at 40vh) scrolling INSIDE the scrolling top block. Now a flex column
// runs from the top block down to the list's region: the top block, the
// Current Order block, the Tabs root and the To pack panel are each a flex
// column with min-h-0, so the region (pinned with ToPackList's own suite)
// fills the free space and is the part that shrinks and scrolls. The To pack
// panel is a flex column only while active (data-[state=active]:flex, never a
// bare flex: Radix keeps the inactive panel mounted with `hidden`, which a
// bare flex would override; G1-2); the Manual panel is unchanged. The border
// and the paint sit on the top block, the scroller (G1-3), and it never
// scrolls sideways (overflow-x-hidden, PANEL-4).

import * as React from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }),
}));
jest.mock("@/hooks/use-csrf", () => ({
  useCSRF: () => ({ token: "test-csrf", isLoading: false, error: null, refreshToken: jest.fn() }),
  withCSRFHeaders: (h: Record<string, string>) => ({ ...h, "x-csrf-token": "test-csrf" }),
}));
jest.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { isAdmin: false } } }),
}));
jest.mock("@/contexts/location-context", () => ({
  useLocation: () => ({
    selectedLocationId: 1,
    selectedLocation: { id: 1, name: "Main" },
    locations: [{ id: 1, name: "Main" }],
    isLoading: false,
    loadFailed: false,
  }),
}));
jest.mock("@/hooks/use-low-stock-default", () => ({ useLowStockDefault: () => 10 }));
jest.mock("sonner", () => {
  const toast = jest.fn() as jest.Mock & Record<string, jest.Mock>;
  toast.error = jest.fn();
  toast.success = jest.fn();
  toast.info = jest.fn();
  toast.warning = jest.fn();
  toast.message = jest.fn();
  toast.dismiss = jest.fn();
  return { toast };
});
jest.mock("@/hooks/use-inventory-products", () => ({
  useInventoryProducts: () => ({
    data: [{ id: 501, name: "Widget 10mg", currentQuantity: 10 }],
    isLoading: false,
    isPlaceholderData: false,
    isSuccess: true,
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  }),
}));
jest.mock("@/components/workbench/to-pack-list", () => ({
  ToPackList: () => <div data-testid="to-pack-list-stub" />,
}));
jest.mock("@/components/workbench/complete-order-dialog", () => ({ CompleteOrderDialog: () => null }));
jest.mock("@/components/workbench/order-queue", () => ({
  OrderQueue: () => <div data-testid="order-queue-stub" />,
}));
jest.mock("@/components/workbench/mobile-cart-sheet", () => ({ MobileCartSheet: () => null }));

import WorkbenchPage from "@/app/(app)/workbench/page";

const setWidth = (width: number) =>
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WorkbenchPage />
    </QueryClientProvider>,
  );

beforeEach(() => {
  setWidth(1024);
  localStorage.clear();
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })) as unknown as typeof fetch;
});
afterAll(() => setWidth(1024));

describe("hotfix 2026-12-02 — the desktop order panel always leaves room for Clear and Complete", () => {
  it("the panel may shrink (and scrolls only as a last resort), and holds exactly three blocks in order: top, cart, actions", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("to-pack-list-stub")).toBeInTheDocument());
    const panel = screen.getByTestId("order-panel");
    expect(panel).toHaveClass("flex", "flex-col", "min-h-0", "overflow-y-auto", "lg:w-96");
    expect(Array.from(panel.children)).toEqual([
      screen.getByTestId("order-panel-top"),
      screen.getByTestId("order-panel-cart"),
      screen.getByTestId("order-panel-actions"),
    ]);
  });

  it("the top block holds the queue and the current order (with To pack), and is the part that scrolls", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("to-pack-list-stub")).toBeInTheDocument());
    const top = screen.getByTestId("order-panel-top");
    // PANEL-1: a flex column that owns the border and the paint (G1-3) and
    // never scrolls sideways (PANEL-4).
    expect(top).toHaveClass(
      "flex",
      "flex-col",
      "min-h-0",
      "shrink",
      "overflow-y-auto",
      "overflow-x-hidden",
      "border-b",
      "bg-background",
    );
    expect(top).not.toHaveClass("shrink-0");
    expect(within(top).getByTestId("order-queue-stub")).toBeInTheDocument();
    expect(within(top).getByRole("heading", { name: "Current Order" })).toBeInTheDocument();
    expect(within(top).getByRole("tab", { name: "To pack" })).toBeInTheDocument();
    expect(within(top).getByTestId("to-pack-list-stub")).toBeInTheDocument();
  });

  it("PANEL-1: a min-h-0 flex column runs from the top block to the To pack panel; the Manual panel is unchanged", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("to-pack-list-stub")).toBeInTheDocument());
    const top = screen.getByTestId("order-panel-top");

    // The queue and the Current Order block are the top block's two children,
    // in that order.
    expect(Array.from(top.children)).toEqual([
      screen.getByTestId("order-queue-stub"),
      within(top).getByRole("heading", { name: "Current Order" }).parentElement,
    ]);

    // The Current Order block: a flex column that may shrink; the border and
    // the paint moved to the top block (G1-3).
    const currentOrder = within(top).getByRole("heading", { name: "Current Order" }).parentElement as HTMLElement;
    expect(currentOrder.parentElement).toBe(top);
    expect(currentOrder).toHaveClass("p-4", "flex", "min-h-0", "flex-col");
    expect(currentOrder).not.toHaveClass("border-b");
    expect(currentOrder).not.toHaveClass("bg-background");

    // The Tabs root (the tab list's parent): a flex column that may shrink.
    const tabsRoot = within(top).getByRole("tablist").parentElement as HTMLElement;
    expect(tabsRoot.parentElement).toBe(currentOrder);
    expect(tabsRoot).toHaveClass("flex", "min-h-0", "flex-col");

    // The To pack panel: a flex column only while active, never a bare flex.
    const toPackPanel = screen.getByTestId("to-pack-list-stub").parentElement as HTMLElement;
    expect(toPackPanel).toHaveAttribute("role", "tabpanel");
    expect(toPackPanel.parentElement).toBe(tabsRoot);
    expect(toPackPanel).toHaveAttribute("data-state", "active");
    expect(toPackPanel).toHaveClass("min-h-0", "flex-col", "data-[state=active]:flex");
    expect(toPackPanel).not.toHaveClass("flex");

    // The Manual panel: mounted but hidden while To pack is active, and its
    // classes are TabsContent's own (no flex of any kind).
    const manualTab = within(top).getByRole("tab", { name: "Manual" });
    const manualPanel = document.getElementById(manualTab.getAttribute("aria-controls") ?? "") as HTMLElement;
    expect(manualPanel).not.toBeNull();
    expect(manualPanel.parentElement).toBe(tabsRoot);
    expect(manualPanel).toHaveAttribute("hidden");
    expect(manualPanel.className).not.toMatch(/flex|min-h-0/);
  });

  it("the cart keeps a floor and takes the spare room", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("to-pack-list-stub")).toBeInTheDocument());
    expect(screen.getByTestId("order-panel-cart")).toHaveClass("flex-1", "min-h-32", "overflow-hidden");
  });

  it("the actions never shrink and sit outside the scrolling block, with Clear and Complete in them", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("to-pack-list-stub")).toBeInTheDocument());
    const actions = screen.getByTestId("order-panel-actions");
    expect(actions).toHaveClass("shrink-0");
    expect(screen.getByTestId("order-panel-top")).not.toContainElement(actions);
    expect(within(actions).getByRole("button", { name: /Clear/ })).toBeInTheDocument();
    expect(within(actions).getByRole("button", { name: /^Complete & (Deduct|Fulfill)$/ })).toBeInTheDocument();
  });

  it("the phone has no side panel (its cart is the sheet)", async () => {
    setWidth(375);
    renderPage();
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    expect(screen.queryByTestId("order-panel")).toBeNull();
  });
});
