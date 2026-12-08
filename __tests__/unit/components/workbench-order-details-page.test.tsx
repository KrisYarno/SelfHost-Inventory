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
//     as the Complete dialog's own check does;
//   - FR2 (QA-2; the orchestrator's ruling, amending R2-2): A FAILED RE-CHECK
//     NEVER REMOVES A REFUSAL IT CANNOT DISPROVE. On an order `orderGates`
//     refuses (fully taken out, changed since open, cancelled) a failed read
//     re-stamps nothing: the refusal, its sentence, the facts and the disabled
//     Complete all stay, and the answer still ends "Checking #N…" (the
//     dialog's `checkingOrder`, captured from its stub). The controls: a
//     failed read on an unrefused order still stamps the unknown deduction,
//     and a SUCCESSFUL read on a refused order re-stamps (its refusal can
//     lift). The Q/A's reproduction is ported with its expectation inverted.
//   - FR3 (FD2-2): what the re-check RESOLVES. `true` only when its answer was
//     a known deduction for this order and was stamped; `false` for a failed
//     read, a server-unknown answer, a kept refusal, a superseded check, a
//     selection that moved, and a page that is gone. (The panel shows
//     "Checked at" only after a `true`: `workbench-order-details.test.tsx`.)
//   - FR3 (FD2-3): a cancelled order whose re-check SUCCEEDS with a new status
//     and a server-unknown deduction keeps every fact: the same object, still
//     cancelled, still refused.

import * as React from "react";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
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

type ListProps = { onRecheckOrderFacts?: (orderId: string) => Promise<boolean> };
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
type DialogProps = { open?: boolean; checkingOrder?: boolean };
/**
 * FR2: the Complete dialog's latest props (it renders nothing here).
 * `checkingOrder` is the page's `answeredSeq` made visible: "Checking #N…".
 */
let dialogProps: DialogProps | null;
jest.mock("@/components/workbench/complete-order-dialog", () => ({
  CompleteOrderDialog: (props: DialogProps) => {
    dialogProps = props;
    return null;
  },
}));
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

/** The page's QueryClient (FR3-7: the undo rebuild reads the products read's rows from it). */
let pageClient: QueryClient;
function renderPage() {
  pageClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={pageClient}>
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
function track(p: Promise<unknown>) {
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
  dialogProps = null;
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

// ===========================================================================
// FR2 (QA-2): a failed re-check never removes a refusal it cannot disprove
// ===========================================================================

const ALREADY_DONE = "Done: everything for this order was taken out. View only.";
const CANCELLED = "This order was cancelled. There's nothing to take out.";

const FULL_NOW = makeQueueDeduction({ state: "full", orderedUnits: 2, takenUnits: 2, elsewhereUnits: 2, owedUnits: 0 });
const PARTLY: OrderDeduction = {
  state: "partly",
  reasons: ["owed"],
  orderedUnits: 2,
  takenUnits: 1,
  owedUnits: 1,
  elsewhereUnits: 1,
  elsewhereByProduct: { 501: 1 },
  untrackedLines: 0,
};

/** An order-mode reply for ord-1 carrying this deduction. */
const replyWith = (deduction: ReturnType<typeof makeQueueDeduction>, elsewhereByProduct: Record<number, number> = {}) =>
  okResponse(
    makeQueueOrderReply({ id: "ord-1", orderNumber: "9001", internalStatus: "processing", nativeStatus: "processing", deduction, elsewhereByProduct })
  );
const unavailable503 = () => ({ ok: false, status: 503, json: async () => ({ code: "QUEUE_UNAVAILABLE" }) }) as unknown as Response;

const completeButton = () => screen.getByRole("button", { name: /Complete & Fulfill/ });
const selected = () => useWorkbench.getState().selectedExternalOrder;
const refusalNow = () => orderGates(selected()).refusal;

/** Issues the page's re-check (as the panel does), answers it, and lets it land. */
async function recheckAnswered(answer: (h: Held) => void) {
  let state!: { settled: boolean; rejected: boolean };
  act(() => {
    state = track(recheck()("ord-1"));
  });
  const h = held[held.length - 1];
  await act(async () => {
    answer(h);
  });
  await flush();
  return state;
}

describe("[FR2 QA-2] a failed re-check keeps a refused order's facts", () => {
  it("(a) fully taken out, then a 503: the refusal stays, Complete stays disabled, the deduction stays 'full', and the answer ends 'Checking'", async () => {
    renderPage();
    await flush();
    // The Complete dialog opens on the unrefused order; its own check answers 'full'.
    expect(completeButton()).toBeEnabled();
    act(() => {
      fireEvent.click(completeButton());
    });
    expect(dialogProps?.open).toBe(true);
    expect(dialogProps?.checkingOrder).toBe(true);
    await act(async () => {
      held[0].resolve(replyWith(FULL_NOW, { 501: 2 }));
    });
    await flush();
    const stampedFull = selected()?.deduction;
    expect(stampedFull?.state).toBe("full");
    expect(refusalNow()).toBe(ALREADY_DONE);
    expect(completeButton()).toBeDisabled();
    expect(dialogProps?.checkingOrder).toBe(false);

    // The panel's re-check goes out ("Checking" again), and fails with a 503.
    let state!: { settled: boolean; rejected: boolean };
    act(() => {
      state = track(recheck()("ord-1"));
    });
    expect(queueCalls()).toHaveLength(2);
    expect(dialogProps?.checkingOrder).toBe(true);
    await act(async () => {
      held[1].resolve(unavailable503());
    });
    await flush();
    expect(state).toEqual({ settled: true, rejected: false });
    expect(selected()?.deduction).toBe(stampedFull);
    expect(selected()?.deduction?.state).toBe("full");
    expect(refusalNow()).toBe(ALREADY_DONE);
    expect(screen.getByText(ALREADY_DONE)).toBeInTheDocument();
    expect(completeButton()).toBeDisabled();
    // answeredSeq is set: the dialog is no longer "Checking #N…".
    expect(dialogProps?.checkingOrder).toBe(false);
  });

  it("(b) changed since open, then a fetch that throws: the changed refusal stays, Complete disabled", async () => {
    renderPage();
    await flush();
    const changed = makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 2, takenUnits: 1, elsewhereUnits: 0, owedUnits: 1 });
    await recheckAnswered((h) => h.resolve(replyWith(changed)));
    const stampedChanged = selected()?.deduction;
    expect(refusalNow()).toBe(CHANGED_SINCE_OPEN);
    expect(completeButton()).toBeDisabled();

    const state = await recheckAnswered((h) => h.reject(new TypeError("Failed to fetch")));
    expect(state).toEqual({ settled: true, rejected: false });
    expect(selected()?.deduction).toBe(stampedChanged);
    expect(refusalNow()).toBe(CHANGED_SINCE_OPEN);
    expect(screen.getByText(CHANGED_SINCE_OPEN)).toBeInTheDocument();
    expect(completeButton()).toBeDisabled();
  });

  it.each<[string, (h: Held) => void]>([
    ["a 503", (h) => h.resolve(unavailable503())],
    ["a fetch that throws", (h) => h.reject(new TypeError("Failed to fetch"))],
    ["a malformed body", (h) => h.resolve(okResponse({ success: true }))],
  ])("(c) cancelled, then %s: still refused, and every fact kept (no unknown deduction)", async (_label, fail) => {
    act(() => {
      useWorkbench.getState().clearOrder();
      useWorkbench
        .getState()
        .selectExternalOrder({ ...ORDER, internalStatus: "cancelled", nativeStatus: "cancelled" } as ExternalOrder, ROWS, 1, OPENED);
    });
    renderPage();
    await flush();
    const before = selected();
    expect(refusalNow()).toBe(CANCELLED);
    expect(completeButton()).toBeDisabled();

    const state = await recheckAnswered(fail);
    expect(state).toEqual({ settled: true, rejected: false });
    expect(selected()).toBe(before);
    expect(selected()?.deduction).toEqual(OPENED);
    expect(selected()).toMatchObject({ status: "cancelled", nativeStatus: "cancelled" });
    expect(refusalNow()).toBe(CANCELLED);
    expect(completeButton()).toBeDisabled();
  });

  it("(d) control: a 'partly' order with no refusal, then a 503: the unknown read-failed deduction is stamped, as before", async () => {
    act(() => {
      useWorkbench.getState().clearOrder();
      useWorkbench.getState().selectExternalOrder(ORDER, ROWS, 1, PARTLY);
    });
    renderPage();
    await flush();
    expect(refusalNow()).toBeNull();

    const state = await recheckAnswered((h) => h.resolve(unavailable503()));
    expect(state).toEqual({ settled: true, rejected: false });
    expect(selected()?.deduction).toEqual(UNKNOWN_DEDUCTION("read-failed"));
    expect(refusalNow()).toBeNull();
    expect(orderGates(selected()).acknowledgements.map((a) => a.sentence)).toContain(UNKNOWN_ACK);
    expect(completeButton()).toBeEnabled();
  });

  it("(g) a 'full' order, then a re-check the SERVER answers unknown (match-error): it cannot disprove the refusal, so the facts are kept", async () => {
    act(() => {
      useWorkbench.getState().clearOrder();
      useWorkbench.getState().selectExternalOrder(ORDER, ROWS, 1, PARTLY);
    });
    renderPage();
    await flush();
    await recheckAnswered((h) => h.resolve(replyWith(FULL_NOW, { 501: 2 })));
    const stampedFull = selected()?.deduction;
    expect(refusalNow()).toBe(ALREADY_DONE);

    const serverUnknown = makeQueueDeduction({
      state: "unknown",
      reasons: ["match-error"],
      orderedUnits: 0,
      takenUnits: 0,
      elsewhereUnits: 0,
      owedUnits: null,
    });
    const state = await recheckAnswered((h) => h.resolve(replyWith(serverUnknown)));
    expect(state).toEqual({ settled: true, rejected: false });
    expect(selected()?.deduction).toBe(stampedFull);
    expect(refusalNow()).toBe(ALREADY_DONE);
    expect(completeButton()).toBeDisabled();
  });

  it("(e) control: a 'full' order, then a SUCCESSFUL re-check answering 'partly': the refusal lifts", async () => {
    act(() => {
      useWorkbench.getState().clearOrder();
      useWorkbench.getState().selectExternalOrder(ORDER, ROWS, 1, PARTLY);
    });
    renderPage();
    await flush();
    await recheckAnswered((h) => h.resolve(replyWith(FULL_NOW, { 501: 2 })));
    expect(refusalNow()).toBe(ALREADY_DONE);
    expect(completeButton()).toBeDisabled();

    // The facts the order was opened with come back.
    const partlyNow = makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 2, takenUnits: 1, owedUnits: 1, elsewhereUnits: 1 });
    const state = await recheckAnswered((h) => h.resolve(replyWith(partlyNow, { 501: 1 })));
    expect(state).toEqual({ settled: true, rejected: false });
    expect(selected()?.deduction).toEqual(PARTLY);
    expect(refusalNow()).toBeNull();
    expect(screen.queryByText(ALREADY_DONE)).toBeNull();
    expect(completeButton()).toBeEnabled();
  });
});

// The Q/A's reproduction (scratchpad s1r-b/qa/__tests__/refusal-erased.test.tsx),
// ported verbatim with its expectation inverted: the refusal is KEPT.
describe("[FR2 QA-2 (f)] the Q/A's reproduction, inverted", () => {
  // Stock for this order was ALREADY fully taken out through a cart that named it (ledger), the Woo line not fulfilled.
  const FULL: OrderDeduction = { state: "full", reasons: [], orderedUnits: 2, takenUnits: 2, owedUnits: 0, elsewhereUnits: 2, elsewhereByProduct: { 501: 2 }, untrackedLines: 0 };
  let queueAnswer: () => Promise<Response>;
  beforeEach(() => {
    setWidth(1280);
    fetchMock = jest.fn(async (input: unknown) => {
      if (String(input).startsWith("/api/workbench/queue")) return queueAnswer();
      return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    act(() => {
      useWorkbench.getState().clearOrder();
      useWorkbench.getState().selectExternalOrder(ORDER, ROWS, 1, FULL);
    });
  });

  it("QA probe: a Done (full) order is view-only; ONE failed Details re-check keeps it view-only", async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><WorkbenchPage /></QueryClientProvider>);
    await act(async () => {});
    const before = { refusal: orderGates(useWorkbench.getState().selectedExternalOrder).refusal, disabled: completeButton().hasAttribute("disabled"), cart: useWorkbench.getState().orderItems.length };
    // The Details click's re-check (the list's onRecheckOrderFacts), answered by a 503 (QUEUE_UNAVAILABLE under load).
    queueAnswer = async () => ({ ok: false, status: 503, json: async () => ({ code: "QUEUE_UNAVAILABLE" }) }) as unknown as Response;
    const recheckOf = listRenders[listRenders.length - 1].props.onRecheckOrderFacts!;
    await act(async () => { await recheckOf("ord-1"); });
    await act(async () => {});
    const g = orderGates(useWorkbench.getState().selectedExternalOrder);
    const after = { refusal: g.refusal, acks: g.acknowledgements.map((a) => a.key), disabled: completeButton().hasAttribute("disabled"), state: useWorkbench.getState().selectedExternalOrder?.deduction?.state };
    expect(before).toEqual({ refusal: ALREADY_DONE, disabled: true, cart: 1 });
    // Inverted: the Q/A saw {"refusal":null,"acks":["unknown"],"disabled":false,"state":"unknown"}.
    expect(after).toEqual({ refusal: ALREADY_DONE, acks: [], disabled: true, state: "full" });
    expect(useWorkbench.getState().orderItems).toHaveLength(1);
  });

  it("QA probe: the changed-since-open refusal is kept through a failed Details re-check", async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><WorkbenchPage /></QueryClientProvider>);
    await act(async () => {});
    act(() => {
      const s = useWorkbench.getState();
      s.restampOrderFacts(s.selectionSeq, "ord-1", { deduction: { ...FULL, state: "partly", reasons: ["owed"], takenUnits: 1, owedUnits: 1, elsewhereUnits: 3 } as OrderDeduction });
    });
    await act(async () => {});
    const before = { refusal: orderGates(useWorkbench.getState().selectedExternalOrder).refusal, disabled: completeButton().hasAttribute("disabled") };
    queueAnswer = async () => { throw new TypeError("Failed to fetch"); };
    const recheckOf = listRenders[listRenders.length - 1].props.onRecheckOrderFacts!;
    await act(async () => { await recheckOf("ord-1"); });
    await act(async () => {});
    const after = { refusal: orderGates(useWorkbench.getState().selectedExternalOrder).refusal, disabled: completeButton().hasAttribute("disabled") };
    expect(before).toEqual({ refusal: CHANGED_SINCE_OPEN, disabled: true });
    // Inverted: the Q/A saw {"refusal":null,"disabled":false}.
    expect(after).toEqual({ refusal: CHANGED_SINCE_OPEN, disabled: true });
  });
});

// ===========================================================================
// FR3 (FD2-2): what the re-check resolves
// ===========================================================================

describe("[FR3 FD2-2] the re-check resolves true only for a known answer it stamped", () => {
  /** Issues the page's re-check (as the panel does) and returns its promise, unawaited. */
  const issue = () => {
    let p!: Promise<boolean>;
    act(() => {
      p = recheck()("ord-1");
    });
    return p;
  };
  /** Answers the latest held queue read and lets it land. */
  const answerLatest = async (answer: (h: Held) => void) => {
    const h = held[held.length - 1];
    await act(async () => {
      answer(h);
    });
    await flush();
  };
  const KNOWN_NONE = makeQueueDeduction({ state: "none", orderedUnits: 2, takenUnits: 0, elsewhereUnits: 0 });

  it("a known answer on an unrefused order: true, and it was stamped", async () => {
    renderPage();
    await flush();
    const p = issue();
    await answerLatest((h) => h.resolve(replyWith(KNOWN_NONE)));
    await expect(p).resolves.toBe(true);
    expect(selected()?.deduction).toEqual({ ...KNOWN_NONE, elsewhereByProduct: {} });
  });

  it("a known answer on a refused order is stamped too: true (the refusal stands or lifts by the facts)", async () => {
    renderPage();
    await flush();
    await recheckAnswered((h) => h.resolve(replyWith(FULL_NOW, { 501: 2 })));
    expect(refusalNow()).toBe(ALREADY_DONE);
    const p = issue();
    await answerLatest((h) => h.resolve(replyWith(FULL_NOW, { 501: 2 })));
    await expect(p).resolves.toBe(true);
    expect(refusalNow()).toBe(ALREADY_DONE);
  });

  it.each<[string, (h: Held) => void]>([
    ["a 503", (h) => h.resolve(unavailable503())],
    ["a fetch that throws", (h) => h.reject(new TypeError("Failed to fetch"))],
    ["a malformed body", (h) => h.resolve(okResponse({ success: true }))],
    [
      "a reply for another order",
      (h) =>
        h.resolve(
          okResponse(makeQueueOrderReply({ id: "ord-2", orderNumber: "9002", internalStatus: "processing", nativeStatus: "processing", deduction: KNOWN_NONE, elsewhereByProduct: {} }))
        ),
    ],
  ])("%s on an unrefused order: false (the unknown deduction is stamped, but nothing was checked)", async (_label, fail) => {
    renderPage();
    await flush();
    const p = issue();
    await answerLatest(fail);
    await expect(p).resolves.toBe(false);
    expect(selected()?.deduction).toEqual(UNKNOWN_DEDUCTION("read-failed"));
  });

  it("the server answers unknown (match-error) on an unrefused order: false (stamped, and still not a check)", async () => {
    renderPage();
    await flush();
    const serverUnknown = makeQueueDeduction({ state: "unknown", reasons: ["match-error"], orderedUnits: 0, takenUnits: 0, elsewhereUnits: 0, owedUnits: null });
    const p = issue();
    await answerLatest((h) => h.resolve(replyWith(serverUnknown)));
    await expect(p).resolves.toBe(false);
    expect(selected()?.deduction).toMatchObject({ state: "unknown", reasons: ["match-error"] });
  });

  it("a failed read on a refused order (its facts kept): false", async () => {
    renderPage();
    await flush();
    await recheckAnswered((h) => h.resolve(replyWith(FULL_NOW, { 501: 2 })));
    const stampedFull = selected()?.deduction;
    const p = issue();
    await answerLatest((h) => h.resolve(unavailable503()));
    await expect(p).resolves.toBe(false);
    expect(selected()?.deduction).toBe(stampedFull);
    expect(refusalNow()).toBe(ALREADY_DONE);
  });

  it("superseded: false, even when its own answer was known; the latest check's known answer is true", async () => {
    renderPage();
    await flush();
    const first = issue();
    const second = issue();
    expect(queueCalls()).toHaveLength(2);
    await act(async () => {
      held[0].resolve(replyWith(KNOWN_NONE));
    });
    await flush();
    await expect(first).resolves.toBe(false);
    await act(async () => {
      held[1].resolve(replyWith(KNOWN_NONE));
    });
    await flush();
    await expect(second).resolves.toBe(true);
  });

  it("the selection moved before the answer: false, and nothing stamped", async () => {
    renderPage();
    await flush();
    const before = selected();
    const p = issue();
    act(() => {
      useWorkbench.getState().invalidateInFlightReads();
    });
    await answerLatest((h) => h.resolve(replyWith(makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 2, takenUnits: 1, owedUnits: 1 }))));
    await expect(p).resolves.toBe(false);
    expect(selected()).toBe(before);
  });

  it("the page is gone: false", async () => {
    const view = renderPage();
    await flush();
    const p = issue();
    view.unmount();
    await act(async () => {
      held[0].resolve(replyWith(KNOWN_NONE));
    });
    await expect(p).resolves.toBe(false);
  });
});

// ===========================================================================
// FR3 (FD2-3): a cancelled order + a successful re-check with a new status and a server-unknown deduction
// ===========================================================================

describe("[FR3 FD2-3] a cancelled order, then a SUCCESSFUL re-check answering 'processing' with a server-unknown deduction", () => {
  it("keeps every fact: the same object, still cancelled, still refused, Complete disabled; resolves false", async () => {
    act(() => {
      useWorkbench.getState().clearOrder();
      useWorkbench
        .getState()
        .selectExternalOrder({ ...ORDER, internalStatus: "cancelled", nativeStatus: "cancelled" } as ExternalOrder, ROWS, 1, OPENED);
    });
    renderPage();
    await flush();
    const before = selected();
    expect(refusalNow()).toBe(CANCELLED);
    expect(completeButton()).toBeDisabled();

    let p!: Promise<boolean>;
    act(() => {
      p = recheck()("ord-1");
    });
    const serverUnknown = makeQueueDeduction({ state: "unknown", reasons: ["match-error"], orderedUnits: 0, takenUnits: 0, elsewhereUnits: 0, owedUnits: null });
    await act(async () => {
      held[0].resolve(
        okResponse(
          makeQueueOrderReply({ id: "ord-1", orderNumber: "9001", internalStatus: "processing", nativeStatus: "processing", deduction: serverUnknown, elsewhereByProduct: {} })
        )
      );
    });
    await flush();
    await expect(p).resolves.toBe(false);
    expect(selected()).toBe(before);
    expect(selected()).toMatchObject({ status: "cancelled", nativeStatus: "cancelled" });
    expect(selected()?.deduction).toEqual(OPENED);
    expect(refusalNow()).toBe(CANCELLED);
    expect(screen.getByText(CANCELLED)).toBeInTheDocument();
    expect(completeButton()).toBeDisabled();
  });
});

// ===========================================================================
// Undo fulfilment M3 (plan 2026-12-07-undo-fulfilment REV 1.4, U-7 as amended
// by UF-G1R-3 + UF-OCR-3): THE PAGE'S REBUILD AFTER A DONE UNDO.
//
//   - BOTH render sites hand the list `onUndoFulfilmentDone`;
//   - the order: the products are re-read and AWAITED before the order read
//     (`refetchExternalOrder({ quiet: true })`) goes out;
//   - `true`: "The cart was rebuilt from the order.", plus "Removed from the
//     cart: {lines}." naming the lines added by hand (none: no clause);
//   - `false`: the order's facts are re-checked (`recheckOrderFacts`), so the
//     changed-since-open refusal shows at once, and NO toast (quiet);
//   - `"stale"`: nothing; another order selected (or the order cleared, or an
//     open in flight) meanwhile: nothing;
//   - the rebuilt cart reflects the stock AFTER the undo: a product the
//     fulfilment emptied shows its restored quantity (the products read
//     changes between calls);
//   - S1R-b FR3, untouched: a rebuild whose deduction read is unknown keeps
//     a fully taken out order refused.
//
// The products hook is swapped, for these cases only, for a stub whose rows
// change when its `refetch` lands (`useSyncExternalStore`, so the page
// re-renders with them as it does with react-query's).
//
// FR3-7 (UF-UCR-7, UF-UCR-8, UF-UOC-13): the cart is HELD (read-only, the
// page's `orderUpdating`) from the call until the rebuild answers; a products
// read that brought no fresh rows means NO rebuild, a re-check and no toast;
// and the build uses the rows that read RETURNED (the products key's, as the
// real hook leaves them before its refetch resolves `true`), even while the
// hook's rows on screen lag behind. The stub writes the page's QueryClient
// under the real hook's exact key, as the real hook does, and the key itself
// is pinned against the real hook at the end.
// ===========================================================================

describe("[M3, U-7] the page's rebuild after a done undo (onUndoFulfilmentDone)", () => {
  type UndoDone = (orderId: string) => Promise<void>;
  type Toasts = jest.Mock & Record<"error" | "success" | "info" | "warning" | "message", jest.Mock>;
  const toastMock = () => (jest.requireMock("sonner") as { toast: Toasts }).toast;
  const productsModule = jest.requireMock("@/hooks/use-inventory-products") as { useInventoryProducts: (...args: unknown[]) => unknown };

  const REBUILT = "The cart was rebuilt from the order.";

  /** The order before the undo: its one line fully fulfilled, the stock emptied by it. */
  const ORDER_DONE = {
    ...ORDER,
    items: [{ ...(ORDER.items as unknown as Array<Record<string, unknown>>)[0], fulfilledQty: 2 }],
  } as unknown as ExternalOrder;
  /** After the undo: the line not packed again (ORDER, fulfilledQty 0). */
  const ORDER_UNDONE = ORDER;
  const ORDER_2 = { ...ORDER, id: "ord-2", orderNumber: "9002", externalId: "9002" } as unknown as ExternalOrder;

  const rowsAt = (quantity: number) =>
    [{ id: 501, name: "Widget 10mg", currentQuantity: quantity }] as unknown as ProductWithQuantity[];
  const STOCK_BEFORE = rowsAt(0);
  const STOCK_AFTER = rowsAt(2);

  /** What the order's open read: fully taken out (Done, view only). */
  const FULL_OPENED: OrderDeduction = {
    state: "full",
    reasons: [],
    orderedUnits: 2,
    takenUnits: 2,
    owedUnits: 0,
    elsewhereUnits: 0,
    elsewhereByProduct: {},
    untrackedLines: 0,
  };
  /** What the queue reads after the undo: nothing taken out, 2 to pack. */
  const NONE_AFTER = makeQueueDeduction({ state: "none", orderedUnits: 2, takenUnits: 0, elsewhereUnits: 0 });

  // -- The products stub --
  const stock = { rows: STOCK_BEFORE, listeners: new Set<() => void>() };
  const setStockRows = (rows: ProductWithQuantity[]) => {
    stock.rows = rows;
    stock.listeners.forEach((listener) => listener());
  };
  let productsRefetch: jest.Mock<Promise<boolean>, []>;
  /** The real products hook's exact key at the page's location and order (pinned below). */
  const PRODUCTS_KEY = ["inventory-products", 1, "baseNameNumeric", "asc"];
  /**
   * Each products re-read in flight. `land(rows)`: the new rows in the products
   * key, on screen, and the read resolved (fresh). `landLagging(rows)`: in the
   * key and resolved, but the hook's rows on screen NOT yet (`showRows` later).
   * `fail()`: resolved with no fresh rows (the read failed; the key untouched).
   */
  let productsReads: Array<{
    land: (rows: ProductWithQuantity[]) => Promise<void>;
    landLagging: (rows: ProductWithQuantity[]) => Promise<void>;
    fail: () => Promise<void>;
  }>;
  const showRows = async (rows: ProductWithQuantity[]) => {
    await act(async () => {
      setStockRows(rows);
    });
  };
  function useProductsStub() {
    const data = React.useSyncExternalStore(
      (listener) => {
        stock.listeners.add(listener);
        return () => {
          stock.listeners.delete(listener);
        };
      },
      () => stock.rows
    );
    return { data, isLoading: false, isPlaceholderData: false, isSuccess: true, isFetching: false, isError: false, refetch: productsRefetch };
  }

  // -- The network: the order read and the queue (deduction) read --
  let orderAnswer: (url: string) => Promise<Response>;
  let queueAnswer: () => Promise<Response>;
  const orderReads = () => fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/api/orders/external/"));

  let spy: jest.SpyInstance;
  beforeEach(() => {
    stock.rows = STOCK_BEFORE;
    stock.listeners.clear();
    productsReads = [];
    productsRefetch = jest.fn(
      () =>
        new Promise<boolean>((resolve) => {
          productsReads.push({
            land: async (rows) => {
              await act(async () => {
                pageClient.setQueryData(PRODUCTS_KEY, rows);
                setStockRows(rows);
                resolve(true);
              });
            },
            landLagging: async (rows) => {
              await act(async () => {
                pageClient.setQueryData(PRODUCTS_KEY, rows);
                resolve(true);
              });
            },
            fail: async () => {
              await act(async () => {
                resolve(false);
              });
            },
          });
        })
    );
    spy = jest.spyOn(productsModule, "useInventoryProducts").mockImplementation(useProductsStub);
    orderAnswer = async (url) =>
      url === "/api/orders/external/ord-1" ? okResponse(ORDER_UNDONE) : okResponse(ORDER_2);
    queueAnswer = async () => replyWith(NONE_AFTER);
    fetchMock = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.startsWith("/api/workbench/queue")) return queueAnswer();
      if (url.startsWith("/api/orders/external/")) return orderAnswer(url);
      return okResponse({});
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    // The order as it stood when the undo was done: Done, the cart empty.
    act(() => {
      useWorkbench.getState().clearOrder();
      useWorkbench.getState().selectExternalOrder(ORDER_DONE, STOCK_BEFORE, 1, FULL_OPENED);
    });
  });

  afterEach(() => {
    spy.mockRestore();
    pageClient?.clear();
  });

  /** The page's handler, as the list was last handed it. */
  const undoDone = (): UndoDone => {
    const latest = listRenders[listRenders.length - 1];
    const handler = (latest?.props as ListProps & { onUndoFulfilmentDone?: UndoDone }).onUndoFulfilmentDone;
    if (!handler) throw new Error("the list was not handed onUndoFulfilmentDone");
    return handler;
  };
  const settle = async () => {
    for (let i = 0; i < 6; i += 1) await flush();
  };
  const toastCalls = () => {
    const t = toastMock();
    return [t, t.error, t.success, t.info, t.warning, t.message].reduce((n, fn) => n + fn.mock.calls.length, 0);
  };

  /** Renders the page, then calls the handler for ord-1 (the panel's dialog just reported a done undo). */
  async function undoneOnPage() {
    renderPage();
    await flush();
    expect(refusalNow()).toBe(ALREADY_DONE);
    jest.clearAllMocks();
    let state!: { settled: boolean; rejected: boolean };
    act(() => {
      state = track(undoDone()("ord-1"));
    });
    return state;
  }

  it.each<[string, number, boolean]>([
    ["the desktop Order Panel", 1024, true],
    ["the phone, above the products", 375, false],
  ])("[threading] %s (%i px) hands the list onUndoFulfilmentDone, the page's rebuild", async (_label, width, inPanel) => {
    setWidth(width);
    renderPage();
    await flush();
    expect(screen.getAllByTestId("to-pack-list-stub")).toHaveLength(1);
    const latest = listRenders[listRenders.length - 1];
    expect(latest.inOrderPanel()).toBe(inPanel);
    const handler = (latest.props as ListProps & { onUndoFulfilmentDone?: UndoDone }).onUndoFulfilmentDone;
    expect(typeof handler).toBe("function");
    // Rendering hands it over; nothing calls it.
    expect(productsRefetch).not.toHaveBeenCalled();
    // And it is the page's rebuild at this site too: the products are re-read first.
    act(() => {
      void handler!("ord-1");
    });
    expect(productsRefetch).toHaveBeenCalledTimes(1);
  });

  it("[order] the products are re-read and AWAITED before the order is: no order read while the stock is out", async () => {
    const state = await undoneOnPage();
    expect(productsRefetch).toHaveBeenCalledTimes(1);
    await settle();
    expect(orderReads()).toHaveLength(0);
    expect(queueCalls()).toHaveLength(0);
    expect(state.settled).toBe(false);

    await productsReads[0].land(STOCK_AFTER);
    await settle();
    // Then ONE rebuild: the order and its deduction, side by side, as `refetchExternalOrder` reads them.
    expect(orderReads().map(([u]) => String(u))).toEqual(["/api/orders/external/ord-1"]);
    expect(queueCalls().map(([u]) => String(u))).toEqual(["/api/workbench/queue?orderId=ord-1"]);
    expect(state).toEqual({ settled: true, rejected: false });
  });

  it("[true] the rebuilt cart reflects the stock AFTER the undo: the product the fulfilment emptied shows its restored quantity; the toast says it was rebuilt, with no 'Removed' clause", async () => {
    // Before: the line fully fulfilled, the product at 0 here, nothing in the cart.
    expect(useWorkbench.getState().orderItems).toEqual([]);
    const state = await undoneOnPage();
    // Anything that went out early has its answer by now (a build from the old rows would be done).
    await settle();
    expect(useWorkbench.getState().orderItems).toEqual([]);
    await productsReads[0].land(STOCK_AFTER);
    await settle();
    expect(state).toEqual({ settled: true, rejected: false });

    const items = useWorkbench.getState().orderItems;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ quantity: 2, fulfillmentItemId: "l-1", source: "wc-order" });
    expect(items[0].product).toMatchObject({ id: 501, currentQuantity: 2 });
    // Never built from the old rows: no "has none in stock here" line.
    expect(useWorkbench.getState().unmappedExternalItems).toEqual([]);
    expect(selected()?.orderLines).toEqual([{ itemId: "l-1", name: "Widget 10mg", quantity: 2, skippedClass: null }]);
    // The known deduction lifts Done.
    expect(refusalNow()).toBeNull();

    const t = toastMock();
    expect(t.info).toHaveBeenCalledTimes(1);
    expect(t.info).toHaveBeenCalledWith(REBUILT);
    expect(toastCalls()).toBe(1);
  });

  it("[true] with lines added by hand: the toast names them ('Removed from the cart: …'), and they are gone", async () => {
    act(() => {
      useWorkbench.getState().addItem({ id: 601, name: "Extra A", currentQuantity: 5 } as unknown as ProductWithQuantity, 1, "manual");
      useWorkbench.getState().addItem({ id: 602, name: "Extra B 5mg", currentQuantity: 5 } as unknown as ProductWithQuantity, 2, "manual");
    });
    expect(useWorkbench.getState().orderItems.map((item) => item.product.name)).toEqual(["Extra A", "Extra B 5mg"]);
    await undoneOnPage();
    await productsReads[0].land(STOCK_AFTER);
    await settle();

    expect(useWorkbench.getState().orderItems.map((item) => item.product.name)).toEqual(["Widget 10mg"]);
    const t = toastMock();
    expect(t.info).toHaveBeenCalledTimes(1);
    expect(t.info).toHaveBeenCalledWith(`${REBUILT} Removed from the cart: Extra A, Extra B 5mg.`);
    expect(toastCalls()).toBe(1);
  });

  it("[false] the order read fails: the order's facts are re-checked, so the changed-since-open refusal shows at once; NO toast (quiet), the cart untouched", async () => {
    orderAnswer = async () => ({ ok: false, status: 500, json: async () => ({}) }) as unknown as Response;
    const before = useWorkbench.getState();
    const state = await undoneOnPage();
    await productsReads[0].land(STOCK_AFTER);
    await settle();
    expect(state).toEqual({ settled: true, rejected: false });

    // The rebuild's own deduction read, then the re-check's: the same read, once more, after the order read failed.
    expect(orderReads()).toHaveLength(1);
    expect(queueCalls().map(([u]) => String(u))).toEqual([
      "/api/workbench/queue?orderId=ord-1",
      "/api/workbench/queue?orderId=ord-1",
    ]);
    const order = fetchMock.mock.calls.findIndex(([u]) => String(u).startsWith("/api/orders/external/"));
    const lastQueue = fetchMock.mock.calls.map(([u]) => String(u)).lastIndexOf("/api/workbench/queue?orderId=ord-1");
    expect(lastQueue).toBeGreaterThan(order);

    // Re-stamped onto the same selection: nothing is taken out now, the cart was built from "all taken out".
    expect(refusalNow()).toBe(CHANGED_SINCE_OPEN);
    expect(screen.getByText(CHANGED_SINCE_OPEN)).toBeInTheDocument();
    expect(useWorkbench.getState().selectionSeq).toBe(before.selectionSeq);
    expect(useWorkbench.getState().orderItems).toBe(before.orderItems);
    expect(toastCalls()).toBe(0);
  });

  it("[false] a thrown order read is the same: re-checked, no toast", async () => {
    orderAnswer = async () => {
      throw new TypeError("Failed to fetch");
    };
    await undoneOnPage();
    await productsReads[0].land(STOCK_AFTER);
    await settle();
    expect(queueCalls()).toHaveLength(2);
    expect(refusalNow()).toBe(CHANGED_SINCE_OPEN);
    expect(toastCalls()).toBe(0);
  });

  it("['stale'] the selection moved while the order read was out (same order, a new generation): nothing — no toast, no re-check, no build", async () => {
    let releaseOrder!: () => void;
    orderAnswer = () =>
      new Promise<Response>((resolve) => {
        releaseOrder = () => resolve(okResponse(ORDER_UNDONE));
      });
    const state = await undoneOnPage();
    await productsReads[0].land(STOCK_AFTER);
    await settle();
    expect(orderReads()).toHaveLength(1);
    act(() => {
      useWorkbench.getState().invalidateInFlightReads();
    });
    const before = useWorkbench.getState();
    await act(async () => {
      releaseOrder();
    });
    await settle();
    expect(state).toEqual({ settled: true, rejected: false });
    expect(queueCalls()).toHaveLength(1);
    expect(useWorkbench.getState().selectedExternalOrder).toBe(before.selectedExternalOrder);
    expect(useWorkbench.getState().orderItems).toBe(before.orderItems);
    expect(refusalNow()).toBe(ALREADY_DONE);
    expect(toastCalls()).toBe(0);
  });

  it.each<[string, () => void]>([
    ["another order was selected", () => useWorkbench.getState().selectExternalOrder(ORDER_2, STOCK_AFTER, 1, OPENED)],
    ["the order was cleared", () => useWorkbench.getState().clearExternalOrder()],
  ])("[moved on] %s while the stock was re-read: nothing — no order read, no re-check, no toast", async (_label, moveOn) => {
    const state = await undoneOnPage();
    act(() => {
      moveOn();
    });
    const after = useWorkbench.getState();
    await productsReads[0].land(STOCK_AFTER);
    await settle();
    expect(state).toEqual({ settled: true, rejected: false });
    expect(orderReads()).toHaveLength(0);
    expect(queueCalls()).toHaveLength(0);
    expect(useWorkbench.getState().selectedExternalOrder).toBe(after.selectedExternalOrder);
    expect(useWorkbench.getState().orderItems).toBe(after.orderItems);
    expect(toastCalls()).toBe(0);
  });

  it("[moved on] another order selected while the order read was out: its answer is stale, and the new order stands", async () => {
    let releaseOrder!: () => void;
    orderAnswer = () =>
      new Promise<Response>((resolve) => {
        releaseOrder = () => resolve(okResponse(ORDER_UNDONE));
      });
    await undoneOnPage();
    await productsReads[0].land(STOCK_AFTER);
    await settle();
    act(() => {
      useWorkbench.getState().selectExternalOrder(ORDER_2, STOCK_AFTER, 1, OPENED);
    });
    await act(async () => {
      releaseOrder();
    });
    await settle();
    expect(selected()?.id).toBe("ord-2");
    expect(queueCalls()).toHaveLength(1);
    expect(toastCalls()).toBe(0);
  });

  it("[moved on] an open in flight (the operator's newer choice) when the stock lands: nothing is rebuilt, and the open completes", async () => {
    let releaseOpen!: () => void;
    orderAnswer = (url) =>
      url === "/api/orders/external/ord-2"
        ? new Promise<Response>((resolve) => {
            releaseOpen = () => resolve(okResponse(ORDER_2));
          })
        : Promise.resolve(okResponse(ORDER_UNDONE));
    await undoneOnPage();
    const latest = listRenders[listRenders.length - 1];
    const open = (latest.props as ListProps & { onOrderSelected?: (id: string, n: string) => void }).onOrderSelected!;
    act(() => {
      void open("ord-2", "9002");
    });
    await settle();
    expect(orderReads().map(([u]) => String(u))).toEqual(["/api/orders/external/ord-2"]);
    await productsReads[0].land(STOCK_AFTER);
    await settle();
    // ord-1 is still the selection, but it is being replaced: no rebuild of it.
    expect(orderReads().map(([u]) => String(u))).toEqual(["/api/orders/external/ord-2"]);
    await act(async () => {
      releaseOpen();
    });
    await settle();
    expect(selected()?.id).toBe("ord-2");
    expect(toastMock().info).not.toHaveBeenCalled();
  });

  it("[FR3 keep, untouched] the rebuild's deduction read is unknown (a 503): the cart is rebuilt, but the fully taken out order STAYS refused", async () => {
    queueAnswer = async () => unavailable503();
    const keptDeduction = selected()?.deduction;
    await undoneOnPage();
    await productsReads[0].land(STOCK_AFTER);
    await settle();

    // Rebuilt (a new selection, from the stock after the undo) ...
    expect(useWorkbench.getState().orderItems.map((item) => [item.product.id, item.quantity])).toEqual([[501, 2]]);
    // ... yet it cannot disprove "all taken out": the deduction and the refusal are kept.
    expect(selected()?.deduction).toBe(keptDeduction);
    expect(selected()?.deduction?.state).toBe("full");
    expect(refusalNow()).toBe(ALREADY_DONE);
    expect(screen.getByText(ALREADY_DONE)).toBeInTheDocument();
    expect(completeButton()).toBeDisabled();
    expect(toastMock().info).toHaveBeenCalledWith(REBUILT);
  });

  it("[FR3 control] a KNOWN deduction in the rebuild lifts the refusal (the keep is only for an unknown one)", async () => {
    await undoneOnPage();
    await productsReads[0].land(STOCK_AFTER);
    await settle();
    expect(selected()?.deduction?.state).toBe("none");
    expect(refusalNow()).toBeNull();
  });

  // -- FR3-7 --

  const UPDATING = "Updating this order for Main…";
  /** The cart line's controls (its steppers, its quantity, its bin), found from its name (the row's heading). */
  const lineButtons = (name: string) => {
    const row = screen.getByText(name, { selector: "h4" }).closest<HTMLElement>("div.rounded-xl");
    if (!row) throw new Error(`no cart row for ${name}`);
    const buttons = within(row).getAllByRole("button");
    expect(buttons).toHaveLength(4);
    return buttons;
  };

  it("[FR3-7 (a)] the cart is READ-ONLY from the call until the rebuild answers: no line can change, and the notice says the order is updating", async () => {
    act(() => {
      useWorkbench.getState().addItem({ id: 601, name: "Extra A", currentQuantity: 5 } as unknown as ProductWithQuantity, 2, "manual");
    });
    renderPage();
    await flush();
    // Before: the hand-added line is editable, and nothing says it is updating.
    expect(lineButtons("Extra A").some((button) => !(button as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.queryByText(UPDATING)).toBeNull();
    jest.clearAllMocks();

    let state!: { settled: boolean; rejected: boolean };
    act(() => {
      state = track(undoDone()("ord-1"));
    });
    await settle();
    // Held while the stock is re-read: every control of the line is disabled.
    expect(state.settled).toBe(false);
    for (const button of lineButtons("Extra A")) expect(button).toBeDisabled();
    expect(screen.getByText(UPDATING)).toBeInTheDocument();
    // A tap on the line's bin does nothing.
    fireEvent.click(lineButtons("Extra A")[lineButtons("Extra A").length - 1]);
    expect(useWorkbench.getState().orderItems.map((item) => item.product.name)).toEqual(["Extra A"]);

    // Held while the order is re-read too.
    let releaseOrder!: () => void;
    orderAnswer = () =>
      new Promise<Response>((resolve) => {
        releaseOrder = () => resolve(okResponse(ORDER_UNDONE));
      });
    await productsReads[0].land(STOCK_AFTER);
    await settle();
    expect(orderReads()).toHaveLength(1);
    for (const button of lineButtons("Extra A")) expect(button).toBeDisabled();
    expect(screen.getByText(UPDATING)).toBeInTheDocument();

    await act(async () => {
      releaseOrder();
    });
    await settle();
    expect(state).toEqual({ settled: true, rejected: false });
    // Rebuilt from the order, and released: the notice is gone, the hand line went (and was named).
    expect(useWorkbench.getState().orderItems.map((item) => item.product.name)).toEqual(["Widget 10mg"]);
    expect(screen.queryByText(UPDATING)).toBeNull();
    expect(toastMock().info).toHaveBeenCalledWith(`${REBUILT} Removed from the cart: Extra A.`);
  });

  it("[FR3-7 (b)] a products read that brought no fresh rows: NO rebuild (no order read), the order is re-checked, no toast, and the hold is released", async () => {
    const before = useWorkbench.getState();
    const state = await undoneOnPage();
    expect(screen.getByText(UPDATING)).toBeInTheDocument();
    await productsReads[0].fail();
    await settle();
    expect(state).toEqual({ settled: true, rejected: false });
    expect(orderReads()).toHaveLength(0);
    // The re-check: the order's queue read, once.
    expect(queueCalls().map(([u]) => String(u))).toEqual(["/api/workbench/queue?orderId=ord-1"]);
    expect(refusalNow()).toBe(CHANGED_SINCE_OPEN);
    expect(useWorkbench.getState().selectionSeq).toBe(before.selectionSeq);
    expect(useWorkbench.getState().orderItems).toBe(before.orderItems);
    expect(toastCalls()).toBe(0);
    expect(screen.queryByText(UPDATING)).toBeNull();
  });

  it("[FR3-7 (b)] the build uses the stock the read RETURNED, even while the hook's rows on screen lag behind", async () => {
    const state = await undoneOnPage();
    await productsReads[0].landLagging(STOCK_AFTER);
    await settle();
    // The hook's rows on screen are still the old ones ...
    expect(stock.rows).toBe(STOCK_BEFORE);
    expect(state).toEqual({ settled: true, rejected: false });
    // ... yet the cart was built from the returned rows: the restored units, no "none in stock here".
    const items = useWorkbench.getState().orderItems;
    expect(items).toHaveLength(1);
    expect(items[0].product).toMatchObject({ id: 501, currentQuantity: 2 });
    expect(useWorkbench.getState().unmappedExternalItems).toEqual([]);
    expect(selected()?.builtAtLocationId).toBe(1);
    expect(toastMock().info).toHaveBeenCalledWith(REBUILT);

    // The rows arriving on screen later rebuild nothing.
    const built = useWorkbench.getState().selectionSeq;
    await showRows(STOCK_AFTER);
    await settle();
    expect(useWorkbench.getState().selectionSeq).toBe(built);
    expect(orderReads()).toHaveLength(1);
  });
});

describe("[FR3-7 (b)] the products key the undo rebuild reads is the REAL products hook's", () => {
  it("useInventoryProducts({ locationId, sortBy: 'baseNameNumeric', sortOrder: 'asc' }) keeps its rows under ['inventory-products', locationId, 'baseNameNumeric', 'asc'], fresh once its refetch resolves true", async () => {
    const { useInventoryProducts: realHook } = jest.requireActual("@/hooks/use-inventory-products") as {
      useInventoryProducts: (options: { locationId: number | null; sortBy?: string; sortOrder?: "asc" | "desc" }) => {
        data?: ProductWithQuantity[];
        refetch: () => Promise<boolean>;
      };
    };
    let quantity = 0;
    fetchMock = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.startsWith("/api/products")) return okResponse({ products: [{ id: 501, name: "Widget 10mg" }] });
      if (url.startsWith("/api/inventory/current-fast")) return okResponse({ inventory: [{ productId: 501, quantity, version: 1 }] });
      return okResponse({});
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => realHook({ locationId: 1, sortBy: "baseNameNumeric", sortOrder: "asc" }), { wrapper });
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    quantity = 2;
    let fresh = false;
    await act(async () => {
      fresh = await result.current.refetch();
    });
    expect(fresh).toBe(true);
    expect(client.getQueryData<ProductWithQuantity[]>(["inventory-products", 1, "baseNameNumeric", "asc"])?.[0]).toMatchObject({
      id: 501,
      currentQuantity: 2,
    });
    client.clear();
  });
});
