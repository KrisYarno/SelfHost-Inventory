/** @jest-environment jsdom */
//
// 2026-12-02 hotfix (prod 96dde77): THE ORDER PANEL ALWAYS LEAVES ROOM FOR
// CLEAR AND COMPLETE. The desktop panel is exactly as tall as the screen. On a
// 1080p screen a full To pack list (its region capped at 40vh) plus the queue
// and the Current Order header outgrew it: the cart shrank to 0 and the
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
    expect(top).toHaveClass("min-h-0", "shrink", "overflow-y-auto");
    expect(top).not.toHaveClass("shrink-0");
    expect(within(top).getByTestId("order-queue-stub")).toBeInTheDocument();
    expect(within(top).getByRole("heading", { name: "Current Order" })).toBeInTheDocument();
    expect(within(top).getByRole("tab", { name: "To pack" })).toBeInTheDocument();
    expect(within(top).getByTestId("to-pack-list-stub")).toBeInTheDocument();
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
