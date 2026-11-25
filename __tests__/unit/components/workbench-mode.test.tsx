/** @jest-environment jsdom */
//
// Facelift F3 S1, plan REV 4 M3-4 (R2-15, G1-11, OC-10; spec §4.1) — THE MODE.
// A page-level suite (there is no mode hook).
//
//   - the tabs read To pack | Manual, To pack first, with the values unchanged
//     (`wc-order`, `manual`);
//   - on mount, work the store already holds (a selected order, a cart, a
//     typed reference, a queue of them) keeps its mode; only an empty
//     workbench takes the mode this device saved (`workbench.mode`, through
//     getJSON/setJSON), To pack by default, and anything else saved there is
//     ignored;
//   - the tabs render only once the mode is resolved: the server's HTML has
//     none;
//   - every user tab change is written;
//   - clearing an order keeps the mode, and after a store completion the
//     typed-reference queue does not advance.

import * as React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

type ListProps = { onClear: () => void };
let listProps: ListProps | null;
jest.mock("@/components/workbench/to-pack-list", () => ({
  ToPackList: (props: ListProps) => {
    listProps = props;
    return null;
  },
}));
type CompletionArgs = Parameters<
  NonNullable<
    React.ComponentProps<typeof import("@/components/workbench/complete-order-dialog").CompleteOrderDialog>["onSuccess"]
  >
>[0];
let dialogProps: { onSuccess?: (args: CompletionArgs) => void } | null;
jest.mock("@/components/workbench/complete-order-dialog", () => ({
  CompleteOrderDialog: (props: { onSuccess?: (args: CompletionArgs) => void }) => {
    dialogProps = props;
    return null;
  },
}));
jest.mock("@/components/workbench/order-queue", () => ({ OrderQueue: () => null }));
jest.mock("@/components/workbench/mobile-cart-sheet", () => ({ MobileCartSheet: () => null }));

import WorkbenchPage from "@/app/(app)/workbench/page";
import { useWorkbench } from "@/hooks/use-workbench";
import type { ExternalOrder } from "@/types/external-orders";
import type { ProductWithQuantity } from "@/types/product";

const ORDER = {
  id: "ord-1",
  companyId: "co-1",
  integrationId: "int-1",
  externalId: "9001",
  orderNumber: "9001",
  total: 1,
  customerName: "Ada L",
  internalStatus: "processing",
  nativeStatus: "processing",
  items: [
    {
      id: "l-1",
      orderId: "ord-1",
      externalItemId: null,
      externalProductId: "wc-1",
      externalVariantId: null,
      name: "Widget 10mg",
      variantName: null,
      sku: null,
      quantity: 1,
      fulfilledQty: 0,
      price: 10,
      productLinkId: "pl-1",
      isMapped: true,
      productLink: { internalProductId: 501, internalProduct: { id: 501 } },
    },
  ],
} as unknown as ExternalOrder;
const ROWS = [{ id: 501, name: "Widget 10mg", currentQuantity: 10 }] as unknown as ProductWithQuantity[];

const setWidth = (width: number) =>
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });

const ui = () => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <WorkbenchPage />
  </QueryClientProvider>
);
const renderPage = () => render(ui());

const tab = (name: string) => screen.getByRole("tab", { name });
const saved = () => localStorage.getItem("workbench.mode");

beforeEach(() => {
  jest.clearAllMocks();
  listProps = null;
  dialogProps = null;
  setWidth(1024);
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })) as unknown as typeof fetch;
  act(() => {
    useWorkbench.getState().clearOrder();
    useWorkbench.getState().clearQueue();
    useWorkbench.setState({ orderSource: "manual" });
  });
  localStorage.clear();
});

afterAll(() => setWidth(1024));

describe("M3-4 — the tabs: To pack | Manual, To pack first, values unchanged", () => {
  it.each<[string, number]>([
    ["desktop", 1024],
    ["phone", 375],
  ])("%s", async (_label, width) => {
    setWidth(width);
    renderPage();
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["To pack", "Manual"]);
    expect(screen.queryByRole("tab", { name: "From Order" })).toBeNull();
    // The values are the store's own: To pack is `wc-order`.
    expect(tab("To pack")).toHaveAttribute("aria-selected", "true");
    expect(useWorkbench.getState().orderSource).toBe("wc-order");
  });
});

describe("M3-4 (R2-15) — the mode on mount", () => {
  it("an empty workbench with nothing saved opens on To pack (the default)", () => {
    renderPage();
    expect(useWorkbench.getState().orderSource).toBe("wc-order");
    expect(tab("To pack")).toHaveAttribute("aria-selected", "true");
    // Nothing is written on mount: only a user's tab change is.
    expect(saved()).toBeNull();
  });

  it("saved 'manual': an empty workbench opens on Manual", () => {
    localStorage.setItem("workbench.mode", JSON.stringify("manual"));
    act(() => {
      useWorkbench.setState({ orderSource: "wc-order" });
    });
    renderPage();
    expect(useWorkbench.getState().orderSource).toBe("manual");
    expect(tab("Manual")).toHaveAttribute("aria-selected", "true");
  });

  it("saved 'to-pack': an empty workbench opens on To pack", () => {
    localStorage.setItem("workbench.mode", JSON.stringify("to-pack"));
    renderPage();
    expect(useWorkbench.getState().orderSource).toBe("wc-order");
  });

  it.each<[string, string]>([
    ["an unknown word", JSON.stringify("wc-order")],
    ["a number", "7"],
    ["not JSON at all", "manual"],
  ])("saved %s: ignored, To pack", (_label, raw) => {
    localStorage.setItem("workbench.mode", raw);
    renderPage();
    expect(useWorkbench.getState().orderSource).toBe("wc-order");
  });

  it("a selected order keeps its mode over a saved 'manual'", () => {
    localStorage.setItem("workbench.mode", JSON.stringify("manual"));
    act(() => {
      useWorkbench.getState().selectExternalOrder(ORDER, ROWS, 1);
    });
    renderPage();
    const state = useWorkbench.getState();
    expect(state.orderSource).toBe("wc-order");
    expect(state.selectedExternalOrder?.id).toBe("ord-1");
    expect(state.orderItems).toHaveLength(1);
  });

  it.each<[string, () => void]>([
    [
      "a manual cart",
      () => useWorkbench.getState().addItem(ROWS[0], 1, "manual"),
    ],
    ["a typed reference", () => useWorkbench.getState().setOrderReference("REF-1")],
    [
      "a queue of typed references",
      () => useWorkbench.setState({ orderQueue: ["NEXT-1"] }),
    ],
  ])("%s keeps Manual over a saved 'to-pack', and loses nothing", (_label, holdWork) => {
    localStorage.setItem("workbench.mode", JSON.stringify("to-pack"));
    act(() => holdWork());
    const before = useWorkbench.getState();
    renderPage();
    const after = useWorkbench.getState();
    expect(after.orderSource).toBe("manual");
    expect(after.orderItems).toEqual(before.orderItems);
    expect(after.orderReference).toBe(before.orderReference);
    expect(after.orderQueue).toEqual(before.orderQueue);
    expect(tab("Manual")).toHaveAttribute("aria-selected", "true");
  });

  it("a whitespace-only reference is not work: the saved mode applies", () => {
    localStorage.setItem("workbench.mode", JSON.stringify("to-pack"));
    act(() => {
      useWorkbench.getState().setOrderReference("   ");
    });
    renderPage();
    expect(useWorkbench.getState().orderSource).toBe("wc-order");
  });
});

describe("M3-4 (R2-15) — the tabs render only once the mode is resolved", () => {
  it("the server's HTML has no tabs, and no Manual selection", () => {
    // The layout effect never runs on the server: that render is the one
    // that must not show a mode.
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
    // The server renderer's browser build wants TextEncoder, which jsdom lacks.
    Object.assign(globalThis, { TextEncoder: jest.requireActual("util").TextEncoder });
    const { renderToString } = jest.requireActual<typeof import("react-dom/server")>("react-dom/server");
    const html = renderToString(ui());
    consoleError.mockRestore();
    expect(html).not.toContain('role="tab"');
    expect(html).not.toContain("Manual");
    expect(html).not.toContain("To pack");
  });
});

describe("M3-4 — every user tab change is written", () => {
  it("Manual, then To pack: the saved mode follows each", () => {
    renderPage();
    fireEvent.mouseDown(tab("Manual"));
    expect(useWorkbench.getState().orderSource).toBe("manual");
    expect(saved()).toBe(JSON.stringify("manual"));

    fireEvent.mouseDown(tab("To pack"));
    expect(useWorkbench.getState().orderSource).toBe("wc-order");
    expect(saved()).toBe(JSON.stringify("to-pack"));
  });

  it("the next mount reads it back", () => {
    const first = renderPage();
    fireEvent.mouseDown(tab("Manual"));
    first.unmount();
    act(() => {
      useWorkbench.setState({ orderSource: "wc-order" });
    });
    renderPage();
    expect(useWorkbench.getState().orderSource).toBe("manual");
  });

  it("a storage that throws degrades to the default, and the tab still changes", () => {
    const getItem = jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    const setItem = jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    renderPage();
    expect(useWorkbench.getState().orderSource).toBe("wc-order");
    fireEvent.mouseDown(tab("Manual"));
    expect(useWorkbench.getState().orderSource).toBe("manual");
    getItem.mockRestore();
    setItem.mockRestore();
  });
});

describe("M3-4 (G1-11, OC-10) — clearing keeps the mode; a store completion does not advance the queue", () => {
  it("clearExternalOrder (the banner's X): still To pack", async () => {
    act(() => {
      useWorkbench.getState().selectExternalOrder(ORDER, ROWS, 1);
    });
    renderPage();
    await waitFor(() => expect(listProps).not.toBeNull());
    act(() => {
      listProps!.onClear();
    });
    expect(useWorkbench.getState().selectedExternalOrder).toBeNull();
    expect(useWorkbench.getState().orderSource).toBe("wc-order");
    expect(tab("To pack")).toHaveAttribute("aria-selected", "true");
  });

  it("clearOrder (the page's Clear): still To pack", () => {
    const confirmSpy = jest.spyOn(window, "confirm").mockReturnValue(true);
    act(() => {
      useWorkbench.getState().selectExternalOrder(ORDER, ROWS, 1);
    });
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(confirmSpy).toHaveBeenCalled();
    expect(useWorkbench.getState().selectedExternalOrder).toBeNull();
    expect(useWorkbench.getState().orderSource).toBe("wc-order");
    expect(tab("To pack")).toHaveAttribute("aria-selected", "true");
    confirmSpy.mockRestore();
  });

  it("after a store completion the typed-reference queue does not advance, and the mode stays", async () => {
    act(() => {
      useWorkbench.getState().selectExternalOrder(ORDER, ROWS, 1);
      useWorkbench.setState({ orderQueue: ["NEXT-1"] });
    });
    renderPage();
    await waitFor(() => expect(dialogProps).not.toBeNull());
    act(() => {
      dialogProps!.onSuccess!({
        orderReference: "9001",
        items: [{ productId: 501, productName: "Widget 10mg", quantity: 1, locationId: 1, fulfillmentItemId: "l-1" }],
        batchIds: { deductSimpleBatchId: null, fulfilBatchId: "fulfil-1" },
        fulfilledForUndo: [{ itemId: "l-1", productId: 501, quantity: 1, locationId: 1 }],
        externalOrderId: "ord-1",
      });
    });
    const state = useWorkbench.getState();
    expect(state.orderQueue).toEqual(["NEXT-1"]);
    expect(state.orderSource).toBe("wc-order");
  });
});
