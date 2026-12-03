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
import { act, fireEvent, render, screen } from "@testing-library/react";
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
