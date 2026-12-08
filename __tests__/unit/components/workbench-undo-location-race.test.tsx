/** @jest-environment jsdom */
//
// Undo fulfilment FR4-1 (UF-FD3-1 = UF-QA-1, Med; plan 2026-12-07-undo-fulfilment
// REV 1.4) — A LOCATION SWITCH DURING THE UNDO'S REBUILD.
//
// The page's `handleUndoFulfilmentDone` awaits the products read of the
// location it was called at (A), and the location can change while that read
// is out. Before FR4 the handler then WROTE the page-wide `stockForBuildRef`
// with A's rows. With B's rows already on screen the ref's sync effect never
// ran again, so every later build read {A's rows, A}, the order stayed pending
// a rebuild, and the location rebuild fired again and again (the Q/A measured
// 514+ order reads in one flush; with a 30/min bucket, a 429 and a cleared
// cart; and the ref stayed poisoned for later orders).
//
// FR4-1 pins:
//   - the Q/A's probe, ported with its expectation inverted: ONE location
//     rebuild, built at B; A's rows landing after B's read nothing more, and
//     no "rebuilt from the order" toast; a later open builds at B with ONE read;
//   - THE LOCATION STAND-DOWN: B's rows are not here yet, so the selection has
//     not moved when A's rows land. Nothing is built from them; B's rows
//     arriving rebuild ONCE, at B;
//   - THE SELECTION STAND-DOWN: the location is A again, but the selection
//     moved (the flip-back, or any new generation of the same order): nothing
//     is built, no toast;
//   - the coordinator's ruling on residual 1: a stand-down with the order
//     still selected and NO location rebuild pending for it (the flip-back)
//     re-checks the order's facts ONCE (the queue read), so the undo shows at
//     once (the changed-since-open refusal); one with a rebuild pending (the
//     location stand-down) does not, as that rebuild speaks;
//   - THE OVERRIDE: the undo's build uses the rows its read returned, even
//     while the ref holds the older rows on screen; and the handler never
//     writes the ref, so a later open builds from the rows on screen.
//
// The location context and the products hook are stubs over small external
// stores (`useSyncExternalStore`), so a switch and a landing re-render the page
// as the real ones do; the products stub's `refetch` is held until the test
// lands it. The undo's build reads the products read's rows from the page's
// QueryClient under the real hook's key (pinned against the real hook in
// `workbench-order-details-page.test.tsx`). The To pack list is stubbed and
// its props captured.

import * as React from "react";
import { act, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

jest.mock("next/navigation", () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }));
jest.mock("@/hooks/use-csrf", () => ({
  useCSRF: () => ({ token: "test-csrf", isLoading: false, error: null, refreshToken: jest.fn() }),
  withCSRFHeaders: (h: Record<string, string>) => ({ ...h, "x-csrf-token": "test-csrf" }),
}));
jest.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { isAdmin: false } } }) }));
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

/** The selected location, switched by the test as the location chip would. */
const mockLoc = { id: 1, listeners: new Set<() => void>() };
jest.mock("@/contexts/location-context", () => {
  const R = jest.requireActual("react") as typeof import("react");
  return {
    useLocation: () => {
      const id = R.useSyncExternalStore(
        (listener: () => void) => {
          mockLoc.listeners.add(listener);
          return () => {
            mockLoc.listeners.delete(listener);
          };
        },
        () => mockLoc.id
      );
      return {
        selectedLocationId: id,
        selectedLocation: { id, name: id === 1 ? "Main" : "Back room" },
        locations: [
          { id: 1, name: "Main" },
          { id: 2, name: "Back room" },
        ],
        isLoading: false,
        loadFailed: false,
      };
    },
  };
});

/** Each location's rows on screen (none: its read has not answered), and each `refetch` in flight. */
const mockStock = {
  byLoc: new Map<number, unknown[]>(),
  listeners: new Set<() => void>(),
  reads: [] as Array<{ loc: number | null; resolve: (fresh: boolean) => void }>,
};
jest.mock("@/hooks/use-inventory-products", () => {
  const R = jest.requireActual("react") as typeof import("react");
  return {
    useInventoryProducts: ({ locationId }: { locationId: number | null }) => {
      const data = R.useSyncExternalStore(
        (listener: () => void) => {
          mockStock.listeners.add(listener);
          return () => {
            mockStock.listeners.delete(listener);
          };
        },
        () => (locationId === null ? undefined : mockStock.byLoc.get(locationId))
      );
      return {
        data,
        isLoading: false,
        isPlaceholderData: false,
        isSuccess: data !== undefined,
        isFetching: false,
        isError: false,
        refetch: () => new Promise<boolean>((resolve) => mockStock.reads.push({ loc: locationId, resolve })),
      };
    },
  };
});

type ListProps = {
  onUndoFulfilmentDone?: (orderId: string) => Promise<void>;
  onOrderSelected?: (orderId: string, orderNumber: string) => Promise<void>;
};
let listRenders: ListProps[] = [];
jest.mock("@/components/workbench/to-pack-list", () => ({
  ToPackList: (props: ListProps) => {
    listRenders.push(props);
    return null;
  },
}));
jest.mock("@/components/workbench/complete-order-dialog", () => ({ CompleteOrderDialog: () => null }));
jest.mock("@/components/workbench/order-queue", () => ({ OrderQueue: () => null }));
jest.mock("@/components/workbench/mobile-cart-sheet", () => ({ MobileCartSheet: () => null }));

import WorkbenchPage from "@/app/(app)/workbench/page";
import { orderGates } from "@/components/workbench/order-list";
import { useWorkbench } from "@/hooks/use-workbench";
import type { OrderDeduction } from "@/lib/reconciliation/order-deduction-state";
import type { ExternalOrder } from "@/types/external-orders";
import type { ProductWithQuantity } from "@/types/product";
import { makeQueueDeduction, makeQueueOrderReply } from "../../fixtures/workbench-queue";

const LOC_A = 1;
const LOC_B = 2;
const REBUILT = "The cart was rebuilt from the order.";
const B_REBUILT = "Location changed to Back room — order 9001 was rebuilt with this location's stock.";
const ALREADY_DONE = "Done: everything for this order was taken out. View only.";
const CHANGED_SINCE_OPEN =
  "Stock for this order changed since you opened it. Clear it and open it again so the cart is current.";
/** The real products hook's key at a location, in the page's order. */
const productsKey = (loc: number) => ["inventory-products", loc, "baseNameNumeric", "asc"];

/** After the undo: the line not packed again. */
const ORDER_UNDONE = {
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
/** The order before the undo: its one line fully fulfilled. */
const ORDER_DONE = {
  ...ORDER_UNDONE,
  items: [{ ...(ORDER_UNDONE.items as unknown as Array<Record<string, unknown>>)[0], fulfilledQty: 2 }],
} as unknown as ExternalOrder;
/** What the open read: fully taken out. */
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

/** One product's rows, tagged with where they came from. */
const rowsAt = (quantity: number, tag: string) =>
  [{ id: 501, name: "Widget 10mg", currentQuantity: quantity, tag }] as unknown as ProductWithQuantity[];

const okResponse = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const flush = () => act(async () => {});
const settle = async (rounds = 10) => {
  for (let i = 0; i < rounds; i += 1) await flush();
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

// -- The network --
let fetchMock: jest.Mock;
/**
 * The order read's rate bucket (the route's 30 a minute), as the Q/A's probe
 * had it: before FR4 the loop ran into it, so a regression fails on the
 * assertions below instead of spinning.
 */
const bucket = { used: 0, limit: 30 };
/** While set, each order read waits until the test releases it. */
let holdOrderReads = false;
let heldOrderReads: Array<() => void> = [];
const orderReads = () => fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/api/orders/external/")).length;
/** The order's deduction reads (a build's, beside its order read; or a re-check's, alone), in order. */
const queueReads = () =>
  fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith("/api/workbench/queue"));

type Toasts = jest.Mock & Record<"error" | "success" | "info" | "warning" | "message", jest.Mock>;
const toastMock = () => (jest.requireMock("sonner") as { toast: Toasts }).toast;
const allToasts = () => {
  const t = toastMock();
  return [t, t.error, t.success, t.info, t.warning, t.message].flatMap((fn) => fn.mock.calls.map((call) => call[0]));
};

const selected = () => useWorkbench.getState().selectedExternalOrder;
const refusalNow = () => orderGates(selected()).refusal;
/** Where the cart's one line's product row came from. */
const cartTag = () => (useWorkbench.getState().orderItems[0]?.product as unknown as { tag?: string } | undefined)?.tag;

let client: QueryClient;
function renderPage() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <WorkbenchPage />
    </QueryClientProvider>
  );
}
const latestProps = () => {
  const latest = listRenders[listRenders.length - 1];
  if (!latest) throw new Error("the list never rendered");
  return latest;
};
/** The page's undo handler, as the list was last handed it (the panel's dialog reports a done undo). */
const undoDone = () => {
  const handler = latestProps().onUndoFulfilmentDone;
  if (!handler) throw new Error("the list was not handed onUndoFulfilmentDone");
  return handler;
};
/** The page's open, as the list was last handed it (a tap on the order's row). */
const openOrder = async () => {
  const open = latestProps().onOrderSelected;
  if (!open) throw new Error("the list was not handed onOrderSelected");
  await act(async () => {
    await open("ord-1", "9001");
  });
};

/** The location chip: a new location, and every subscriber told. */
async function switchTo(loc: number) {
  await act(async () => {
    mockLoc.id = loc;
    mockLoc.listeners.forEach((listener) => listener());
  });
}
/** A location's own read answers: its rows on screen. */
async function showRows(loc: number, rows: ProductWithQuantity[]) {
  await act(async () => {
    mockStock.byLoc.set(loc, rows);
    mockStock.listeners.forEach((listener) => listener());
  });
}
/**
 * The undo's products read lands: its rows in its own key and the read
 * resolved fresh. `onScreen: false` leaves the hook's rows on screen as they
 * were (the page has not rendered the new ones yet).
 */
async function landUndoRead(rows: ProductWithQuantity[], { onScreen = true }: { onScreen?: boolean } = {}) {
  const read = mockStock.reads.find((r) => r.loc === LOC_A);
  if (!read) throw new Error("the undo's products read for A never went out");
  await act(async () => {
    client.setQueryData(productsKey(LOC_A), rows);
    if (onScreen) mockStock.byLoc.set(LOC_A, rows);
    read.resolve(true);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  listRenders = [];
  mockLoc.id = LOC_A;
  mockLoc.listeners.clear();
  mockStock.byLoc.clear();
  mockStock.listeners.clear();
  mockStock.reads = [];
  // A's rows before the undo (the fulfilment emptied the product here); B's here already.
  mockStock.byLoc.set(LOC_A, rowsAt(0, "A-before"));
  mockStock.byLoc.set(LOC_B, rowsAt(7, "B"));
  bucket.used = 0;
  holdOrderReads = false;
  heldOrderReads = [];
  fetchMock = jest.fn(async (input: unknown) => {
    const url = String(input);
    if (url.startsWith("/api/workbench/queue")) {
      return okResponse(
        makeQueueOrderReply({
          id: "ord-1",
          orderNumber: "9001",
          internalStatus: "processing",
          nativeStatus: "processing",
          deduction: makeQueueDeduction({ state: "none", orderedUnits: 2, takenUnits: 0, elsewhereUnits: 0 }),
          elsewhereByProduct: {},
        })
      );
    }
    if (url.startsWith("/api/orders/external/")) {
      bucket.used += 1;
      if (bucket.used > bucket.limit) {
        return { ok: false, status: 429, json: async () => ({ error: "Too many requests" }) } as unknown as Response;
      }
      if (holdOrderReads) {
        return new Promise<Response>((resolve) => heldOrderReads.push(() => resolve(okResponse(ORDER_UNDONE))));
      }
      return okResponse(ORDER_UNDONE);
    }
    return okResponse({});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  // The order as it stood when the undo was done, built at A.
  act(() => {
    useWorkbench.getState().clearOrder();
    useWorkbench.getState().clearQueue();
    useWorkbench.getState().selectExternalOrder(ORDER_DONE, rowsAt(0, "A-before"), LOC_A, FULL_OPENED);
  });
});

afterEach(async () => {
  // Nothing left waiting on a held read.
  await act(async () => {
    heldOrderReads.forEach((release) => release());
    mockStock.reads.forEach((read) => read.resolve(false));
  });
  client?.clear();
});

describe("[FR4-1] a location switch while the undo's stock read is out", () => {
  it("[the Q/A's probe, inverted] B's rows already here, A's rows land after them: ONE location rebuild, at B; then no order read, no 'rebuilt from the order' toast; a later open builds at B with ONE read", async () => {
    renderPage();
    await flush();
    expect(selected()?.builtAtLocationId).toBe(LOC_A);

    let state!: { settled: boolean; rejected: boolean };
    act(() => {
      state = track(undoDone()("ord-1"));
    });
    expect(mockStock.reads.map((r) => r.loc)).toEqual([LOC_A]);

    // The operator switches to B, whose rows are already here: the location rebuild, once.
    await switchTo(LOC_B);
    await settle(6);
    expect(orderReads()).toBe(1);
    expect(selected()?.builtAtLocationId).toBe(LOC_B);
    expect(cartTag()).toBe("B");
    expect(toastMock().info).toHaveBeenCalledWith(B_REBUILT);

    // Now A's read lands, fresh: the undo stands down.
    const queueBefore = queueReads().length;
    await landUndoRead(rowsAt(2, "A-after"));
    await settle();
    expect(state).toEqual({ settled: true, rejected: false });
    expect(orderReads()).toBe(1);
    // B's rebuild already built (nothing pending): the ruling's re-check, ONCE, a queue read only.
    expect(queueReads().slice(queueBefore)).toEqual(["/api/workbench/queue?orderId=ord-1"]);
    expect(selected()?.builtAtLocationId).toBe(LOC_B);
    expect(cartTag()).toBe("B");
    expect(allToasts()).toEqual([B_REBUILT]);
    expect(allToasts()).not.toContain(REBUILT);

    // The ref is not poisoned: opening the order again reads it ONCE and builds at B from B's rows.
    await openOrder();
    await settle();
    expect(orderReads()).toBe(2);
    expect(selected()?.id).toBe("ord-1");
    expect(selected()?.builtAtLocationId).toBe(LOC_B);
    expect(cartTag()).toBe("B");
    expect(toastMock().error).not.toHaveBeenCalled();
  });

  it("[the location stand-down] B's rows not here yet, so the selection has not moved when A's rows land: nothing is built from them, no toast; B's rows arriving rebuild ONCE, at B", async () => {
    mockStock.byLoc.delete(LOC_B);
    renderPage();
    await flush();
    const seq = useWorkbench.getState().selectionSeq;

    let state!: { settled: boolean; rejected: boolean };
    act(() => {
      state = track(undoDone()("ord-1"));
    });
    await switchTo(LOC_B);
    await settle(6);
    // B's stock has not arrived: no rebuild yet, the same selection.
    expect(orderReads()).toBe(0);
    expect(useWorkbench.getState().selectionSeq).toBe(seq);

    await landUndoRead(rowsAt(2, "A-after"));
    await settle();
    expect(state).toEqual({ settled: true, rejected: false });
    // Stood down: no order read, no build at A, no toast.
    expect(orderReads()).toBe(0);
    expect(useWorkbench.getState().selectionSeq).toBe(seq);
    expect(selected()?.builtAtLocationId).toBe(LOC_A);
    expect(allToasts()).toEqual([]);
    // B's rebuild is pending and will speak: NOT re-checked (no queue read at all yet).
    expect(queueReads()).toEqual([]);
    expect(refusalNow()).toBe(ALREADY_DONE);

    // B's rows arrive: the pending location rebuild builds, once, at B, from them.
    await showRows(LOC_B, rowsAt(7, "B"));
    await settle();
    expect(orderReads()).toBe(1);
    expect(selected()?.builtAtLocationId).toBe(LOC_B);
    expect(cartTag()).toBe("B");
    expect(allToasts()).toEqual([B_REBUILT]);
  });

  it.each<[string, () => Promise<void>]>([
    [
      "the flip-back (to B, whose rebuild goes out, and back to A before it answers)",
      async () => {
        holdOrderReads = true;
        await switchTo(LOC_B);
        await settle(6);
        expect(orderReads()).toBe(1);
        await switchTo(LOC_A);
        await settle(6);
      },
    ],
    [
      "a new generation of the same order at A",
      async () => {
        act(() => {
          useWorkbench.getState().invalidateInFlightReads();
        });
        await settle(2);
      },
    ],
  ])("[the selection stand-down] %s while the undo's stock read is out: the location is A again, nothing is built and nothing is said; with no location rebuild pending, the order's facts are re-checked ONCE", async (_label, moveSelection) => {
    renderPage();
    await flush();
    const heldAt = useWorkbench.getState().selectionSeq;

    let state!: { settled: boolean; rejected: boolean };
    act(() => {
      state = track(undoDone()("ord-1"));
    });
    await moveSelection();
    expect(mockLoc.id).toBe(LOC_A);
    expect(useWorkbench.getState().selectionSeq).not.toBe(heldAt);
    const readsBefore = orderReads();
    const queueBefore = queueReads().length;
    const before = useWorkbench.getState();
    expect(refusalNow()).toBe(ALREADY_DONE);

    await landUndoRead(rowsAt(2, "A-after"));
    await settle();
    expect(state).toEqual({ settled: true, rejected: false });
    // No order read from the undo, and nothing built.
    expect(orderReads()).toBe(readsBefore);
    // The ruling: the order's facts re-checked ONCE (the queue read alone) ...
    expect(queueReads().slice(queueBefore)).toEqual(["/api/workbench/queue?orderId=ord-1"]);
    // Whatever the flip-back left in flight answers stale.
    await act(async () => {
      heldOrderReads.forEach((release) => release());
      heldOrderReads = [];
    });
    await settle();
    // ... re-stamped onto the same selection, the cart untouched: the undo shows at once.
    expect(useWorkbench.getState().selectionSeq).toBe(before.selectionSeq);
    expect(useWorkbench.getState().orderItems).toBe(before.orderItems);
    expect(selected()?.id).toBe("ord-1");
    expect(selected()?.builtAtLocationId).toBe(LOC_A);
    expect(selected()?.deduction?.state).toBe("none");
    expect(refusalNow()).toBe(CHANGED_SINCE_OPEN);
    expect(queueReads().length).toBe(queueBefore + 1);
    expect(allToasts()).toEqual([]);
  });
});

describe("[FR4-1] the undo's build takes its rows as an override; the shared ref is never written by it", () => {
  it("the build uses the rows the read RETURNED while the ref still holds the older rows on screen; a later open builds from the rows on screen (the handler did not write the ref)", async () => {
    mockStock.byLoc.set(LOC_A, rowsAt(5, "A-on-screen"));
    renderPage();
    await flush();

    let state!: { settled: boolean; rejected: boolean };
    act(() => {
      state = track(undoDone()("ord-1"));
    });
    // A's read lands in its key; the rows on screen (and so the ref) lag behind.
    await landUndoRead(rowsAt(7, "A-returned"), { onScreen: false });
    await settle();
    expect(state).toEqual({ settled: true, rejected: false });
    expect(orderReads()).toBe(1);
    expect(useWorkbench.getState().orderItems[0]?.product).toMatchObject({ id: 501, currentQuantity: 7 });
    expect(cartTag()).toBe("A-returned");
    expect(selected()?.builtAtLocationId).toBe(LOC_A);
    expect(allToasts()).toEqual([REBUILT]);

    // The next build that reads the ref (an open) reads the rows on screen, not the undo's.
    await openOrder();
    await settle();
    expect(orderReads()).toBe(2);
    expect(useWorkbench.getState().orderItems[0]?.product).toMatchObject({ id: 501, currentQuantity: 5 });
    expect(cartTag()).toBe("A-on-screen");
  });
});
