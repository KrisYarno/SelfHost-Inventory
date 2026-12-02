/** @jest-environment jsdom */
//
// Facelift F3 S1R-b (plan R2-2, R2-12, REV 2.1 FV-2) — THE PAGE'S HALF OF THE
// ORDER DETAILS PANEL. A page-level suite, in the style of
// `workbench-mode.test.tsx` (the To pack list stubbed, its props captured).
//
//   - BOTH render sites (the phone's, above the products; the desktop's, in
//     the Order Panel) hand the list `onRecheckOrderFacts`;
//   - it is the page's `recheckOrderFacts`: ONE no-store read of
//     `/api/workbench/queue?orderId=`, its answer re-stamped onto the same
//     selection (no new generation, the cart untouched);
//   - FV-2: it returns a promise that resolves WHEN ITS READ SETTLES, and never
//     rejects (a thrown fetch, a 503, a superseded check);
//   - R2-2, the panel's side effects, pinned: a failed re-check stamps the
//     unknown deduction (the "Couldn't check" acknowledgement and the banner
//     pill), and a changed one turns on the changed-since-open refusal, exactly
//     as the Complete dialog's own check does.

import * as React from "react";
import { act, render, screen } from "@testing-library/react";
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

type ListProps = { onRecheckOrderFacts?: (orderId: string) => Promise<void> };
/** Every render's props, newest last, with whether that render sat in the desktop Order Panel. */
let listRenders: Array<{ props: ListProps; inOrderPanel: () => boolean }>;
jest.mock("@/components/workbench/to-pack-list", () => {
  const { useRef } = jest.requireActual("react") as typeof import("react");
  return {
    ToPackList: (props: ListProps) => {
      const ref = useRef<HTMLDivElement | null>(null);
      listRenders.push({ props, inOrderPanel: () => ref.current?.closest('[data-testid="order-panel"]') != null });
      return <div data-testid="to-pack-list-stub" ref={ref} />;
    },
  };
});
jest.mock("@/components/workbench/complete-order-dialog", () => ({ CompleteOrderDialog: () => null }));
jest.mock("@/components/workbench/order-queue", () => ({ OrderQueue: () => null }));
jest.mock("@/components/workbench/mobile-cart-sheet", () => ({ MobileCartSheet: () => null }));

import WorkbenchPage from "@/app/(app)/workbench/page";
import { orderGates } from "@/components/workbench/order-list";
import { useWorkbench } from "@/hooks/use-workbench";
import { UNKNOWN_DEDUCTION, type OrderDeduction } from "@/lib/reconciliation/order-deduction-state";
import type { ExternalOrder } from "@/types/external-orders";
import type { ProductWithQuantity } from "@/types/product";
import { makeQueueDeduction, makeQueueOrderReply } from "../../fixtures/workbench-queue";

const UNKNOWN_ACK = "Couldn't check what was already taken out for this order.";
const CHANGED_SINCE_OPEN =
  "Stock for this order changed since you opened it. Clear it and open it again so the cart is current.";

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
      quantity: 2,
      fulfilledQty: 0,
      price: 10,
      productLinkId: "pl-1",
      isMapped: true,
      productLink: { internalProductId: 501, internalProduct: { id: 501 } },
    },
  ],
} as unknown as ExternalOrder;
const ROWS = [{ id: 501, name: "Widget 10mg", currentQuantity: 10 }] as unknown as ProductWithQuantity[];

const OPENED: OrderDeduction = {
  state: "none",
  reasons: [],
  orderedUnits: 2,
  takenUnits: 0,
  owedUnits: 2,
  elsewhereUnits: 0,
  elsewhereByProduct: {},
  untrackedLines: 0,
};

const setWidth = (width: number) =>
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });

type Held = { promise: Promise<Response>; resolve: (r: Response) => void; reject: (e: unknown) => void };
let held: Held[];
function holdOne(): Held {
  let resolve!: (r: Response) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<Response>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const h = { promise, resolve, reject };
  held.push(h);
  return h;
}
let fetchMock: jest.Mock;
const queueCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/api/workbench/queue"));
const okResponse = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WorkbenchPage />
    </QueryClientProvider>
  );
}

/** The page's recheck, as the list was last handed it. */
const recheck = () => {
  const latest = listRenders[listRenders.length - 1];
  if (!latest?.props.onRecheckOrderFacts) throw new Error("the list was not handed onRecheckOrderFacts");
  return latest.props.onRecheckOrderFacts;
};

/** Tracks a promise's settling without awaiting it. */
function track(p: Promise<void>) {
  const state = { settled: false, rejected: false };
  p.then(
    () => (state.settled = true),
    () => {
      state.settled = true;
      state.rejected = true;
    }
  );
  return state;
}
const flush = () => act(async () => {});

beforeEach(() => {
  jest.clearAllMocks();
  listRenders = [];
  held = [];
  setWidth(1024);
  fetchMock = jest.fn(async (input: unknown) => {
    if (String(input).startsWith("/api/workbench/queue")) return holdOne().promise;
    return okResponse({});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  act(() => {
    useWorkbench.getState().clearOrder();
    useWorkbench.getState().clearQueue();
    useWorkbench.getState().selectExternalOrder(ORDER, ROWS, 1, OPENED);
  });
  localStorage.clear();
});

afterAll(() => setWidth(1024));

describe("[R2-12, FV-2] both render sites hand the list onRecheckOrderFacts", () => {
  it.each<[string, number, boolean]>([
    ["the desktop Order Panel", 1024, true],
    ["the phone, above the products", 375, false],
  ])("%s (%i px)", async (_label, width, inPanel) => {
    setWidth(width);
    renderPage();
    await flush();
    expect(screen.getAllByTestId("to-pack-list-stub")).toHaveLength(1);
    const latest = listRenders[listRenders.length - 1];
    expect(latest.inOrderPanel()).toBe(inPanel);
    expect(typeof latest.props.onRecheckOrderFacts).toBe("function");
    // Rendering hands it over; nothing calls it.
    expect(queueCalls()).toHaveLength(0);
    // And it is the page's re-check at this site too: the order's queue read.
    act(() => {
      void latest.props.onRecheckOrderFacts!("ord-1");
    });
    expect(queueCalls().map(([u]) => String(u))).toEqual(["/api/workbench/queue?orderId=ord-1"]);
  });
});

describe("[FV-2] it is the page's recheckOrderFacts, and it resolves when its read settles", () => {
  it("ONE no-store read of the order with its clock; pending until the read answers; the answer re-stamped onto the same selection", async () => {
    renderPage();
    await flush();
    const before = useWorkbench.getState();
    let state!: { settled: boolean; rejected: boolean };
    act(() => {
      state = track(recheck()("ord-1"));
    });
    expect(queueCalls()).toHaveLength(1);
    const [url, init] = queueCalls()[0];
    expect(String(url)).toBe("/api/workbench/queue?orderId=ord-1");
    expect((init as RequestInit).cache).toBe("no-store");
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
    await flush();
    expect(state.settled).toBe(false);

    const fresh = makeQueueDeduction({ state: "none", orderedUnits: 2, takenUnits: 0, elsewhereUnits: 0 });
    await act(async () => {
      held[0].resolve(
        okResponse(
          makeQueueOrderReply({
            id: "ord-1",
            orderNumber: "9001",
            internalStatus: "processing",
            nativeStatus: "processing",
            deduction: fresh,
            elsewhereByProduct: {},
          })
        )
      );
    });
    await flush();
    expect(state).toEqual({ settled: true, rejected: false });
    const after = useWorkbench.getState();
    expect(after.selectedExternalOrder?.deduction).toEqual({ ...fresh, elsewhereByProduct: {} });
    expect(after.selectionSeq).toBe(before.selectionSeq);
    expect(after.orderItems).toBe(before.orderItems);
    expect(after.selectedExternalOrder?.orderLines).toBe(before.selectedExternalOrder?.orderLines);
  });

  it("[R2-2] a fetch that throws: resolves (never rejects), and stamps the unknown deduction — the 'Couldn't check' acknowledgement", async () => {
    renderPage();
    await flush();
    let state!: { settled: boolean; rejected: boolean };
    act(() => {
      state = track(recheck()("ord-1"));
    });
    await act(async () => {
      held[0].reject(new TypeError("Failed to fetch"));
    });
    await flush();
    expect(state).toEqual({ settled: true, rejected: false });
    const selected = useWorkbench.getState().selectedExternalOrder;
    expect(selected?.deduction).toEqual(UNKNOWN_DEDUCTION("read-failed"));
    // The panel's side effect is the dialog check's: Complete asks for the acknowledgement.
    expect(orderGates(selected).acknowledgements.map((a) => a.sentence)).toContain(UNKNOWN_ACK);
    expect(orderGates(selected).refusal).toBeNull();
  });

  it("[R2-2] a 503: resolves, and stamps the unknown deduction", async () => {
    renderPage();
    await flush();
    let state!: { settled: boolean; rejected: boolean };
    act(() => {
      state = track(recheck()("ord-1"));
    });
    await act(async () => {
      held[0].resolve({ ok: false, status: 503, json: async () => ({ code: "QUEUE_UNAVAILABLE" }) } as unknown as Response);
    });
    await flush();
    expect(state).toEqual({ settled: true, rejected: false });
    expect(useWorkbench.getState().selectedExternalOrder?.deduction).toEqual(UNKNOWN_DEDUCTION("read-failed"));
  });

  it("[R2-2] a changed answer turns on the changed-since-open refusal", async () => {
    renderPage();
    await flush();
    let state!: { settled: boolean; rejected: boolean };
    act(() => {
      state = track(recheck()("ord-1"));
    });
    const changed = makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 2, takenUnits: 1, elsewhereUnits: 0, owedUnits: 1 });
    await act(async () => {
      held[0].resolve(
        okResponse(
          makeQueueOrderReply({
            id: "ord-1",
            orderNumber: "9001",
            internalStatus: "processing",
            nativeStatus: "processing",
            deduction: changed,
            elsewhereByProduct: {},
          })
        )
      );
    });
    await flush();
    expect(state.settled).toBe(true);
    expect(orderGates(useWorkbench.getState().selectedExternalOrder).refusal).toBe(CHANGED_SINCE_OPEN);
  });

  it("a superseded check still resolves when ITS read settles, and stamps nothing", async () => {
    renderPage();
    await flush();
    let first!: { settled: boolean; rejected: boolean };
    let second!: { settled: boolean; rejected: boolean };
    act(() => {
      first = track(recheck()("ord-1"));
    });
    act(() => {
      second = track(recheck()("ord-1"));
    });
    expect(queueCalls()).toHaveLength(2);

    const latest = makeQueueDeduction({ state: "none", orderedUnits: 2, takenUnits: 0, elsewhereUnits: 0 });
    await act(async () => {
      held[1].resolve(
        okResponse(
          makeQueueOrderReply({ id: "ord-1", orderNumber: "9001", internalStatus: "processing", nativeStatus: "processing", deduction: latest, elsewhereByProduct: {} })
        )
      );
    });
    await flush();
    expect(second.settled).toBe(true);
    expect(first.settled).toBe(false);

    await act(async () => {
      held[0].reject(new TypeError("Failed to fetch"));
    });
    await flush();
    expect(first).toEqual({ settled: true, rejected: false });
    // The superseded failure stamped nothing: the latest answer stands.
    expect(useWorkbench.getState().selectedExternalOrder?.deduction).toEqual({ ...latest, elsewhereByProduct: {} });
  });
});
