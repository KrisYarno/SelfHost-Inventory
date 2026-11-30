/** @jest-environment jsdom */
//
// Facelift F3 S1, plan REV 4 M2 (G1-1 = G2s-1 = OC-1, G1-2, G1-3, G1-11, R2-2,
// R2-5, R2-8) — THE OPEN PATH. CRITICAL: this is the selection chain of a
// stock-writing flow; the cart it builds feeds the fulfil and deduct requests.
//
// Before: a tap handed the page the LIST ROW, and the cart was built from it
// at once. Now a tap names the order, and the page reads it (the detail read)
// and its deduction (the queue's order mode) side by side, building once both
// have answered, from the stock on screen then. The open is page-local and
// scoped to the selection generation it began (`beginOpen`): anything that
// moves the selection ends it, and a dead page's open is nobody's. Only the
// detail read can fail an open; the deduction read only ever makes the build
// carry the unknown deduction — at the open and at every rebuild, so a queue
// failure never clears a cart. A tap during a rebuild opens the tapped order,
// and the rebuild yields. Clearing keeps the mode, and the typed-reference
// queue advances only after a manual completion.
//
// The REAL products hook on a REAL QueryClient (as in
// workbench-rebuild-state.test.tsx), and every queue reply comes from the
// shared fixture builder.

import * as React from "react";
import { render, screen, act, waitFor, fireEvent } from "@testing-library/react";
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

type Loc = { id: number; name: string };
const MAIN: Loc = { id: 1, name: "Main" };
const OVERFLOW: Loc = { id: 2, name: "Overflow" };
let locationContext: { selectedLocationId: number | null; selectedLocation: Loc | null };
jest.mock("@/contexts/location-context", () => ({
  useLocation: () => ({ locations: [MAIN, OVERFLOW], isLoading: false, loadFailed: false, ...locationContext }),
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

// The completion dialog is captured so its `onSuccess` can be fired.
type CompletionArgs = Parameters<
  NonNullable<
    React.ComponentProps<typeof import("@/components/workbench/complete-order-dialog").CompleteOrderDialog>["onSuccess"]
  >
>[0];
let dialogProps: { open: boolean; onSuccess?: (args: CompletionArgs) => void } | null;
jest.mock("@/components/workbench/complete-order-dialog", () => ({
  CompleteOrderDialog: (props: { open: boolean; onSuccess?: (args: CompletionArgs) => void }) => {
    dialogProps = props;
    return null;
  },
}));
jest.mock("@/components/workbench/order-queue", () => ({ OrderQueue: () => null }));
jest.mock("@/components/products/product-map-dialog", () => ({ ProductMapDialog: () => null }));

type SelectorProps = {
  onOrderSelected: (orderId: string, orderNumber: string) => void;
  onClear: () => void;
  stockLoading?: boolean;
  // F3 S1 M3-3: the open error is the list's to show, under the tapped row.
  openError?: { orderId: string; orderNumber: string; message: string; canRetry?: boolean } | null;
  onRetryOpen?: () => void;
};
let selectorProps: SelectorProps | null;
jest.mock("@/components/workbench/to-pack-list", () => ({
  ToPackList: (props: SelectorProps) => {
    selectorProps = props;
    return null;
  },
}));

type SheetProps = { canComplete: boolean; updatingNotice?: string | null; cartReadOnly?: boolean };
let sheetProps: SheetProps | null;
jest.mock("@/components/workbench/mobile-cart-sheet", () => ({
  MobileCartSheet: (props: SheetProps) => {
    sheetProps = props;
    return null;
  },
}));

import { toast } from "sonner";
import WorkbenchPage from "@/app/(app)/workbench/page";
import { useWorkbench } from "@/hooks/use-workbench";
import { UNKNOWN_DEDUCTION } from "@/lib/reconciliation/order-deduction-state";
import type { ExternalOrder } from "@/types/external-orders";
import type { ProductWithQuantity } from "@/types/product";
import { makeQueueDeduction, makeQueueOrderReply } from "../../fixtures/workbench-queue";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

type ExternalItem = NonNullable<ExternalOrder["items"]>[number];

const lineFor = (orderId: string, id: string, productId: number, quantity: number, name: string) =>
  ({
    id,
    orderId,
    externalItemId: null,
    externalProductId: `wc-${id}`,
    externalVariantId: null,
    name,
    variantName: null,
    sku: null,
    quantity,
    fulfilledQty: 0,
    price: 10,
    productLinkId: `pl-${id}`,
    isMapped: true,
    productLink: { internalProductId: productId, internalProduct: { id: productId } },
  }) as unknown as ExternalItem;

const makeOrder = (id: string, orderNumber: string, items: ExternalItem[]): ExternalOrder =>
  ({
    id,
    companyId: "co-1",
    integrationId: "int-1",
    integration: { id: "int-1", platform: "WOOCOMMERCE", name: "Peptide Shop", storeUrl: "https://shop.test" },
    externalId: orderNumber,
    orderNumber,
    total: 1,
    customerName: "Ada L",
    internalStatus: "processing",
    nativeStatus: "out-delivery",
    items,
  }) as unknown as ExternalOrder;

/** Order X needs 2 of product 501; order Y needs 1 of product 502. */
const ORDER_X = makeOrder("ord-x", "9001", [lineFor("ord-x", "x-1", 501, 2, "Widget 10mg")]);
const ORDER_Y = makeOrder("ord-y", "9002", [lineFor("ord-y", "y-1", 502, 1, "Gadget 5mg")]);

const CATALOGUE = [
  { id: 501, name: "Widget 10mg" },
  { id: 502, name: "Gadget 5mg" },
];
const STOCK: Record<number, { productId: number; quantity: number; version: number }[]> = {
  1: [
    { productId: 501, quantity: 10, version: 1 },
    { productId: 502, quantity: 4, version: 1 },
  ],
  2: [
    { productId: 501, quantity: 5, version: 1 },
    { productId: 502, quantity: 3, version: 1 },
  ],
};
const MAIN_ROWS = [
  { id: 501, name: "Widget 10mg", currentQuantity: 10 },
  { id: 502, name: "Gadget 5mg", currentQuantity: 4 },
] as unknown as ProductWithQuantity[];

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const status = (code: number, body: unknown = { error: "refused" }) =>
  ({ ok: false, status: code, json: async () => body }) as unknown as Response;
/** A body that does not parse (a proxy's HTML page, a truncated reply). */
const unparseable = () =>
  ({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError("Unexpected token < in JSON at position 0");
    },
  }) as unknown as Response;
const rejected = async (): Promise<Response> => {
  throw new TypeError("Failed to fetch");
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** X's deduction as the queue reads it: partly, 1 of 2 taken, 1 elsewhere. */
const X_QUEUE_REPLY = makeQueueOrderReply({
  id: "ord-x",
  orderNumber: "9001",
  bucket: "partly",
  deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 2, takenUnits: 1, owedUnits: 1, elsewhereUnits: 1 }),
  elsewhereByProduct: { 501: 1 },
});
const X_DEDUCTION = {
  state: "partly",
  reasons: ["owed"],
  orderedUnits: 2,
  takenUnits: 1,
  owedUnits: 1,
  elsewhereUnits: 1,
  untrackedLines: 0,
  elsewhereByProduct: { 501: 1 },
};
const UNKNOWN = UNKNOWN_DEDUCTION("read-failed");

// ---------------------------------------------------------------------------
// Harness: a router over fetch, so each test can answer, hold or refuse a read.
// ---------------------------------------------------------------------------

let stockReply: Record<number, () => Promise<Response>>;
let orderReply: Record<string, () => Promise<Response>>;
let queueReply: Record<string, () => Promise<Response>>;
let fetchMock: jest.Mock;

const orderFetches = (id: string) =>
  fetchMock.mock.calls.filter(([u]) => String(u) === `/api/orders/external/${id}`);
const queueFetches = (id: string) =>
  fetchMock.mock.calls.filter(([u]) => String(u) === `/api/workbench/queue?orderId=${id}`);
const stockFetches = (locationId: number) =>
  fetchMock.mock.calls.filter(([u]) => String(u) === `/api/inventory/current-fast?locationId=${locationId}`);

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => (
    <QueryClientProvider client={client}>
      <WorkbenchPage />
    </QueryClientProvider>
  );
  const view = render(ui());
  return { rerender: () => view.rerender(ui()), unmount: () => view.unmount() };
}

const setWidth = (width: number) =>
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });

function moveTo(loc: Loc, rerender: () => void) {
  locationContext = { selectedLocationId: loc.id, selectedLocation: loc };
  rerender();
}

const completeButton = () => screen.getByRole("button", { name: "Complete & Fulfill" });
const openingNotice = () => screen.queryByText(/^Opening #/);
const REBUILT_OVERFLOW = "Location changed to Overflow — order 9001 was rebuilt with this location's stock.";

/** Built at Main, from Main's rows (the store's own action, no reads). */
function selectXAtMain() {
  act(() => {
    useWorkbench.getState().selectExternalOrder(ORDER_X, MAIN_ROWS, 1);
  });
}

/** Render on the store-order tab and wait until this location's stock has arrived. */
async function renderReady() {
  const view = renderPage();
  await waitFor(() => expect(selectorProps?.stockLoading).toBe(false));
  return view;
}

/** The operator taps a row. */
function tap(order: ExternalOrder) {
  act(() => {
    selectorProps!.onOrderSelected(order.id, order.orderNumber);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  selectorProps = null;
  sheetProps = null;
  dialogProps = null;
  setWidth(1024);
  locationContext = { selectedLocationId: 1, selectedLocation: MAIN };
  stockReply = {
    1: async () => ok({ inventory: STOCK[1] }),
    2: async () => ok({ inventory: STOCK[2] }),
  };
  orderReply = {
    "ord-x": async () => ok(ORDER_X),
    "ord-y": async () => ok(ORDER_Y),
  };
  queueReply = {};
  fetchMock = jest.fn(async (input: unknown) => {
    const url = new URL(String(input), "http://x");
    if (url.pathname === "/api/products") return ok({ products: CATALOGUE });
    if (url.pathname === "/api/inventory/current-fast") {
      return stockReply[Number(url.searchParams.get("locationId"))]();
    }
    if (url.pathname.startsWith("/api/orders/external/")) {
      return orderReply[url.pathname.split("/").pop() as string]();
    }
    if (url.pathname === "/api/workbench/queue") {
      const orderId = url.searchParams.get("orderId") ?? "";
      return queueReply[orderId]?.() ?? ok(makeQueueOrderReply({ id: orderId }));
    }
    return ok({});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  act(() => {
    useWorkbench.getState().clearOrder();
    useWorkbench.getState().clearQueue();
    useWorkbench.setState({ orderSource: "wc-order" });
  });
  localStorage.clear();
});

afterAll(() => setWidth(1024));

// ---------------------------------------------------------------------------
// The open
// ---------------------------------------------------------------------------

describe("F3 S1 M2-2 — a tap opens the order through both reads", () => {
  it("tap -> the detail read and the deduction read, both no-store with a timeout signal -> the build carries the deduction and the order's statuses", async () => {
    queueReply["ord-x"] = async () => ok(X_QUEUE_REPLY);
    await renderReady();

    tap(ORDER_X);
    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-x"));

    expect(orderFetches("ord-x")).toHaveLength(1);
    expect(queueFetches("ord-x")).toHaveLength(1);
    for (const [, init] of [orderFetches("ord-x")[0], queueFetches("ord-x")[0]]) {
      expect((init as RequestInit).cache).toBe("no-store");
      expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
    }

    const state = useWorkbench.getState();
    expect(state.orderSource).toBe("wc-order");
    expect(state.selectedExternalOrder).toMatchObject({
      id: "ord-x",
      orderNumber: "9001",
      builtAtLocationId: 1,
      builtCartCount: 1,
      status: "processing",
      nativeStatus: "out-delivery",
      storeName: "Peptide Shop",
    });
    expect(state.selectedExternalOrder?.deduction).toEqual(X_DEDUCTION);
    // Built from Main's rows on screen when the reads resolved.
    expect(state.orderItems.map((i) => [i.fulfillmentItemId, i.product.currentQuantity, i.quantity])).toEqual([
      ["x-1", 10, 2],
    ]);
    expect(openingNotice()).toBeNull();
  });

  it("Complete is disabled and 'Opening #N…' shows while opening (and the cart is read-only); both clear when it lands", async () => {
    selectXAtMain();
    await renderReady();
    expect(completeButton()).toBeEnabled();

    const held = deferred<Response>();
    orderReply["ord-y"] = () => held.promise;
    tap(ORDER_Y);

    expect(screen.getByText("Opening #9002…")).toBeInTheDocument();
    expect(completeButton()).toBeDisabled();
    expect(screen.queryByText(/^Updating this order/)).toBeNull();

    await act(async () => held.resolve(ok(ORDER_Y)));
    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-y"));
    await waitFor(() => expect(completeButton()).toBeEnabled());
    expect(openingNotice()).toBeNull();
  });

  it("the phone's sheet is told too: Complete off, 'Opening #N…' as its notice, the cart read-only", async () => {
    setWidth(375);
    selectXAtMain();
    await renderReady();
    await waitFor(() => expect(sheetProps?.canComplete).toBe(true));

    const held = deferred<Response>();
    orderReply["ord-y"] = () => held.promise;
    tap(ORDER_Y);

    expect(sheetProps!.canComplete).toBe(false);
    expect(sheetProps!.updatingNotice).toBe("Opening #9002…");
    expect(sheetProps!.cartReadOnly).toBe(true);

    await act(async () => held.resolve(ok(ORDER_Y)));
    await waitFor(() => expect(sheetProps!.canComplete).toBe(true));
    expect(sheetProps!.updatingNotice).toBeNull();
  });

  it("a second tap while one is live is refused: no read goes out for it", async () => {
    await renderReady();
    const held = deferred<Response>();
    orderReply["ord-x"] = () => held.promise;
    tap(ORDER_X);
    tap(ORDER_Y);

    expect(orderFetches("ord-y")).toHaveLength(0);
    expect(queueFetches("ord-y")).toHaveLength(0);
    expect(screen.getByText("Opening #9001…")).toBeInTheDocument();

    await act(async () => held.resolve(ok(ORDER_X)));
    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-x"));
  });
});

// ---------------------------------------------------------------------------
// The selection moves mid-open: the open ends, and builds nothing
// ---------------------------------------------------------------------------

describe("F3 S1 M2-2 (G1-1) — the open is scoped to the selection it began", () => {
  it("a tab switch mid-open releases `opening` and builds nothing; the next open is not refused", async () => {
    await renderReady();
    const held = deferred<Response>();
    orderReply["ord-x"] = () => held.promise;
    tap(ORDER_X);
    expect(screen.getByText("Opening #9001…")).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Manual" }));
    expect(useWorkbench.getState().orderSource).toBe("manual");
    expect(openingNotice()).toBeNull();

    await act(async () => held.resolve(ok(ORDER_X)));
    await act(async () => {});
    const after = useWorkbench.getState();
    expect(after.selectedExternalOrder).toBeNull();
    expect(after.orderItems).toHaveLength(0);
    expect(after.orderSource).toBe("manual");

    // Back on the store-order tab, a tap opens at once.
    fireEvent.mouseDown(screen.getByRole("tab", { name: "To pack" }));
    await waitFor(() => expect(selectorProps).not.toBeNull());
    tap(ORDER_Y);
    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-y"));
  });

  it("an unmount mid-open, then a remount: the old open builds nothing, and the new page is not opening", async () => {
    const first = await renderReady();
    const held = deferred<Response>();
    orderReply["ord-x"] = () => held.promise;
    tap(ORDER_X);
    expect(screen.getByText("Opening #9001…")).toBeInTheDocument();
    first.unmount();

    await act(async () => held.resolve(ok(ORDER_X)));
    await act(async () => {});
    expect(useWorkbench.getState().selectedExternalOrder).toBeNull();
    expect(useWorkbench.getState().orderItems).toHaveLength(0);

    selectorProps = null;
    await renderReady();
    expect(openingNotice()).toBeNull();
    tap(ORDER_Y);
    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-y"));
  });

  it.each<[string, (held: ReturnType<typeof deferred<Response>>) => void]>([
    ["a refusal", (held) => held.resolve(status(500))],
    ["a 404", (held) => held.resolve(status(404, { error: "Order not found" }))],
    ["a throw", (held) => held.reject(new TypeError("Failed to fetch"))],
  ])("an open made stale by a tab switch says nothing when its read then fails (%s)", async (_label, fail) => {
    await renderReady();
    const held = deferred<Response>();
    orderReply["ord-x"] = () => held.promise;
    tap(ORDER_X);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Manual" }));

    await act(async () => fail(held));
    await act(async () => {});
    // F3 S1 M3-3: the open error is the list's; back on To pack it has none,
    // and nothing else on the page raised one.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(useWorkbench.getState().selectedExternalOrder).toBeNull();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "To pack" }));
    await waitFor(() => expect(selectorProps).not.toBeNull());
    expect(selectorProps!.openError).toBeNull();
  });

  it("an older open's late answer does not end a newer open (`finally` clears only its own)", async () => {
    await renderReady();
    const heldX = deferred<Response>();
    orderReply["ord-x"] = () => heldX.promise;
    tap(ORDER_X);
    // The operator leaves and comes back, then opens Y, also held.
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Manual" }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "To pack" }));
    await waitFor(() => expect(selectorProps).not.toBeNull());
    const heldY = deferred<Response>();
    orderReply["ord-y"] = () => heldY.promise;
    tap(ORDER_Y);
    expect(screen.getByText("Opening #9002…")).toBeInTheDocument();

    // X's answer lands first: stale, and Y is still opening.
    await act(async () => heldX.resolve(ok(ORDER_X)));
    await act(async () => {});
    expect(screen.getByText("Opening #9002…")).toBeInTheDocument();
    expect(useWorkbench.getState().selectedExternalOrder).toBeNull();

    await act(async () => heldY.resolve(ok(ORDER_Y)));
    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-y"));
    expect(openingNotice()).toBeNull();
  });

  it("the selection moves while the detail BODY is still being read: nothing is built", async () => {
    await renderReady();
    const body = deferred<unknown>();
    orderReply["ord-x"] = async () => ({ ok: true, status: 200, json: () => body.promise }) as unknown as Response;
    tap(ORDER_X);
    // The response has arrived (both reads answered); only its body is pending.
    await waitFor(() => expect(queueFetches("ord-x")).toHaveLength(1));
    await act(async () => {});

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Manual" }));
    await act(async () => body.resolve(ORDER_X));
    await act(async () => {});
    expect(useWorkbench.getState().selectedExternalOrder).toBeNull();
    expect(useWorkbench.getState().orderItems).toHaveLength(0);
    expect(useWorkbench.getState().orderSource).toBe("manual");
  });

  it("Clear mid-open: the open ends, builds nothing, and the mode stays", async () => {
    const confirmSpy = jest.spyOn(window, "confirm").mockReturnValue(true);
    selectXAtMain();
    await renderReady();
    const held = deferred<Response>();
    orderReply["ord-y"] = () => held.promise;
    tap(ORDER_Y);
    expect(screen.getByText("Opening #9002…")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(confirmSpy).toHaveBeenCalled();
    expect(openingNotice()).toBeNull();

    await act(async () => held.resolve(ok(ORDER_Y)));
    await act(async () => {});
    const after = useWorkbench.getState();
    expect(after.selectedExternalOrder).toBeNull();
    expect(after.orderItems).toHaveLength(0);
    expect(after.orderSource).toBe("wc-order");
    confirmSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// The detail read fails: the open error, handed to the list (under the tapped
// row, plan M3-3), with its Retry. M2 rendered it in the notice slot; M3 moves
// it, so the page itself renders no alert at all.
// ---------------------------------------------------------------------------

describe("F3 S1 M2-2 (R2-8, R2-5) — a failed open says why, under its row (M3-3)", () => {
  /** The open error the page handed the list, once it has one. */
  const listOpenError = async () => {
    await waitFor(() => expect(selectorProps?.openError).toBeTruthy());
    return selectorProps!.openError!;
  };

  it("a thrown detail fetch: 'Couldn't open #N' goes to the list, not the notice slot; its Retry opens it", async () => {
    selectXAtMain();
    await renderReady();
    orderReply["ord-y"] = rejected;
    tap(ORDER_Y);

    expect(await listOpenError()).toEqual({ orderId: "ord-y", orderNumber: "9002", message: "Couldn't open #9002" });
    // No duplicate: the notice slot beside Complete carries no error now.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry opening #9002" })).toBeNull();
    expect(openingNotice()).toBeNull();
    // Nothing was built; the cart the operator had is still there.
    expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-x");

    orderReply["ord-y"] = async () => ok(ORDER_Y);
    act(() => {
      selectorProps!.onRetryOpen!();
    });
    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-y"));
    expect(selectorProps!.openError).toBeNull();
  });

  it("a detail timeout: 'Couldn't open #N: it took too long'", async () => {
    await renderReady();
    orderReply["ord-x"] = async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    tap(ORDER_X);

    expect((await listOpenError()).message).toBe("Couldn't open #9001: it took too long");
    expect(useWorkbench.getState().selectedExternalOrder).toBeNull();
    expect(openingNotice()).toBeNull();
  });

  it("detail 404: the 404 sentence, nothing built", async () => {
    await renderReady();
    orderReply["ord-x"] = async () => status(404, { error: "Order not found" });
    tap(ORDER_X);

    expect(await listOpenError()).toEqual({
      orderId: "ord-x",
      orderNumber: "9001",
      message: "This order isn't available to you",
    });
    expect(useWorkbench.getState().selectedExternalOrder).toBeNull();
  });

  it("any other refusal: 'Couldn't open #N'", async () => {
    await renderReady();
    orderReply["ord-x"] = async () => status(500);
    tap(ORDER_X);

    expect((await listOpenError()).message).toBe("Couldn't open #9001");
    expect(useWorkbench.getState().selectedExternalOrder).toBeNull();
  });

  it("on the phone the list is handed the error too, and the page renders none of its own", async () => {
    setWidth(375);
    await renderReady();
    orderReply["ord-x"] = rejected;
    tap(ORDER_X);

    expect((await listOpenError()).message).toBe("Couldn't open #9001");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(typeof selectorProps!.onRetryOpen).toBe("function");
  });

  it("the error clears on a tab change", async () => {
    await renderReady();
    orderReply["ord-x"] = rejected;
    tap(ORDER_X);
    await listOpenError();

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Manual" }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "To pack" }));
    await waitFor(() => expect(selectorProps!.openError).toBeNull());
  });
});

describe("F3 S1 FR1 (CR1-4) — an open never silently replaces a cart that is not a store order's", () => {
  const listOpenError = async () => {
    await waitFor(() => expect(selectorProps?.openError).toBeTruthy());
    return selectorProps!.openError!;
  };

  it("lines in the cart and no store order selected: refused under the row, no read goes out, the cart and the selection kept", async () => {
    await renderReady();
    act(() => {
      useWorkbench.getState().addItem(MAIN_ROWS[0], 2, "manual");
    });
    const before = useWorkbench.getState();
    tap(ORDER_X);

    expect(await listOpenError()).toEqual({
      orderId: "ord-x",
      orderNumber: "9001",
      message: "Clear or complete the cart before opening an order.",
      // FR2 (FD1-5): no Retry: the same open is refused until the cart is empty.
      canRetry: false,
    });
    expect(orderFetches("ord-x")).toHaveLength(0);
    expect(queueFetches("ord-x")).toHaveLength(0);
    expect(openingNotice()).toBeNull();
    const after = useWorkbench.getState();
    expect(after.orderItems).toBe(before.orderItems);
    expect(after.selectedExternalOrder).toBeNull();
    expect(after.selectionSeq).toBe(before.selectionSeq);

    // FR2 (FD1-5): the page's retry does nothing for it.
    act(() => {
      selectorProps!.onRetryOpen!();
    });
    await act(async () => {});
    expect(orderFetches("ord-x")).toHaveLength(0);

    // Once the cart is empty (its one line removed: no new selection), the
    // refusal goes on its own, and a tap on the same row opens it.
    act(() => {
      useWorkbench.getState().removeItem(MAIN_ROWS[0].id);
    });
    expect(useWorkbench.getState().orderItems).toHaveLength(0);
    await waitFor(() => expect(selectorProps!.openError).toBeNull());
    tap(ORDER_X);
    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-x"));
  });

  it("[FR2 FD1-5] the cart refusal clears on a tab change, the cart still holding its lines", async () => {
    await renderReady();
    act(() => {
      useWorkbench.getState().addItem(MAIN_ROWS[0], 2, "manual");
    });
    tap(ORDER_X);
    expect((await listOpenError()).message).toBe("Clear or complete the cart before opening an order.");

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Manual" }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "To pack" }));
    await waitFor(() => expect(selectorProps!.openError).toBeNull());
    // The tab cleared it, not an empty cart.
    expect(useWorkbench.getState().orderItems).toHaveLength(1);
  });

  it("[FR2 FD1-5] control: any other open error stays when the cart empties", async () => {
    selectXAtMain();
    await renderReady();
    orderReply["ord-y"] = async () => status(500);
    tap(ORDER_Y);
    expect((await listOpenError()).message).toBe("Couldn't open #9002");

    act(() => {
      useWorkbench.getState().clearOrder();
    });
    await act(async () => {});
    expect(selectorProps!.openError).toMatchObject({ orderId: "ord-y", message: "Couldn't open #9002" });
  });

  it("control: an empty cart opens at once, and a store order's own cart is replaced by the open (S3's confirm, not this fix)", async () => {
    selectXAtMain();
    act(() => {
      useWorkbench.getState().addItem(MAIN_ROWS[1], 1, "manual");
    });
    await renderReady();
    tap(ORDER_Y);
    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-y"));
    expect(selectorProps!.openError).toBeNull();
  });
});

describe("F3 S1 FR1 (OC-5) — the detail read answered 401 or 403: the session ended", () => {
  it.each([401, 403])("%i: its own sentence as the open error, no Retry, nothing built", async (code) => {
    await renderReady();
    orderReply["ord-x"] = async () => status(code, { error: "Authentication required" });
    tap(ORDER_X);

    await waitFor(() => expect(selectorProps?.openError).toBeTruthy());
    expect(selectorProps!.openError).toEqual({
      orderId: "ord-x",
      orderNumber: "9001",
      message: "Your session has ended. Sign in again to continue.",
      canRetry: false,
    });
    expect(useWorkbench.getState().selectedExternalOrder).toBeNull();
    expect(openingNotice()).toBeNull();

    // No Retry loop: the page's retry does nothing for it.
    const sent = orderFetches("ord-x").length;
    act(() => {
      selectorProps!.onRetryOpen!();
    });
    await act(async () => {});
    expect(orderFetches("ord-x")).toHaveLength(sent);
  });
});

// ---------------------------------------------------------------------------
// The deduction read fails: the build carries the unknown deduction (G1-3, R2-2)
// ---------------------------------------------------------------------------

describe("F3 S1 M2-2 (G1-3, R2-2) — the deduction read never fails an open or a rebuild", () => {
  const failures: Array<[string, () => Promise<Response>]> = [
    ["a REJECTED queue fetch", rejected],
    ["an UNPARSEABLE queue body", async () => unparseable()],
  ];

  it.each(failures)("at open, %s -> builds with the unknown deduction", async (_label, answer) => {
    queueReply["ord-x"] = answer;
    await renderReady();
    tap(ORDER_X);

    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-x"));
    const state = useWorkbench.getState();
    expect(state.selectedExternalOrder?.deduction).toEqual(UNKNOWN);
    expect(state.orderItems.map((i) => [i.fulfillmentItemId, i.quantity])).toEqual([["x-1", 2]]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(failures)("at rebuild, %s -> rebuilt with the unknown deduction, the cart kept", async (_label, answer) => {
    selectXAtMain();
    const { rerender } = await renderReady();
    queueReply["ord-x"] = answer;

    moveTo(OVERFLOW, rerender);
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith(REBUILT_OVERFLOW));
    const state = useWorkbench.getState();
    expect(state.selectedExternalOrder?.builtAtLocationId).toBe(2);
    expect(state.selectedExternalOrder?.deduction).toEqual(UNKNOWN);
    expect(state.orderItems.map((i) => [i.fulfillmentItemId, i.product.currentQuantity, i.quantity])).toEqual([
      ["x-1", 5, 2],
    ]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("queue 503 at open -> builds with the unknown deduction", async () => {
    queueReply["ord-x"] = async () => status(503, { error: "busy", code: "QUEUE_UNAVAILABLE" });
    await renderReady();
    tap(ORDER_X);

    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-x"));
    expect(useWorkbench.getState().selectedExternalOrder?.deduction).toEqual(UNKNOWN);
    expect(useWorkbench.getState().orderItems).toHaveLength(1);
  });

  it("a rebuild with the queue answering 429 keeps the cart (never cleared)", async () => {
    selectXAtMain();
    const { rerender } = await renderReady();
    queueReply["ord-x"] = async () => status(429, { error: "Too many requests" });

    moveTo(OVERFLOW, rerender);
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith(REBUILT_OVERFLOW));
    const state = useWorkbench.getState();
    expect(state.selectedExternalOrder?.id).toBe("ord-x");
    expect(state.selectedExternalOrder?.deduction).toEqual(UNKNOWN);
    expect(state.orderItems.map((i) => i.fulfillmentItemId)).toEqual(["x-1"]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("a well-formed reply for ANOTHER order is not this order's deduction", async () => {
    queueReply["ord-x"] = async () => ok(makeQueueOrderReply({ id: "ord-other", bucket: "done" }));
    await renderReady();
    tap(ORDER_X);

    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-x"));
    expect(useWorkbench.getState().selectedExternalOrder?.deduction).toEqual(UNKNOWN);
  });
});

// ---------------------------------------------------------------------------
// A tap during a rebuild (G1-2)
// ---------------------------------------------------------------------------

describe("F3 S1 M2-2 (G1-2) — a tap during a pending rebuild", () => {
  it("opens B and does not rebuild A: no second read of A goes out, and A's late answer does nothing", async () => {
    selectXAtMain();
    const heldRebuild = deferred<Response>();
    orderReply["ord-x"] = () => heldRebuild.promise;
    const { rerender } = await renderReady();

    // A (X) is rebuilding at Overflow, its order read held.
    moveTo(OVERFLOW, rerender);
    await waitFor(() => expect(orderFetches("ord-x")).toHaveLength(1));
    expect(screen.getByText("Updating this order for Overflow…")).toBeInTheDocument();

    // The operator taps B (Y), whose read is held too.
    const heldOpen = deferred<Response>();
    orderReply["ord-y"] = () => heldOpen.promise;
    await waitFor(() => expect(selectorProps?.stockLoading).toBe(false));
    tap(ORDER_Y);
    await act(async () => {});

    // While B opens, A is NOT rebuilt again (its rebuild yields).
    expect(screen.getByText("Opening #9002…")).toBeInTheDocument();
    expect(orderFetches("ord-x")).toHaveLength(1);

    await act(async () => heldOpen.resolve(ok(ORDER_Y)));
    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-y"));
    expect(useWorkbench.getState().selectedExternalOrder?.builtAtLocationId).toBe(2);

    // A's old read lands last: stale, silent.
    await act(async () => heldRebuild.resolve(ok(ORDER_X)));
    await act(async () => {});
    expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-y");
    expect(orderFetches("ord-x")).toHaveLength(1);
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    await waitFor(() => expect(completeButton()).toBeEnabled());
  });
});

// ---------------------------------------------------------------------------
// The picker's refusal while an order is opening (F3 S1 M3; F1-11's sentence)
// ---------------------------------------------------------------------------

describe("F3 S1 M3 — a picker confirm while an order is opening says it is opening", () => {
  const OPENING_INFO = "This order is opening — add items once it's done.";
  const UPDATING_INFO = "This order is updating — add items once it's done.";
  /** The product tiles (each shows `Stock: n`). */
  const tileButtons = () =>
    screen
      .queryAllByText(/^Stock: /)
      .map((el) => el.closest("button"))
      .filter((b): b is HTMLButtonElement => b !== null);

  it("opening: the add is refused with the opening sentence, not the updating one", async () => {
    await renderReady();
    await waitFor(() => expect(tileButtons().length).toBe(2));
    fireEvent.click(tileButtons()[0]);
    expect(await screen.findByText("Select Quantity")).toBeInTheDocument();

    const held = deferred<Response>();
    orderReply["ord-x"] = () => held.promise;
    tap(ORDER_X);
    expect(screen.getByText("Opening #9001…")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "1" }));
    expect(toast.info).toHaveBeenCalledWith(OPENING_INFO);
    expect(toast.info).not.toHaveBeenCalledWith(UPDATING_INFO);
    expect(toast.success).not.toHaveBeenCalled();
    expect(useWorkbench.getState().orderItems).toHaveLength(0);

    await act(async () => held.resolve(ok(ORDER_X)));
    await waitFor(() => expect(useWorkbench.getState().selectedExternalOrder?.id).toBe("ord-x"));
  });

  it("a rebuild (not an open): the updating sentence, as before", async () => {
    selectXAtMain();
    const { rerender } = await renderReady();
    await waitFor(() => expect(tileButtons().length).toBe(2));
    fireEvent.click(tileButtons()[0]);
    expect(await screen.findByText("Select Quantity")).toBeInTheDocument();

    const held = deferred<Response>();
    orderReply["ord-x"] = () => held.promise;
    moveTo(OVERFLOW, rerender);
    await waitFor(() => expect(screen.getByText("Updating this order for Overflow…")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "1" }));
    expect(toast.info).toHaveBeenCalledWith(UPDATING_INFO);
    expect(toast.info).not.toHaveBeenCalledWith(OPENING_INFO);
  });
});

// ---------------------------------------------------------------------------
// The refusals: no read goes out, and nothing is opening
// ---------------------------------------------------------------------------

describe("F3 S1 M2-2 — a tap while stock is not here is refused outright", () => {
  it("while this location's rows are loading: no detail read, no queue read, not opening, the mode untouched", async () => {
    stockReply[1] = () => new Promise<Response>(() => {});
    renderPage();
    await waitFor(() => expect(stockFetches(1)).toHaveLength(1));
    const seqBefore = useWorkbench.getState().selectionSeq;

    tap(ORDER_X);
    expect(orderFetches("ord-x")).toHaveLength(0);
    expect(queueFetches("ord-x")).toHaveLength(0);
    expect(openingNotice()).toBeNull();
    expect(useWorkbench.getState().selectionSeq).toBe(seqBefore);
  });
});

// ---------------------------------------------------------------------------
// M2-1: the store keeps the mode; the queue advances only after a manual completion
// ---------------------------------------------------------------------------

describe("F3 S1 M2-1 (G1-11, OC-10) — clearing keeps the mode", () => {
  it.each<[string, () => void]>([
    ["clearOrder", () => useWorkbench.getState().clearOrder()],
    ["clearExternalOrder", () => useWorkbench.getState().clearExternalOrder()],
  ])("%s leaves a store order's mode on the store-order tab", (_name, clear) => {
    act(() => {
      useWorkbench.getState().selectExternalOrder(ORDER_X, MAIN_ROWS, 1);
    });
    act(() => clear());
    const state = useWorkbench.getState();
    expect(state.selectedExternalOrder).toBeNull();
    expect(state.orderItems).toHaveLength(0);
    expect(state.orderSource).toBe("wc-order");
  });

  it("selectExternalOrder stamps the statuses and store name from the order, and the deduction from its caller", () => {
    const bare = {
      ...ORDER_X,
      integration: undefined,
      nativeStatus: undefined,
      internalStatus: "pending",
    } as unknown as ExternalOrder;
    act(() => {
      useWorkbench.getState().selectExternalOrder(bare, MAIN_ROWS, 1);
    });
    expect(useWorkbench.getState().selectedExternalOrder).toMatchObject({ status: "pending", nativeStatus: null });
    expect(useWorkbench.getState().selectedExternalOrder?.storeName).toBeUndefined();
    expect(useWorkbench.getState().selectedExternalOrder?.deduction).toBeUndefined();

    act(() => {
      useWorkbench.getState().selectExternalOrder(ORDER_X, MAIN_ROWS, 1, UNKNOWN);
    });
    expect(useWorkbench.getState().selectedExternalOrder?.deduction).toEqual(UNKNOWN);
  });
});

describe("F3 S1 M2-1 — the typed-reference queue advances only after a MANUAL completion", () => {
  const completion = (over: Partial<CompletionArgs>): CompletionArgs =>
    ({
      orderReference: "9001",
      items: [{ productId: 501, productName: "Widget 10mg", quantity: 2, locationId: 1, fulfillmentItemId: "x-1" }],
      batchIds: { deductSimpleBatchId: null, fulfilBatchId: "fulfil-1" },
      fulfilledForUndo: [{ itemId: "x-1", productId: 501, quantity: 2, locationId: 1 }],
      externalOrderId: "ord-x",
      ...over,
    }) as CompletionArgs;

  it("after a store order: the queue does not advance, and the mode stays", async () => {
    await renderReady();
    act(() => {
      useWorkbench.getState().setOrderReference("9001");
      useWorkbench.getState().addToQueue("NEXT-1");
    });
    act(() => {
      dialogProps!.onSuccess!(completion({}));
    });
    const state = useWorkbench.getState();
    expect(state.orderQueue).toEqual(["NEXT-1"]);
    expect(state.orderSource).toBe("wc-order");
    expect(toast.info).not.toHaveBeenCalledWith("Loaded next order: NEXT-1");
  });

  it("after a manual completion: the next typed reference loads, as before", async () => {
    act(() => {
      useWorkbench.setState({ orderSource: "manual" });
    });
    renderPage();
    await waitFor(() => expect(dialogProps).not.toBeNull());
    act(() => {
      useWorkbench.getState().setOrderReference("ORD-1");
      useWorkbench.getState().addToQueue("NEXT-1");
    });
    act(() => {
      dialogProps!.onSuccess!(
        completion({
          orderReference: "ORD-1",
          items: [{ productId: 501, productName: "Widget 10mg", quantity: 1, locationId: 1 }],
          batchIds: { deductSimpleBatchId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301", fulfilBatchId: null },
          fulfilledForUndo: [],
          externalOrderId: undefined,
        })
      );
    });
    const state = useWorkbench.getState();
    expect(state.orderQueue).toEqual([]);
    expect(state.orderReference).toBe("NEXT-1");
    expect(state.orderSource).toBe("manual");
    expect(toast.info).toHaveBeenCalledWith("Loaded next order: NEXT-1");
  });
});
