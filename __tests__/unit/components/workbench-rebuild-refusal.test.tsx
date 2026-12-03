/** @jest-environment jsdom */
//
// Facelift F3 S1R-b FR3 (FD2-1; FR2's rule, extended to the rebuild) — A
// REBUILD NEVER REMOVES A REFUSAL IT CANNOT DISPROVE.
//
// `refetchExternalOrder` (the location-switch rebuild, and the after-mapping
// refetch) reads the order and its deduction and builds a new selection. When
// the deduction read gives the unknown deduction (it failed, or the server
// could not work it out) and the order selected now is this one and its
// DEDUCTION refuses it (fully taken out, or changed since open), the cart is
// rebuilt as always but the order keeps its current `deduction` and
// `builtFacts` (`selectExternalOrder`'s `keep`): `full` stays full, and
// changed-since-open stays changed, so Complete stays disabled.
//
//   (a) a `full` order + a location-switch rebuild whose queue read answers
//       503: still full, the refusal shown, Complete disabled, the cart
//       rebuilt at the new location;
//   (b) a changed-since-open order + the after-mapping refetch whose queue
//       read throws: still changed (the kept `builtFacts` against the kept
//       `deduction`), Complete disabled, the cart rebuilt;
//   (c) control: an unrefused `partly` order + a failed rebuild read: the
//       unknown `read-failed` deduction and its acknowledgement, as today;
//   (d) control: a `full` order + a rebuild whose read answers `partly`: the
//       refusal lifts (a known answer always builds);
//   (e) a server-unknown (`match-error`) answer cannot disprove `full` either;
//   (f) the status is the detail read's: a cancellation gets no keep (the
//       rebuild stamps the status afresh), so a cancelled order the detail
//       read now calls processing takes the unknown deduction and its
//       acknowledgement, never the old known one; and one still cancelled
//       stays refused;
//   (g) the store: `selectExternalOrder`'s `keep` gives the selection its
//       deduction and build facts unchanged; everything else is built fresh.

import * as React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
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

let locationContext: { selectedLocationId: number | null; selectedLocation: { id: number; name: string } | null };
jest.mock("@/contexts/location-context", () => ({
  useLocation: () => ({
    locations: [
      { id: 1, name: "Main" },
      { id: 2, name: "Overflow" },
    ],
    isLoading: false,
    loadFailed: false,
    ...locationContext,
  }),
}));

type ProductsAnswer = { data: unknown[] | undefined; isLoading: boolean; isPlaceholderData: boolean; isSuccess: boolean };
let productsByLocation: Record<number, ProductsAnswer>;
jest.mock("@/hooks/use-inventory-products", () => ({
  useInventoryProducts: ({ locationId }: { locationId: number | null }) => ({
    ...(locationId !== null && productsByLocation[locationId]
      ? productsByLocation[locationId]
      : { data: undefined, isLoading: false, isPlaceholderData: false, isSuccess: false }),
    refetch: jest.fn(),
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
jest.mock("@/components/workbench/complete-order-dialog", () => ({ CompleteOrderDialog: () => null }));
jest.mock("@/components/workbench/order-queue", () => ({ OrderQueue: () => null }));
jest.mock("@/components/workbench/mobile-cart-sheet", () => ({ MobileCartSheet: () => null }));
jest.mock("@/components/workbench/to-pack-list", () => ({ ToPackList: () => null }));

/** The desktop alert's `onItemMapped`: the page's after-mapping refetch. */
let alertProps: { onItemMapped?: () => unknown } | null;
jest.mock("@/components/workbench/unmapped-items-alert", () => ({
  UnmappedItemsAlert: (props: { onItemMapped?: () => unknown }) => {
    alertProps = props;
    return null;
  },
}));

import { toast } from "sonner";
import WorkbenchPage from "@/app/(app)/workbench/page";
import { orderGates } from "@/components/workbench/order-list";
import { useWorkbench } from "@/hooks/use-workbench";
import { UNKNOWN_DEDUCTION, type OrderDeduction } from "@/lib/reconciliation/order-deduction-state";
import type { ExternalOrder } from "@/types/external-orders";
import type { ProductWithQuantity } from "@/types/product";
import { makeQueueDeduction, makeQueueOrderReply } from "../../fixtures/workbench-queue";

// ---------------------------------------------------------------------------
// The strings, verbatim
// ---------------------------------------------------------------------------

const ALREADY_DONE = "Done: everything for this order was taken out. View only.";
const CHANGED_SINCE_OPEN =
  "Stock for this order changed since you opened it. Clear it and open it again so the cart is current.";
const CANCELLED = "This order was cancelled. There's nothing to take out.";
const UNKNOWN_ACK = "Couldn't check what was already taken out for this order.";
const REBUILT_OVERFLOW = "Location changed to Overflow — order 9001 was rebuilt with this location's stock.";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

type ExternalItem = NonNullable<ExternalOrder["items"]>[number];

const LINE = {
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
} as unknown as ExternalItem;

/** A line not set up yet; mapped to product 502 by the time the refetch reads the order. */
const UNMAPPED_LINE = {
  ...LINE,
  id: "l-2",
  externalProductId: "wc-2",
  name: "Gadget 5mg",
  quantity: 1,
  productLinkId: null,
  isMapped: false,
  productLink: null,
} as unknown as ExternalItem;
const NOW_MAPPED_LINE = {
  ...UNMAPPED_LINE,
  productLinkId: "pl-2",
  isMapped: true,
  productLink: { internalProductId: 502, internalProduct: { id: 502 } },
} as unknown as ExternalItem;

const makeOrder = (items: ExternalItem[], status = "processing"): ExternalOrder =>
  ({
    id: "ord-1",
    companyId: "co-1",
    integrationId: "int-1",
    externalId: "9001",
    orderNumber: "9001",
    total: 1,
    customerName: "Ada L",
    internalStatus: status,
    nativeStatus: status,
    items,
  }) as unknown as ExternalOrder;

/** Main (1) holds 10 of 501 and 3 of 502; Overflow (2) holds 5 of 501. */
const MAIN_ROWS = [
  { id: 501, name: "Widget 10mg", currentQuantity: 10 },
  { id: 502, name: "Gadget 5mg", currentQuantity: 3 },
] as unknown as ProductWithQuantity[];
const OVERFLOW_ROWS = [{ id: 501, name: "Widget 10mg", currentQuantity: 5 }] as unknown as ProductWithQuantity[];

const settled = (data: unknown[]): ProductsAnswer => ({ data, isLoading: false, isPlaceholderData: false, isSuccess: true });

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
const FULL: OrderDeduction = {
  state: "full",
  reasons: [],
  orderedUnits: 2,
  takenUnits: 2,
  owedUnits: 0,
  elsewhereUnits: 2,
  elsewhereByProduct: { 501: 2 },
  untrackedLines: 0,
};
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

// ---------------------------------------------------------------------------
// Harness: a router over fetch (the detail read and the deduction read)
// ---------------------------------------------------------------------------

type Answer = () => Promise<Response>;
const ok = (body: unknown): Answer => async () => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const unavailable503: Answer = async () =>
  ({ ok: false, status: 503, json: async () => ({ error: "busy", code: "QUEUE_UNAVAILABLE" }) }) as unknown as Response;
const thrown: Answer = async () => {
  throw new TypeError("Failed to fetch");
};
/** An order-mode reply for ord-1 carrying this deduction (and statuses). */
const queueWith = (
  deduction: ReturnType<typeof makeQueueDeduction>,
  elsewhereByProduct: Record<number, number> = {},
  status = "processing"
): Answer =>
  ok(
    makeQueueOrderReply({ id: "ord-1", orderNumber: "9001", internalStatus: status, nativeStatus: status, deduction, elsewhereByProduct })
  );

let detailAnswer: Answer;
let queueAnswer: Answer;
let fetchMock: jest.Mock;
const detailReads = () => fetchMock.mock.calls.filter(([u]) => String(u) === "/api/orders/external/ord-1");
const queueReads = () => fetchMock.mock.calls.filter(([u]) => String(u) === "/api/workbench/queue?orderId=ord-1");

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => (
    <QueryClientProvider client={client}>
      <WorkbenchPage />
    </QueryClientProvider>
  );
  const view = render(ui());
  return { rerender: () => view.rerender(ui()) };
}

const setWidth = (width: number) =>
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });

const selected = () => useWorkbench.getState().selectedExternalOrder;
const refusalNow = () => orderGates(selected()).refusal;
const completeButton = () => screen.getByRole("button", { name: "Complete & Fulfill" });

/** Built at Main from Main's rows, with this deduction (the open's build). */
function selectAtMain(order: ExternalOrder, deduction: OrderDeduction) {
  act(() => {
    useWorkbench.getState().selectExternalOrder(order, MAIN_ROWS, 1, deduction);
  });
}

/** A re-check's known answer, re-stamped onto the same selection (the Complete dialog's or the panel's). */
function restamp(deduction: OrderDeduction) {
  act(() => {
    const s = useWorkbench.getState();
    expect(s.restampOrderFacts(s.selectionSeq, "ord-1", { deduction })).toBe(true);
  });
}

/** The shell's location moves to Overflow, whose rows have arrived: the rebuild goes out. */
async function switchToOverflowAndRebuild(rerender: () => void) {
  locationContext = { selectedLocationId: 2, selectedLocation: { id: 2, name: "Overflow" } };
  productsByLocation[2] = settled(OVERFLOW_ROWS);
  rerender();
  await waitFor(() => expect(toast.info).toHaveBeenCalledWith(REBUILT_OVERFLOW));
  await act(async () => {});
  expect(detailReads()).toHaveLength(1);
  expect(queueReads()).toHaveLength(1);
  expect(selected()?.builtAtLocationId).toBe(2);
}

/** The cart, as [line, product's stock in the rows it was built from, quantity]. */
const cartNow = () =>
  useWorkbench.getState().orderItems.map((i) => [i.fulfillmentItemId, i.product.currentQuantity, i.quantity]);

beforeEach(() => {
  jest.clearAllMocks();
  alertProps = null;
  setWidth(1024);
  locationContext = { selectedLocationId: 1, selectedLocation: { id: 1, name: "Main" } };
  productsByLocation = { 1: settled(MAIN_ROWS) };
  detailAnswer = ok(makeOrder([LINE]));
  queueAnswer = queueWith(makeQueueDeduction());
  fetchMock = jest.fn(async (input: unknown) => {
    const url = String(input);
    if (url === "/api/orders/external/ord-1") return detailAnswer();
    if (url.startsWith("/api/workbench/queue")) return queueAnswer();
    return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  act(() => {
    useWorkbench.getState().clearOrder();
    useWorkbench.getState().clearQueue();
  });
  localStorage.clear();
});

afterAll(() => setWidth(1024));

// ===========================================================================
// The location-switch rebuild
// ===========================================================================

describe("[FR3 FD2-1] the location rebuild keeps a refusal it cannot disprove", () => {
  it("(a) a 'full' order, then a rebuild whose queue read answers 503: still full, the refusal shown, Complete disabled, the cart rebuilt at Overflow", async () => {
    selectAtMain(makeOrder([LINE]), FULL);
    const { rerender } = renderPage();
    await act(async () => {});
    const before = selected()!;
    const seqBefore = useWorkbench.getState().selectionSeq;
    expect(refusalNow()).toBe(ALREADY_DONE);
    expect(completeButton()).toBeDisabled();
    expect(cartNow()).toEqual([["l-1", 10, 2]]);

    queueAnswer = unavailable503;
    await switchToOverflowAndRebuild(rerender);

    // The cart is rebuilt from Overflow's rows: a new selection.
    expect(useWorkbench.getState().selectionSeq).toBeGreaterThan(seqBefore);
    expect(selected()).not.toBe(before);
    expect(cartNow()).toEqual([["l-1", 5, 2]]);
    // The deduction and the build facts are the order's own, unchanged.
    expect(selected()?.deduction).toBe(before.deduction);
    expect(selected()?.deduction?.state).toBe("full");
    expect(selected()?.builtFacts).toBe(before.builtFacts);
    expect(refusalNow()).toBe(ALREADY_DONE);
    expect(orderGates(selected()).acknowledgements).toEqual([]);
    expect(screen.getByText(ALREADY_DONE)).toBeInTheDocument();
    expect(completeButton()).toBeDisabled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("(a') 'full' by a re-stamp (opened unrefused, the dialog's check answered full), then a rebuild whose queue read throws: still full", async () => {
    selectAtMain(makeOrder([LINE]), OPENED);
    restamp(FULL);
    const { rerender } = renderPage();
    await act(async () => {});
    const before = selected()!;
    expect(refusalNow()).toBe(ALREADY_DONE);

    queueAnswer = thrown;
    await switchToOverflowAndRebuild(rerender);

    expect(selected()?.deduction).toBe(before.deduction);
    expect(selected()?.builtFacts).toBe(before.builtFacts);
    expect(refusalNow()).toBe(ALREADY_DONE);
    expect(completeButton()).toBeDisabled();
    expect(cartNow()).toEqual([["l-1", 5, 2]]);
  });

  it("(FD3-2) the keep reads the selection AT ANSWER TIME: a re-check stamps 'full' while the rebuild is in flight, then the rebuild's queue read fails: still full, Complete disabled", async () => {
    selectAtMain(makeOrder([LINE]), PARTLY);
    const { rerender } = renderPage();
    await act(async () => {});
    expect(refusalNow()).toBeNull();

    // The rebuild goes out, and its detail read is HELD.
    let releaseDetail!: (r: Response) => void;
    detailAnswer = () => new Promise<Response>((resolve) => (releaseDetail = resolve));
    queueAnswer = unavailable503;
    locationContext = { selectedLocationId: 2, selectedLocation: { id: 2, name: "Overflow" } };
    productsByLocation[2] = settled(OVERFLOW_ROWS);
    rerender();
    await waitFor(() => expect(detailReads()).toHaveLength(1));

    // Meanwhile a re-check (the panel's, or the dialog's) answers 'full' onto the SAME selection.
    restamp(FULL);
    const stamped = selected()!;
    expect(refusalNow()).toBe(ALREADY_DONE);

    // The rebuild lands with a failed queue read: it must keep the refusal the re-check found.
    await act(async () => {
      releaseDetail(await ok(makeOrder([LINE]))());
    });
    await waitFor(() => expect(selected()?.builtAtLocationId).toBe(2));
    expect(selected()?.deduction).toBe(stamped.deduction);
    expect(selected()?.deduction?.state).toBe("full");
    expect(refusalNow()).toBe(ALREADY_DONE);
    expect(orderGates(selected()).acknowledgements).toEqual([]);
    expect(completeButton()).toBeDisabled();
  });

  it("(c) control: an unrefused 'partly' order, then a rebuild whose queue read answers 503: the unknown read-failed deduction and its acknowledgement, as today", async () => {
    selectAtMain(makeOrder([LINE]), PARTLY);
    const { rerender } = renderPage();
    await act(async () => {});
    expect(refusalNow()).toBeNull();

    queueAnswer = unavailable503;
    await switchToOverflowAndRebuild(rerender);

    expect(selected()?.deduction).toEqual(UNKNOWN_DEDUCTION("read-failed"));
    expect(selected()?.builtFacts).toBeNull();
    expect(refusalNow()).toBeNull();
    expect(orderGates(selected()).acknowledgements.map((a) => a.sentence)).toContain(UNKNOWN_ACK);
    expect(cartNow()).toEqual([["l-1", 5, 2]]);
    // Complete opens the dialog, which asks for the acknowledgement.
    expect(completeButton()).toBeEnabled();
  });

  it("(d) control: a 'full' order, then a rebuild whose queue read answers 'partly': the refusal lifts (a known answer always builds)", async () => {
    selectAtMain(makeOrder([LINE]), FULL);
    const { rerender } = renderPage();
    await act(async () => {});
    expect(refusalNow()).toBe(ALREADY_DONE);
    expect(completeButton()).toBeDisabled();

    queueAnswer = queueWith(
      makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 2, takenUnits: 1, owedUnits: 1, elsewhereUnits: 1 }),
      { 501: 1 }
    );
    await switchToOverflowAndRebuild(rerender);

    expect(selected()?.deduction).toEqual(PARTLY);
    expect(selected()?.builtFacts).toEqual({ takenUnits: 1, elsewhereUnits: 1, owedUnits: 1 });
    expect(refusalNow()).toBeNull();
    expect(screen.queryByText(ALREADY_DONE)).toBeNull();
    expect(completeButton()).toBeEnabled();
  });

  it("(e) a 'full' order, then a rebuild the SERVER answers unknown (match-error): it cannot disprove the refusal either", async () => {
    selectAtMain(makeOrder([LINE]), FULL);
    const { rerender } = renderPage();
    await act(async () => {});
    const before = selected()!;

    queueAnswer = queueWith(
      makeQueueDeduction({ state: "unknown", reasons: ["match-error"], orderedUnits: 0, takenUnits: 0, elsewhereUnits: 0, owedUnits: null })
    );
    await switchToOverflowAndRebuild(rerender);

    expect(selected()?.deduction).toBe(before.deduction);
    expect(selected()?.builtFacts).toBe(before.builtFacts);
    expect(refusalNow()).toBe(ALREADY_DONE);
    expect(completeButton()).toBeDisabled();
  });

  it("(f) a cancelled order the detail read now calls processing, and a failed queue read: the status is the detail read's, and the deduction is the unknown one (no keep for a cancellation)", async () => {
    selectAtMain(makeOrder([LINE], "cancelled"), OPENED);
    const { rerender } = renderPage();
    await act(async () => {});
    expect(refusalNow()).toBe(CANCELLED);

    detailAnswer = ok(makeOrder([LINE], "processing"));
    queueAnswer = unavailable503;
    await switchToOverflowAndRebuild(rerender);

    expect(selected()).toMatchObject({ status: "processing", nativeStatus: "processing" });
    expect(selected()?.deduction).toEqual(UNKNOWN_DEDUCTION("read-failed"));
    expect(selected()?.builtFacts).toBeNull();
    expect(refusalNow()).toBeNull();
    // Never the old known deduction with no acknowledgement: the dialog asks.
    expect(orderGates(selected()).acknowledgements.map((a) => a.sentence)).toContain(UNKNOWN_ACK);
  });

  it("(f') control: a cancelled order the detail read still calls cancelled, and a failed queue read: still refused", async () => {
    selectAtMain(makeOrder([LINE], "cancelled"), OPENED);
    const { rerender } = renderPage();
    await act(async () => {});

    detailAnswer = ok(makeOrder([LINE], "cancelled"));
    queueAnswer = unavailable503;
    await switchToOverflowAndRebuild(rerender);

    expect(selected()).toMatchObject({ status: "cancelled", nativeStatus: "cancelled" });
    expect(refusalNow()).toBe(CANCELLED);
    expect(screen.getByText(CANCELLED)).toBeInTheDocument();
    expect(completeButton()).toBeDisabled();
  });
});

// ===========================================================================
// The after-mapping refetch
// ===========================================================================

describe("[FR3 FD2-1] the after-mapping refetch keeps a refusal it cannot disprove", () => {
  it("(b) a changed-since-open order, then the refetch whose queue read throws: still changed, Complete disabled, the cart rebuilt with the newly mapped line", async () => {
    selectAtMain(makeOrder([LINE, UNMAPPED_LINE]), OPENED);
    // The dialog's (or the panel's) check answered: one unit taken out since the open.
    restamp(PARTLY);
    renderPage();
    await act(async () => {});
    const before = selected()!;
    const seqBefore = useWorkbench.getState().selectionSeq;
    expect(refusalNow()).toBe(CHANGED_SINCE_OPEN);
    expect(completeButton()).toBeDisabled();
    expect(cartNow()).toEqual([["l-1", 10, 2]]);
    expect(useWorkbench.getState().unmappedExternalItems.map((i) => i.externalItemId)).toEqual(["l-2"]);
    expect(alertProps?.onItemMapped).toBeDefined();

    // The operator maps the line; the refetch reads the order, and the queue read throws.
    detailAnswer = ok(makeOrder([LINE, NOW_MAPPED_LINE]));
    queueAnswer = thrown;
    await act(async () => {
      await alertProps!.onItemMapped!();
    });
    await act(async () => {});

    expect(detailReads()).toHaveLength(1);
    expect(queueReads()).toHaveLength(1);
    // Rebuilt: a new selection, the newly mapped line in the cart.
    expect(useWorkbench.getState().selectionSeq).toBeGreaterThan(seqBefore);
    expect(cartNow()).toEqual([
      ["l-1", 10, 2],
      ["l-2", 3, 1],
    ]);
    expect(useWorkbench.getState().unmappedExternalItems).toEqual([]);
    // The kept builtFacts (from the open) against the kept deduction: still changed.
    expect(selected()?.deduction).toBe(before.deduction);
    expect(selected()?.builtFacts).toBe(before.builtFacts);
    expect(selected()?.builtFacts).toEqual({ takenUnits: 0, elsewhereUnits: 0, owedUnits: 2 });
    expect(refusalNow()).toBe(CHANGED_SINCE_OPEN);
    expect(screen.getByText(CHANGED_SINCE_OPEN)).toBeInTheDocument();
    expect(completeButton()).toBeDisabled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("(b) control: an unchanged order, then the refetch whose queue read throws: the unknown deduction and its acknowledgement", async () => {
    selectAtMain(makeOrder([LINE, UNMAPPED_LINE]), OPENED);
    renderPage();
    await act(async () => {});
    expect(refusalNow()).toBeNull();

    detailAnswer = ok(makeOrder([LINE, NOW_MAPPED_LINE]));
    queueAnswer = thrown;
    await act(async () => {
      await alertProps!.onItemMapped!();
    });
    await act(async () => {});

    expect(selected()?.deduction).toEqual(UNKNOWN_DEDUCTION("read-failed"));
    expect(selected()?.builtFacts).toBeNull();
    expect(refusalNow()).toBeNull();
    expect(orderGates(selected()).acknowledgements.map((a) => a.sentence)).toContain(UNKNOWN_ACK);
    expect(completeButton()).toBeEnabled();
  });
});

// ===========================================================================
// The store's keep
// ===========================================================================

describe("[FR3 FD2-1] (g) selectExternalOrder's keep", () => {
  it("gives the selection the kept deduction and build facts unchanged; the cart, the lines, the location, the statuses and the generation are the fresh build's", () => {
    selectAtMain(makeOrder([LINE, UNMAPPED_LINE]), OPENED);
    const keptDeduction = FULL;
    const keptFacts = { takenUnits: 0, elsewhereUnits: 0, owedUnits: 2 };
    const seqBefore = useWorkbench.getState().selectionSeq;
    act(() => {
      useWorkbench
        .getState()
        .selectExternalOrder(makeOrder([LINE, NOW_MAPPED_LINE], "on-hold"), OVERFLOW_ROWS, 2, UNKNOWN_DEDUCTION("read-failed"), {
          deduction: keptDeduction,
          builtFacts: keptFacts,
        });
    });
    const state = useWorkbench.getState();
    expect(state.selectedExternalOrder?.deduction).toBe(keptDeduction);
    expect(state.selectedExternalOrder?.builtFacts).toBe(keptFacts);
    expect(state.selectionSeq).toBe(seqBefore + 1);
    expect(state.selectedExternalOrder).toMatchObject({ builtAtLocationId: 2, status: "on-hold", nativeStatus: "on-hold" });
    // 502 is not in Overflow's rows: the newly mapped line is skipped there, as any build would.
    expect(cartNow()).toEqual([["l-1", 5, 2]]);
    expect(state.unmappedExternalItems.map((i) => [i.externalItemId, i.class])).toEqual([["l-2", "unavailable"]]);
    expect(state.selectedExternalOrder?.orderLines?.map((l) => [l.itemId, l.skippedClass])).toEqual([
      ["l-1", null],
      ["l-2", "unavailable"],
    ]);
  });

  it("a kept null builtFacts stays null", () => {
    act(() => {
      useWorkbench.getState().selectExternalOrder(makeOrder([LINE]), MAIN_ROWS, 1, UNKNOWN_DEDUCTION("read-failed"), {
        deduction: FULL,
        builtFacts: null,
      });
    });
    expect(selected()?.deduction).toBe(FULL);
    expect(selected()?.builtFacts).toBeNull();
  });

  it("without keep, the build is today's: the deduction from its caller, the build facts from a known one", () => {
    act(() => {
      useWorkbench.getState().selectExternalOrder(makeOrder([LINE]), MAIN_ROWS, 1, PARTLY);
    });
    expect(selected()?.deduction).toBe(PARTLY);
    expect(selected()?.builtFacts).toEqual({ takenUnits: 1, elsewhereUnits: 1, owedUnits: 1 });
    act(() => {
      useWorkbench.getState().selectExternalOrder(makeOrder([LINE]), MAIN_ROWS, 1, UNKNOWN_DEDUCTION("read-failed"));
    });
    expect(selected()?.deduction).toEqual(UNKNOWN_DEDUCTION("read-failed"));
    expect(selected()?.builtFacts).toBeNull();
  });
});
