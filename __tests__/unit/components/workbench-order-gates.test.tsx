/** @jest-environment jsdom */
//
// Facelift F3 S1, plan REV 4 M3-4 (G1-8, G2s-7, G2s-13, OC-6; Kris round 3) —
// THE STORE ORDER'S GATES. CRITICAL: the completion dialog posts the fulfil and
// deduct requests, and these gates decide whether it may.
//
// From what the build stamped on the selected order (its statuses and the
// queue's deduction):
//
//   | condition               | page                              | dialog                                 |
//   |-------------------------|-----------------------------------|----------------------------------------|
//   | cancelled (refunded,    | Complete disabled, the notice     | refuses: the sentence as an alert,     |
//   |   failed, ...)          |   says CANCELLED_SENTENCE         |   Complete disabled                    |
//   | fully deducted          | Complete disabled, "Done:         | refuses, the same way                  |
//   |                         |   everything ... View only."      |                                        |
//   | stock facts changed     | Complete disabled, the notice     | refuses, the same way (S1R-a FR2,      |
//   |   since the build       |   says CHANGED_SINCE_OPEN         |   QA-2)                                |
//   | unpaid                  | unchanged                         | acknowledgement UNPAID_ACK             |
//   | a native status with no | unchanged                         | acknowledgement naming the status      |
//   |   rule (FR4, QA-3)      |                                   |   (never UNPAID_ACK)                   |
//   | units deducted          | the cart's band, and a note on    | acknowledgement                        |
//   |   elsewhere             |   the product's store-order row   |                                        |
//   | deduction unknown       | the cart's band                   | acknowledgement                        |
//
// A refused order (cancelled, fully deducted, or changed since the build)
// shows no band and no row notes either (FR4, QA-4): it is view-only, and its
// notice says why.
//
// F3 S1R-a FR2 (QA-2): the build stamps its deduction's taken, elsewhere and
// owed units (`builtFacts`, null when unknown). A re-stamp whose known facts
// differ (another operator's fulfil, an Adjust) refuses the order: the cart
// and its row-note instructions describe the order as it was, and the fulfil
// clamp and the units-short gate never see ledger-only units (CR-4's
// "stock-safe" premise was false). The dialog's Complete and its handler read
// any refusal (`gates.refusal`).
//
// The order's acknowledgements are their own block, with their own counter and
// their own gate on Complete, rendered even with zero skipped lines; they reset
// on open; and `handleComplete` refuses past the disabled action. An older
// selection with none of the fields changes nothing. The request bodies do not
// change (I1): an acknowledged order posts exactly what a clean one posts.
//
// F3 S1 FR1 (B1; SEC-2 = OC-4): the gates no longer read only the snapshot the
// build stamped. Opening the dialog from the page re-reads the order's facts
// (the queue's order mode) and re-stamps them; until then the dialog says
// "Checking #N…" and Complete waits. A deduction or a cancellation that
// appeared since the open gates the completion; a stale answer does nothing; a
// failed read asks for the "couldn't check" acknowledgement; taps given under
// facts that then changed are void; a stopped order stays stopped across it.
//
// F3 S1R-a (spec §15.2, plan A5): the sentences take their plain words; the
// conditions that show them are unchanged. The row note says what is already
// covered, on the product's first store-order row, with "· lower this to M" or
// "· remove it from this cart" where the line's target M is defined and the
// cart holds more (the rule's own suite: workbench-row-notes.test.tsx).

import * as React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

// The page's stock, arrived and current: nothing is rebuilding.
const ROWS = [
  { id: 501, name: "Widget 10mg", currentQuantity: 10 },
  { id: 502, name: "Gadget 5mg", currentQuantity: 4 },
];
jest.mock("@/hooks/use-inventory-products", () => ({
  useInventoryProducts: () => ({
    data: ROWS,
    isLoading: false,
    isPlaceholderData: false,
    isSuccess: true,
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  }),
}));
jest.mock("@/components/workbench/to-pack-list", () => ({ ToPackList: () => null }));
jest.mock("@/components/workbench/order-queue", () => ({ OrderQueue: () => null }));
jest.mock("@/components/products/product-map-dialog", () => ({ ProductMapDialog: () => null }));

type SheetProps = { canComplete: boolean; updatingNotice?: string | null; onCompleteOrder: () => void };
let sheetProps: SheetProps | null;
jest.mock("@/components/workbench/mobile-cart-sheet", () => ({
  MobileCartSheet: (props: SheetProps) => {
    sheetProps = props;
    return null;
  },
}));

// The page suites render the page with the dialog stubbed; the dialog cases
// below render the REAL one on its own (`jest.requireActual`).
let dialogStub = true;
/** Whether the page last asked its (stubbed) dialog to be open. */
let pageDialogOpen: boolean | undefined;
/**
 * F3 S1 FR3 (FD2-3): called at every commit of the page's dialog, from a
 * layout effect: after the DOM is written, BEFORE the page's passive effects
 * (the re-check is issued from one) run.
 */
let onDialogCommit: ((props: Record<string, unknown>) => void) | null = null;
jest.mock("@/components/workbench/complete-order-dialog", () => {
  const actual = jest.requireActual("@/components/workbench/complete-order-dialog");
  return {
    ...actual,
    CompleteOrderDialog: (props: Record<string, unknown>) => {
      React.useLayoutEffect(() => {
        onDialogCommit?.(props);
      });
      if (dialogStub) {
        pageDialogOpen = props.open as boolean;
        return null;
      }
      return React.createElement(actual.CompleteOrderDialog, props);
    },
  };
});

import WorkbenchPage from "@/app/(app)/workbench/page";
import { CompleteOrderDialog } from "@/components/workbench/complete-order-dialog";
import { useWorkbench } from "@/hooks/use-workbench";
import { CANCELLED_SENTENCE, UNPAID_ACK } from "@/lib/workbench/order-status";
import type { OrderDeduction } from "@/lib/reconciliation/order-deduction-state";
import { UNKNOWN_DEDUCTION } from "@/lib/reconciliation/order-deduction-state";
import type { ExternalOrder } from "@/types/external-orders";
import type { ProductWithQuantity } from "@/types/product";
import { makeQueueDeduction, makeQueueOrderReply } from "../../fixtures/workbench-queue";
import { matchOrder, type DeductedProduct, type OrderItems, type ProductFacts } from "@/lib/reconciliation/match";
import { orderDeductionState } from "@/lib/reconciliation/order-deduction-state";

// ---------------------------------------------------------------------------
// Copy (plan M3-4, verbatim)
// ---------------------------------------------------------------------------

// F3 S1R-a: spec §15.2, verbatim ("Full refusal", "Elsewhere acknowledgement",
// "Band", "Unknown acknowledgement", "Unknown status acknowledgement").
const ALREADY_DEDUCTED = "Done: everything for this order was taken out. View only.";
const ELSEWHERE_ACK = "I checked the cart: it only holds what still needs to come out.";
const ELSEWHERE_BAND =
  "Some stock was already taken out for this order. The cart may still list it. Check each item before packing.";
const UNKNOWN_ACK = "Couldn't check what was already taken out for this order.";
// F3 S1R-a FR2 (QA-2), verbatim.
const CHANGED_SINCE_OPEN =
  "Stock for this order changed since you opened it. Clear it and open it again so the cart is current.";
// F3 S1 FR4 (QA-3), verbatim: a native status with no rule, by its word.
const UNKNOWN_STATUS_ACK = (word: string) => `Woo shows this order as "${word}". Check it in Woo before packing.`;
/** F3 S1R-a: every row note starts so (spec §15.2 "Cart row note"). */
const ANY_ROW_NOTE = /already covered for this order/;
const COUNTER = (x: number, n: number) => `Confirm each before completing (${x} of ${n})`;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

type ExternalItem = NonNullable<ExternalOrder["items"]>[number];

const line = (id: string, productId: number, quantity: number, name: string) =>
  ({
    id,
    orderId: "ord-1",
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

/** Two clean lines, both deductible here: zero skipped lines. */
const orderWith = (internalStatus: string, nativeStatus: string | undefined): ExternalOrder =>
  ({
    id: "ord-1",
    companyId: "co-1",
    integrationId: "int-1",
    integration: { id: "int-1", platform: "WOOCOMMERCE", name: "Advanced Research Pep", storeUrl: "https://x.test" },
    externalId: "9001",
    orderNumber: "9001",
    total: 12,
    customerName: "Ada L",
    internalStatus,
    nativeStatus,
    items: [line("l-1", 501, 2, "Widget 10mg"), line("l-2", 502, 1, "Gadget 5mg")],
  }) as unknown as ExternalOrder;

const deduction = (over: Partial<OrderDeduction> = {}): OrderDeduction => ({
  state: "none",
  reasons: [],
  orderedUnits: 3,
  takenUnits: 0,
  owedUnits: 3,
  elsewhereUnits: 0,
  elsewhereByProduct: {},
  untrackedLines: 0,
  ...over,
});
const ELSEWHERE = deduction({ state: "partly", reasons: ["owed"], takenUnits: 1, owedUnits: 2, elsewhereUnits: 1, elsewhereByProduct: { 501: 1 } });
const FULL = deduction({ state: "full", takenUnits: 3, owedUnits: 0 });

function seed(internalStatus: string, nativeStatus: string | undefined, d?: OrderDeduction) {
  act(() => {
    useWorkbench
      .getState()
      .selectExternalOrder(orderWith(internalStatus, nativeStatus), ROWS as unknown as ProductWithQuantity[], 1, d);
  });
}

let fetchMock: jest.Mock;
const fulfilCalls = () => fetchMock.mock.calls.filter(([u]) => String(u) === "/api/orders/ord-1/fulfill");

beforeEach(() => {
  jest.clearAllMocks();
  dialogStub = true;
  pageDialogOpen = undefined;
  onDialogCommit = null;
  sheetProps = null;
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1024 });
  fetchMock = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true }) }) as unknown as Response);
  global.fetch = fetchMock as unknown as typeof fetch;
  act(() => {
    useWorkbench.getState().clearOrder();
    useWorkbench.setState({ orderSource: "manual" });
  });
  localStorage.clear();
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

function renderPage() {
  return render(
    <QueryClientProvider client={client()}>
      <WorkbenchPage />
    </QueryClientProvider>
  );
}

function renderDialog() {
  dialogStub = false;
  const qc = client();
  const ui = (open: boolean) => (
    <QueryClientProvider client={qc}>
      <CompleteOrderDialog open={open} onOpenChange={jest.fn()} onSuccess={jest.fn()} />
    </QueryClientProvider>
  );
  const view = render(ui(true));
  return { setOpen: (open: boolean) => view.rerender(ui(open)), unmount: () => view.unmount() };
}

const pageComplete = () => screen.getByRole("button", { name: "Complete & Fulfill" });
const dialogComplete = () => screen.getByRole("button", { name: "Complete & Fulfill" });

/** The belt: the action's own click handler, past its `disabled` attribute. */
async function clickPastDisabled(button: HTMLElement) {
  const node = button as unknown as Record<string, unknown>;
  const propsKey = Object.keys(node).find((key) => key.startsWith("__reactProps$"));
  expect(propsKey).toBeDefined();
  const props = node[propsKey!] as { onClick: (e: { preventDefault: () => void }) => void };
  await act(async () => {
    props.onClick({ preventDefault: () => {} });
  });
  await act(async () => {});
}

// ===========================================================================
// The refusals: cancelled (refunded, failed) and fully deducted
// ===========================================================================

describe("M3-4 — a cancelled order is view-only (refunded and failed are cancelled, OC-12)", () => {
  it.each<[string, string, string]>([
    ["native cancelled", "processing", "cancelled"],
    ["native refunded", "processing", "refunded"],
    ["native failed", "processing", "failed"],
    // FR1 (CR1-3): the internal status decides only under a native status with no rule.
    ["internal cancelled", "cancelled", "some-gateway-state"],
  ])("%s — the page: Complete disabled, the notice says why", (_label, internal, native) => {
    seed(internal, native, deduction());
    renderPage();
    expect(pageComplete()).toBeDisabled();
    expect(screen.getByText(CANCELLED_SENTENCE)).toBeInTheDocument();
    // No band and no acknowledgement: there is nothing to pack.
    expect(screen.queryByTestId("order-deduction-band")).toBeNull();
  });

  it.each<[string, string]>([
    ["cancelled", "cancelled"],
    ["refunded", "refunded"],
    ["failed", "failed"],
  ])("%s — the dialog refuses: the sentence as an alert, Complete disabled, nothing sent past it", async (_label, native) => {
    seed("processing", native, deduction());
    renderDialog();
    expect(screen.getByRole("alert")).toHaveTextContent(CANCELLED_SENTENCE);
    expect(dialogComplete()).toBeDisabled();
    expect(screen.queryByText(/Confirm each before completing/)).toBeNull();
    await clickPastDisabled(dialogComplete());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the phone's sheet is told the same: no Complete, the sentence as its notice", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 375 });
    seed("processing", "refunded", deduction());
    renderPage();
    expect(sheetProps!.canComplete).toBe(false);
    expect(sheetProps!.updatingNotice).toBe(CANCELLED_SENTENCE);
    // The page's belt under the sheet's disabled Complete: the dialog never opens.
    act(() => {
      sheetProps!.onCompleteOrder();
    });
    expect(pageDialogOpen).toBe(false);
  });
});

describe("M3-4 (Kris round 3) — a fully deducted order is view-only", () => {
  it("the page: Complete disabled, 'Done: everything for this order was taken out. View only.'", () => {
    seed("processing", "processing", FULL);
    renderPage();
    expect(pageComplete()).toBeDisabled();
    expect(screen.getByText(ALREADY_DEDUCTED)).toBeInTheDocument();
  });

  it("the dialog refuses with the same sentence; nothing is sent past the disabled action", async () => {
    seed("processing", "processing", FULL);
    renderDialog();
    expect(screen.getByRole("alert")).toHaveTextContent(ALREADY_DEDUCTED);
    expect(dialogComplete()).toBeDisabled();
    await clickPastDisabled(dialogComplete());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the phone's sheet: no Complete, the sentence as its notice", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 375 });
    seed("processing", "processing", FULL);
    renderPage();
    expect(sheetProps!.canComplete).toBe(false);
    expect(sheetProps!.updatingNotice).toBe(ALREADY_DEDUCTED);
    act(() => {
      sheetProps!.onCompleteOrder();
    });
    expect(pageDialogOpen).toBe(false);
  });

  it("control: a clean order's Complete does open the dialog (the belt case is not vacuous)", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 375 });
    seed("processing", "processing", deduction());
    renderPage();
    expect(sheetProps!.canComplete).toBe(true);
    act(() => {
      sheetProps!.onCompleteOrder();
    });
    expect(pageDialogOpen).toBe(true);
  });
});

// ===========================================================================
// The acknowledgements
// ===========================================================================

describe("M3-4 — an unpaid order asks to be acknowledged; out-delivery is paid", () => {
  it.each<[string, string]>([
    ["pending", "pending"],
    ["on-hold", "on-hold"],
    ["ldsp-queued", "ldsp-queued"],
  ])("%s: the page is unchanged; the dialog asks, and Complete waits for the tap", async (_label, native) => {
    const user = userEvent.setup();
    seed("pending", native, deduction());
    const page = renderPage();
    expect(pageComplete()).toBeEnabled();
    expect(screen.queryByText(UNPAID_ACK)).toBeNull();
    page.unmount();

    renderDialog();
    expect(screen.getByText(COUNTER(0, 1))).toBeInTheDocument();
    const ack = screen.getByRole("checkbox", { name: UNPAID_ACK });
    expect(ack).toHaveAttribute("aria-checked", "false");
    expect(dialogComplete()).toBeDisabled();

    await user.click(ack);
    expect(ack).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(COUNTER(1, 1))).toBeInTheDocument();
    expect(dialogComplete()).toBeEnabled();
  });

  it("out-delivery (Kris round 3: paid): no acknowledgement, Complete live", () => {
    seed("pending", "out-delivery", deduction());
    renderDialog();
    expect(screen.queryByText(/Confirm each before completing/)).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(dialogComplete()).toBeEnabled();
  });

  it("ready-pickup: paid as well", () => {
    seed("processing", "ready-pickup", deduction());
    renderDialog();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(dialogComplete()).toBeEnabled();
  });
});

describe("FR4 (QA-3) — a native status with no rule asks for a check in Woo, never 'isn't paid yet'", () => {
  it.each<[string, string]>([
    ["shipped", "Shipped"],
    ["draft", "Draft"],
    ["partially-refunded", "Partially refunded"],
  ])("native %s over internal pending: the page is unchanged; the dialog names %s, and Complete waits for the tap", async (native, word) => {
    const user = userEvent.setup();
    seed("pending", native, deduction());
    const page = renderPage();
    expect(pageComplete()).toBeEnabled();
    expect(screen.queryByText(UNKNOWN_STATUS_ACK(word))).toBeNull();
    page.unmount();

    renderDialog();
    expect(screen.queryByRole("checkbox", { name: UNPAID_ACK })).toBeNull();
    expect(screen.queryByText(UNPAID_ACK)).toBeNull();
    expect(screen.getByText(COUNTER(0, 1))).toBeInTheDocument();
    const ack = screen.getByRole("checkbox", { name: UNKNOWN_STATUS_ACK(word) });
    expect(ack).toHaveAttribute("aria-checked", "false");
    expect(dialogComplete()).toBeDisabled();

    await user.click(ack);
    expect(ack).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(COUNTER(1, 1))).toBeInTheDocument();
    expect(dialogComplete()).toBeEnabled();
  });

  it("native on-hold over internal pending is still the unpaid acknowledgement", () => {
    seed("pending", "on-hold", deduction());
    renderDialog();
    expect(screen.getByRole("checkbox", { name: UNPAID_ACK })).toBeInTheDocument();
    expect(screen.queryByText(/Check it in Woo before packing/)).toBeNull();
  });

  it("with units deducted elsewhere too: its own tap beside the elsewhere one ('0 of 2')", async () => {
    const user = userEvent.setup();
    seed("pending", "shipped", ELSEWHERE);
    renderDialog();
    expect(screen.getByText(COUNTER(0, 2))).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: UNKNOWN_STATUS_ACK("Shipped") }));
    expect(dialogComplete()).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: ELSEWHERE_ACK }));
    expect(dialogComplete()).toBeEnabled();
  });
});

describe("FR4 (QA-4) — a refused order shows no row notes: it is view-only, and its notice says why", () => {
  // Two units of product 501 (Widget 10mg) noted as deducted elsewhere.
  const NOTED = { elsewhereUnits: 2, elsewhereByProduct: { 501: 2 } };

  it("a fully deducted order with an elsewhere note: the refusal, and no row note", () => {
    seed("processing", "processing", deduction({ state: "full", takenUnits: 1, ...NOTED }));
    renderPage();
    expect(screen.getByText(ALREADY_DEDUCTED)).toBeInTheDocument();
    expect(pageComplete()).toBeDisabled();
    // The store-order rows are still there to view...
    expect(useWorkbench.getState().orderItems.map((item) => item.product.id)).toEqual([501, 502]);
    // ...with no note and no band.
    expect(screen.queryByText(ANY_ROW_NOTE)).toBeNull();
    expect(screen.queryByTestId("order-deduction-band")).toBeNull();
  });

  it("a cancelled order with an elsewhere note: the cancelled notice, and no row note", () => {
    seed("processing", "cancelled", deduction({ state: "partly", reasons: ["owed"], takenUnits: 2, ...NOTED }));
    renderPage();
    expect(screen.getByText(CANCELLED_SENTENCE)).toBeInTheDocument();
    expect(screen.queryByText(ANY_ROW_NOTE)).toBeNull();
  });

  it("control: the same note on a partly order still shows, on its row", () => {
    seed("processing", "processing", deduction({ state: "partly", reasons: ["owed"], takenUnits: 2, ...NOTED }));
    renderPage();
    // Two of the line's two units covered: M = 0, and the cart still holds 2.
    const note = screen.getByText("2 already covered for this order · remove it from this cart");
    const row = note.closest("div.rounded-xl") as HTMLElement;
    expect(within(row).getByRole("heading", { name: "Widget 10mg" })).toBeInTheDocument();
    expect(screen.getByTestId("order-deduction-band")).toHaveTextContent(ELSEWHERE_BAND);
  });
});

describe("M3-4 (G1-8) — units deducted elsewhere: the band, the row note and the acknowledgement", () => {
  it("the page: the band in the cart and the note on the product's store-order row only", () => {
    seed("processing", "processing", ELSEWHERE);
    renderPage();
    expect(screen.getByTestId("order-deduction-band")).toHaveTextContent(ELSEWHERE_BAND);
    // One of the line's two units covered: M = 1, and the cart holds 2.
    expect(screen.getAllByText("1 already covered for this order · lower this to 1")).toHaveLength(1);
    // The note sits on product 501's row (Widget 10mg), and only there.
    const row = screen.getByText("1 already covered for this order · lower this to 1").closest("div.rounded-xl") as HTMLElement;
    expect(within(row).getByRole("heading", { name: "Widget 10mg" })).toBeInTheDocument();
    // An acknowledgement is not a refusal: the page lets the dialog open.
    expect(pageComplete()).toBeEnabled();
  });

  it("a hand-added line of the same product carries no note (store-order rows only)", () => {
    seed("processing", "processing", ELSEWHERE);
    act(() => {
      useWorkbench.getState().addItem(ROWS[0] as unknown as ProductWithQuantity, 1, "manual");
    });
    renderPage();
    // The hand-added line is not a store-order line: still ONE note.
    // [F3 S1R-a FR1 CR-2, REVERSED] the product's store-order line no longer
    // keeps its target (it read "lower this to 1" before FR1): following the
    // instruction beside a hand-added line of the product could over-deduct,
    // so the note is the plain one.
    expect(screen.getAllByText(ANY_ROW_NOTE)).toHaveLength(1);
    expect(screen.getByText("1 already covered for this order")).toBeInTheDocument();
    expect(screen.queryByText(/lower this|remove it/)).toBeNull();
  });

  it("the dialog, with ZERO skipped lines: the block renders, and Complete enables after the tap", async () => {
    const user = userEvent.setup();
    seed("processing", "processing", ELSEWHERE);
    expect(useWorkbench.getState().unmappedExternalItems).toHaveLength(0);
    renderDialog();
    expect(screen.getByText(COUNTER(0, 1))).toBeInTheDocument();
    // The skipped-lines block is not there; the order's block is.
    expect(screen.queryByText(/will not be deducted/)).toBeNull();
    expect(dialogComplete()).toBeDisabled();

    await user.click(screen.getByRole("checkbox", { name: ELSEWHERE_ACK }));
    expect(dialogComplete()).toBeEnabled();
  });
});

describe("FR1 (A3, CR1-1 + SEC-1) — substitutes and extras raise the elsewhere signal (from the REAL classifier)", () => {
  // The order of `orderWith`: 2 x Widget 10mg (501) and 1 x Gadget 5mg (502).
  const ITEMS: OrderItems = {
    lines: [
      { productId: 501, quantity: 2, fulfilledQty: 0, fromBundle: false, itemId: "l-1" },
      { productId: 502, quantity: 1, fulfilledQty: 0, fromBundle: false, itemId: "l-2" },
    ],
    unmappedLines: 0,
    unmappedUnits: 0,
    bundleLines: 0,
    unresolvableBundleLines: 0,
  };
  const plain = (productId: number): ProductFacts => ({
    productId,
    productName: `Product ${productId}`,
    baseName: null,
    unit: null,
    hundredths: null,
  });
  // 599 is another 5 mg of the Gadget family: a substitute the tolerance balances.
  const FACTS: ProductFacts[] = [
    plain(501),
    { productId: 502, productName: "Gadget 5mg", baseName: "Gadget", unit: "mg", hundredths: 500 },
    { productId: 599, productName: "Gadget 5mg (other)", baseName: "Gadget", unit: "mg", hundredths: 500 },
    plain(777),
  ];
  const classify = (items: OrderItems, deducted: DeductedProduct[], raw: number) =>
    orderDeductionState(matchOrder({ items, deducted, products: FACTS }), items, { rawFulfilledUnits: raw });

  it("partly with a tolerance substitute: the band, the acknowledgement, and the note on the ORDERED product's row", async () => {
    const d = classify(ITEMS, [{ productId: 599, out: 1, corrected: 0 }], 0);
    expect(d).toMatchObject({ state: "partly", elsewhereUnits: 1, elsewhereByProduct: { 502: 1 } });
    seed("processing", "processing", d);
    const page = renderPage();
    expect(screen.getByTestId("order-deduction-band")).toHaveTextContent(ELSEWHERE_BAND);
    // The Gadget line's one unit is covered by the substitute: M = 0.
    const note = screen.getByText("1 already covered for this order · remove it from this cart");
    const row = note.closest("div.rounded-xl") as HTMLElement;
    expect(within(row).getByRole("heading", { name: "Gadget 5mg" })).toBeInTheDocument();
    page.unmount();

    renderDialog();
    expect(screen.getByRole("checkbox", { name: ELSEWHERE_ACK })).toBeInTheDocument();
    expect(dialogComplete()).toBeDisabled();
  });

  it("partly with an unrelated extra: the band and the acknowledgement, and NO row note (it has no row)", async () => {
    const d = classify(ITEMS, [{ productId: 777, out: 1, corrected: 0 }], 0);
    expect(d).toMatchObject({ state: "partly", elsewhereUnits: 1, elsewhereByProduct: {} });
    seed("processing", "processing", d);
    const page = renderPage();
    expect(screen.getByTestId("order-deduction-band")).toHaveTextContent(ELSEWHERE_BAND);
    expect(screen.queryByText(ANY_ROW_NOTE)).toBeNull();
    page.unmount();

    renderDialog();
    expect(screen.getByRole("checkbox", { name: ELSEWHERE_ACK })).toBeInTheDocument();
  });

  it("full with an extra: no band (full is view-only), the refusal instead", () => {
    const done: OrderItems = {
      ...ITEMS,
      lines: ITEMS.lines.map((l) => ({ ...l, fulfilledQty: l.quantity })),
    };
    const d = classify(
      done,
      [
        { productId: 501, out: 2, corrected: 0 },
        { productId: 502, out: 1, corrected: 0 },
        { productId: 777, out: 1, corrected: 0 },
      ],
      3
    );
    expect(d).toMatchObject({ state: "full", elsewhereUnits: 1 });
    seed("processing", "processing", d);
    renderPage();
    expect(screen.queryByTestId("order-deduction-band")).toBeNull();
    expect(screen.getByText(ALREADY_DEDUCTED)).toBeInTheDocument();
    expect(pageComplete()).toBeDisabled();
  });
});

describe("FR2 (FD1-1) — the substitute is itself an ORDERED product: the band, the acknowledgement and the row note appear together (REAL classifier)", () => {
  // 2 x Widget 10mg (501, still owed), 2 x Gadget 5mg (502) and 1 x Gadget
  // 10mg (598), whose line was fulfilled (so the build skips it). One more
  // Gadget 10mg was deducted against the order: the tolerance balances it
  // against the two Gadget 5mg, which are credited.
  const GADGET_10 = 598;
  const ORDER = {
    ...orderWith("processing", "processing"),
    items: [
      line("l-1", 501, 2, "Widget 10mg"),
      line("l-2", 502, 2, "Gadget 5mg"),
      { ...line("l-3", GADGET_10, 1, "Gadget 10mg"), fulfilledQty: 1 } as unknown as ExternalItem,
    ],
  } as ExternalOrder;
  const ITEMS: OrderItems = {
    lines: [
      { productId: 501, quantity: 2, fulfilledQty: 0, fromBundle: false, itemId: "l-1" },
      { productId: 502, quantity: 2, fulfilledQty: 0, fromBundle: false, itemId: "l-2" },
      { productId: GADGET_10, quantity: 1, fulfilledQty: 1, fromBundle: false, itemId: "l-3" },
    ],
    unmappedLines: 0,
    unmappedUnits: 0,
    bundleLines: 0,
    unresolvableBundleLines: 0,
  };
  const FACTS: ProductFacts[] = [
    { productId: 501, productName: "Widget 10mg", baseName: null, unit: null, hundredths: null },
    { productId: 502, productName: "Gadget 5mg", baseName: "Gadget", unit: "mg", hundredths: 500 },
    { productId: GADGET_10, productName: "Gadget 10mg", baseName: "Gadget", unit: "mg", hundredths: 1000 },
  ];

  it("partly, the 5 mg credited: the band and the note on its row, and the dialog's acknowledgement", () => {
    const match = matchOrder({ items: ITEMS, deducted: [{ productId: GADGET_10, out: 2, corrected: 0 }], products: FACTS });
    expect(match.tolerance?.equivalentGroups).toHaveLength(1);
    const d = orderDeductionState(match, ITEMS, { rawFulfilledUnits: 1 });
    expect(d).toMatchObject({ state: "partly", reasons: ["owed"], elsewhereByProduct: { 502: 2 } });
    // FR3 (FD2-1): a physical count, the one extra Gadget 10mg; the row note
    // stays in the 5 mg line's ordered units (2).
    expect(d.elsewhereUnits).toBe(1);
    act(() => {
      useWorkbench.getState().selectExternalOrder(ORDER, ROWS as unknown as ProductWithQuantity[], 1, d);
    });
    const page = renderPage();
    expect(screen.getByTestId("order-deduction-band")).toHaveTextContent(ELSEWHERE_BAND);
    // Both of the 5 mg line's units are credited: M = 0.
    const note = screen.getByText("2 already covered for this order · remove it from this cart");
    const row = note.closest("div.rounded-xl") as HTMLElement;
    expect(within(row).getByRole("heading", { name: "Gadget 5mg" })).toBeInTheDocument();
    page.unmount();

    renderDialog();
    expect(screen.getByText(COUNTER(0, 1))).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: ELSEWHERE_ACK })).toBeInTheDocument();
    expect(dialogComplete()).toBeDisabled();
  });
});

describe("FR3 (FD2-1) — a hand-added extra of an ORDERED product past its ordered units, outside any family: the band and the acknowledgement (REAL classifier)", () => {
  // 2 x Widget 10mg (501), both fulfilled (so the build skips the line), and
  // 1 x Gadget 5mg (502), still owed: different families. One more Widget was
  // deducted against the order. Capped at the Widget line's quantity, that
  // unit read 0: no band and no acknowledgement for a unit that left.
  const ORDER = {
    ...orderWith("processing", "processing"),
    items: [
      { ...line("l-1", 501, 2, "Widget 10mg"), fulfilledQty: 2 } as unknown as ExternalItem,
      line("l-2", 502, 1, "Gadget 5mg"),
    ],
  } as ExternalOrder;
  const ITEMS: OrderItems = {
    lines: [
      { productId: 501, quantity: 2, fulfilledQty: 2, fromBundle: false, itemId: "l-1" },
      { productId: 502, quantity: 1, fulfilledQty: 0, fromBundle: false, itemId: "l-2" },
    ],
    unmappedLines: 0,
    unmappedUnits: 0,
    bundleLines: 0,
    unresolvableBundleLines: 0,
  };
  const FACTS: ProductFacts[] = [
    { productId: 501, productName: "Widget 10mg", baseName: "Widget", unit: "mg", hundredths: 1000 },
    { productId: 502, productName: "Gadget 5mg", baseName: "Gadget", unit: "mg", hundredths: 500 },
  ];

  it("partly, elsewhere 1: the band in the cart, no row note, and the dialog's acknowledgement", () => {
    const match = matchOrder({ items: ITEMS, deducted: [{ productId: 501, out: 3, corrected: 0 }], products: FACTS });
    expect(match.tolerance?.equivalentGroups ?? []).toEqual([]);
    const d = orderDeductionState(match, ITEMS, { rawFulfilledUnits: 2 });
    expect(d).toMatchObject({ state: "partly", reasons: ["owed"], elsewhereUnits: 1, elsewhereByProduct: {} });
    act(() => {
      useWorkbench.getState().selectExternalOrder(ORDER, ROWS as unknown as ProductWithQuantity[], 1, d);
    });
    const page = renderPage();
    expect(screen.getByTestId("order-deduction-band")).toHaveTextContent(ELSEWHERE_BAND);
    expect(screen.queryByText(ANY_ROW_NOTE)).toBeNull();
    // An acknowledgement is not a refusal: the page lets the dialog open.
    expect(pageComplete()).toBeEnabled();
    page.unmount();

    renderDialog();
    expect(screen.getByText(COUNTER(0, 1))).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: ELSEWHERE_ACK })).toBeInTheDocument();
    expect(dialogComplete()).toBeDisabled();
  });
});

describe("M3-4 (G1-3) — the deduction could not be checked: the band and the acknowledgement", () => {
  it("the page: the band, no row notes, Complete live", () => {
    seed("processing", "processing", UNKNOWN_DEDUCTION("read-failed"));
    renderPage();
    expect(screen.getByTestId("order-deduction-band")).toHaveTextContent(UNKNOWN_ACK);
    expect(screen.queryByText(ANY_ROW_NOTE)).toBeNull();
    expect(pageComplete()).toBeEnabled();
  });

  it("the dialog asks for it", async () => {
    const user = userEvent.setup();
    seed("processing", "processing", UNKNOWN_DEDUCTION("match-error", 3));
    renderDialog();
    expect(dialogComplete()).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: UNKNOWN_ACK }));
    expect(dialogComplete()).toBeEnabled();
  });
});

describe("M3-4 — the order's block: its own counter, its own gate, apart from the skipped lines", () => {
  it("unpaid AND elsewhere: '0 of 2', one tap is not enough, both are", async () => {
    const user = userEvent.setup();
    seed("on-hold", "on-hold", ELSEWHERE);
    renderDialog();
    expect(screen.getByText(COUNTER(0, 2))).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: UNPAID_ACK }));
    expect(screen.getByText(COUNTER(1, 2))).toBeInTheDocument();
    expect(dialogComplete()).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: ELSEWHERE_ACK }));
    expect(screen.getByText(COUNTER(2, 2))).toBeInTheDocument();
    expect(dialogComplete()).toBeEnabled();
    // A second tap takes it back.
    await user.click(screen.getByRole("checkbox", { name: UNPAID_ACK }));
    expect(dialogComplete()).toBeDisabled();
  });

  it("with a skipped line too: the order's block sits ABOVE the skipped lines, and each gate holds on its own", async () => {
    const user = userEvent.setup();
    act(() => {
      useWorkbench.getState().selectExternalOrder(
        {
          ...orderWith("pending", "pending"),
          items: [
            line("l-1", 501, 2, "Widget 10mg"),
            {
              ...line("l-u", 0, 1, "Mystery Peptide"),
              isMapped: false,
              productLink: undefined,
              productLinkId: null,
            } as unknown as ExternalItem,
          ],
        } as ExternalOrder,
        ROWS as unknown as ProductWithQuantity[],
        1,
        deduction()
      );
    });
    renderDialog();
    const orderCounter = screen.getByText(COUNTER(0, 1));
    const skippedHeading = screen.getByText(/will not be deducted/);
    expect(orderCounter.compareDocumentPosition(skippedHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // The order's tap alone does not unlock: the skipped line still needs its own.
    await user.click(screen.getByRole("checkbox", { name: UNPAID_ACK }));
    expect(dialogComplete()).toBeDisabled();
    // Nor does the skipped line's alone.
    await user.click(screen.getByRole("checkbox", { name: UNPAID_ACK }));
    await user.click(screen.getByRole("checkbox", { name: /Mystery Peptide/ }));
    expect(dialogComplete()).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: UNPAID_ACK }));
    expect(dialogComplete()).toBeEnabled();
  });

  it("reopening the dialog resets the order's taps", async () => {
    const user = userEvent.setup();
    seed("pending", "pending", deduction());
    const { setOpen } = renderDialog();
    await user.click(screen.getByRole("checkbox", { name: UNPAID_ACK }));
    expect(dialogComplete()).toBeEnabled();

    setOpen(false);
    setOpen(true);
    expect(await screen.findByRole("checkbox", { name: UNPAID_ACK })).toHaveAttribute("aria-checked", "false");
    expect(dialogComplete()).toBeDisabled();
  });
});

describe("M3-4 (G2s-13) — the pre-check refuses without the tap, past the disabled action", () => {
  it.each<[string, () => void]>([
    ["unpaid", () => seed("pending", "pending", deduction())],
    // FR4 (QA-3): a native status with no rule.
    ["unknown-status", () => seed("pending", "shipped", deduction())],
    ["elsewhere", () => seed("processing", "processing", ELSEWHERE)],
    ["unknown", () => seed("processing", "processing", UNKNOWN_DEDUCTION("read-failed"))],
  ])("%s, untapped: handleComplete sends nothing", async (_label, seedIt) => {
    seedIt();
    renderDialog();
    expect(dialogComplete()).toBeDisabled();
    await clickPastDisabled(dialogComplete());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an untapped SKIPPED line is refused there too (the old gate gets its belt)", async () => {
    act(() => {
      useWorkbench.getState().selectExternalOrder(
        {
          ...orderWith("processing", "processing"),
          items: [
            line("l-1", 501, 2, "Widget 10mg"),
            {
              ...line("l-u", 0, 1, "Mystery Peptide"),
              isMapped: false,
              productLink: undefined,
              productLinkId: null,
            } as unknown as ExternalItem,
          ],
        } as ExternalOrder,
        ROWS as unknown as ProductWithQuantity[],
        1,
        deduction()
      );
    });
    renderDialog();
    await clickPastDisabled(dialogComplete());
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("M3-4 (I1) — an acknowledged order posts exactly what a clean one posts", () => {
  /** Complete the seeded order through the dialog and return the fulfil body. */
  async function fulfilBody(tapAll: boolean) {
    const user = userEvent.setup();
    const view = renderDialog();
    if (tapAll) {
      for (const box of screen.getAllByRole("checkbox")) await user.click(box);
    }
    await user.click(dialogComplete());
    await act(async () => {});
    expect(fulfilCalls()).toHaveLength(1);
    const body = String((fulfilCalls()[0][1] as RequestInit).body);
    view.unmount();
    return body;
  }

  it("unpaid + elsewhere, acknowledged: the fulfil body is byte-identical to a clean order's", async () => {
    seed("processing", "processing", deduction());
    const clean = await fulfilBody(false);

    fetchMock.mockClear();
    act(() => {
      useWorkbench.getState().clearOrder();
    });
    seed("on-hold", "on-hold", ELSEWHERE);
    const acknowledged = await fulfilBody(true);
    expect(acknowledged).toBe(clean);
  });
});

describe("M3-4 — an older selection with none of the fields changes nothing", () => {
  const OLD_SEED = {
    id: "ord-1",
    orderNumber: "9001",
    customerName: "Ada L",
    integrationId: "int-1",
    builtAtLocationId: 1,
    builtCartCount: 1,
    // F3 S1R-a FR2: the build's stamps, required on the type (mechanical).
    builtLinesByProduct: {},
    builtFacts: null,
  };

  beforeEach(() => {
    act(() => {
      useWorkbench.setState({
        orderSource: "wc-order",
        selectedExternalOrder: OLD_SEED,
        orderReference: "9001",
        orderItems: [
          {
            product: ROWS[0] as unknown as ProductWithQuantity,
            quantity: 1,
            fulfillmentItemId: "l-1",
            source: "wc-order",
          },
        ],
        unmappedExternalItems: [],
      });
    });
  });

  it("the page: no notice, no band, Complete live", () => {
    renderPage();
    expect(pageComplete()).toBeEnabled();
    expect(screen.queryByTestId("order-deduction-band")).toBeNull();
    expect(screen.queryByText(CANCELLED_SENTENCE)).toBeNull();
    expect(screen.queryByText(ALREADY_DEDUCTED)).toBeNull();
  });

  it("the dialog: no refusal, no acknowledgement, Complete live, and the request goes out", async () => {
    renderDialog();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(dialogComplete()).toBeEnabled();
    fireEvent.click(dialogComplete());
    await act(async () => {});
    expect(fulfilCalls()).toHaveLength(1);
  });
});

describe("M3-1 — the dialog names the store, not the platform", () => {
  it("the store's full name in the banner; no WOO", () => {
    seed("processing", "processing", deduction());
    renderDialog();
    expect(screen.getByTitle("Advanced Research Pep")).toBeInTheDocument();
    expect(screen.queryByText("WOO")).toBeNull();
  });

  it("no name, no badge (never a placeholder store)", () => {
    act(() => {
      useWorkbench
        .getState()
        .selectExternalOrder(
          { ...orderWith("processing", "processing"), integration: undefined } as unknown as ExternalOrder,
          ROWS as unknown as ProductWithQuantity[],
          1,
          deduction()
        );
    });
    renderDialog();
    expect(screen.queryByText("WOO")).toBeNull();
    expect(document.querySelector("[title]")).toBeNull();
  });
});

// ===========================================================================
// F3 S1 FR1 (B1; SEC-2 = OC-4) — the facts are re-read as the dialog opens
// ===========================================================================

describe("FR1 (B1) — opening the dialog from the page re-reads the order's facts", () => {
  type Answer = () => Promise<Response>;
  const ok = (body: unknown): Answer => async () =>
    ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
  let queueAnswer: { promise: Promise<Response>; resolve: (r: Response) => void; reject: (e: unknown) => void };
  const queueCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/api/workbench/queue"));

  function holdQueue() {
    let resolve!: (r: Response) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<Response>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    queueAnswer = { promise, resolve, reject };
  }

  const replyWith = (over: Parameters<typeof makeQueueOrderReply>[0]) =>
    makeQueueOrderReply({ id: "ord-1", orderNumber: "9001", internalStatus: "processing", nativeStatus: "processing", ...over });
  const answer = async (body: unknown) => {
    await act(async () => queueAnswer.resolve(await ok(body)()));
    await act(async () => {});
  };

  beforeEach(() => {
    holdQueue();
    fetchMock = jest.fn(async (input: unknown) => {
      if (String(input).startsWith("/api/workbench/queue")) return queueAnswer.promise;
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response;
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  /** The page with the REAL dialog; the page's Complete opens it. */
  function openFromPage() {
    dialogStub = false;
    renderPage();
    fireEvent.click(pageComplete());
    return screen.getByRole("alertdialog");
  }
  const inDialog = () => within(screen.getByRole("alertdialog"));
  const dialogAction = () => inDialog().getByRole("button", { name: "Complete & Fulfill" });

  it("open -> ONE no-store read of the order (with its clock) -> 'Checking #N…' and Complete waits -> the answer is stamped, Complete live", async () => {
    seed("processing", "processing", deduction());
    const before = useWorkbench.getState();
    openFromPage();

    expect(queueCalls()).toHaveLength(1);
    const [url, init] = queueCalls()[0];
    expect(String(url)).toBe("/api/workbench/queue?orderId=ord-1");
    expect((init as RequestInit).cache).toBe("no-store");
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
    expect(inDialog().getByText("Checking #9001…")).toBeInTheDocument();
    expect(dialogAction()).toBeDisabled();

    const fresh = makeQueueDeduction({ state: "none", orderedUnits: 3, takenUnits: 0, elsewhereUnits: 0 });
    await answer(replyWith({ deduction: fresh, elsewhereByProduct: {} }));
    expect(inDialog().queryByText("Checking #9001…")).toBeNull();
    expect(dialogAction()).toBeEnabled();

    const after = useWorkbench.getState();
    expect(after.selectedExternalOrder?.deduction).toEqual({ ...fresh, elsewhereByProduct: {} });
    // The same selection, re-stamped: no new generation, and the cart untouched.
    expect(after.selectionSeq).toBe(before.selectionSeq);
    expect(after.orderItems).toBe(before.orderItems);
  });

  it("Complete is disabled while checking, and handleComplete refuses past the disabled action", async () => {
    seed("processing", "processing", deduction());
    openFromPage();
    expect(dialogAction()).toBeDisabled();
    await clickPastDisabled(dialogAction());
    expect(fulfilCalls()).toHaveLength(0);
  });

  it("[S1R-a FR2 QA-2, REVERSED] a deduction that appeared since the open: refused, changed since it was opened", async () => {
    // Before FR2 this asked for the elsewhere acknowledgement (and showed the
    // band): a tap let a cart built before the deduction go out (QA-2).
    seed("processing", "processing", deduction());
    openFromPage();
    await answer(
      replyWith({
        bucket: "partly",
        deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 3, takenUnits: 1, elsewhereUnits: 1 }),
        elsewhereByProduct: { 501: 1 },
      })
    );
    expect(inDialog().getByRole("alert")).toHaveTextContent(CHANGED_SINCE_OPEN);
    expect(inDialog().queryByRole("checkbox")).toBeNull();
    expect(inDialog().queryByText(/Confirm each before completing/)).toBeNull();
    expect(screen.queryByTestId("order-deduction-band")).toBeNull();
    expect(dialogAction()).toBeDisabled();
    await clickPastDisabled(dialogAction());
    expect(fulfilCalls()).toHaveLength(0);
  });

  it("[S1R-a FR2 QA-2] control: the same deduction at the open and at the re-check asks for the elsewhere acknowledgement, with the band", async () => {
    const user = userEvent.setup();
    seed("processing", "processing", ELSEWHERE);
    openFromPage();
    const { elsewhereByProduct, ...rowDeduction } = ELSEWHERE;
    await answer(replyWith({ bucket: "partly", deduction: rowDeduction, elsewhereByProduct }));
    expect(inDialog().queryByRole("alert")).toBeNull();
    expect(inDialog().getByText(COUNTER(0, 1))).toBeInTheDocument();
    expect(dialogAction()).toBeDisabled();
    expect(screen.getByTestId("order-deduction-band")).toHaveTextContent(ELSEWHERE_BAND);
    await user.click(inDialog().getByRole("checkbox", { name: ELSEWHERE_ACK }));
    expect(dialogAction()).toBeEnabled();
  });

  it("the order became fully deducted: refused, and nothing is sent past the disabled action", async () => {
    seed("processing", "processing", deduction());
    openFromPage();
    await answer(replyWith({ bucket: "done", deduction: makeQueueDeduction({ state: "full", orderedUnits: 3, takenUnits: 3 }) }));
    expect(inDialog().getByRole("alert")).toHaveTextContent(ALREADY_DEDUCTED);
    expect(dialogAction()).toBeDisabled();
    await clickPastDisabled(dialogAction());
    expect(fulfilCalls()).toHaveLength(0);
  });

  it("a cancellation that appeared since the open: refused with the cancelled sentence", async () => {
    seed("processing", "processing", deduction());
    openFromPage();
    await answer(replyWith({ internalStatus: "cancelled", nativeStatus: "cancelled", bucket: "not-eligible" }));
    expect(useWorkbench.getState().selectedExternalOrder).toMatchObject({ status: "cancelled", nativeStatus: "cancelled" });
    expect(inDialog().getByRole("alert")).toHaveTextContent(CANCELLED_SENTENCE);
    expect(dialogAction()).toBeDisabled();
    await clickPastDisabled(dialogAction());
    expect(fulfilCalls()).toHaveLength(0);
  });

  it("a stale answer (the selection moved while it was out) does nothing; the new selection is checked on its own (FR2 FD1-2)", async () => {
    seed("processing", "processing", deduction());
    openFromPage();
    const stale = queueAnswer;
    holdQueue();
    // A new build of the order lands while the read is out (a rebuild).
    seed("processing", "processing", deduction());
    const current = useWorkbench.getState().selectedExternalOrder;
    expect(queueCalls()).toHaveLength(2);
    await act(async () => stale.resolve(await ok(replyWith({ internalStatus: "cancelled", nativeStatus: "cancelled", bucket: "not-eligible" }))()));
    await act(async () => {});
    expect(useWorkbench.getState().selectedExternalOrder).toBe(current);
    expect(inDialog().queryByRole("alert")).toBeNull();
    // FR2 (FD1-2): the check died with its selection, and the new selection's
    // own check holds Complete until ITS answer lands.
    expect(inDialog().getByText("Checking #9001…")).toBeInTheDocument();
    expect(dialogAction()).toBeDisabled();
    await answer(replyWith({ deduction: makeQueueDeduction({ state: "none", orderedUnits: 3 }), elsewhereByProduct: {} }));
    expect(inDialog().queryByText("Checking #9001…")).toBeNull();
    expect(dialogAction()).toBeEnabled();
    expect(queueCalls()).toHaveLength(2);
  });

  it("FR2 (FD1-2): a bare invalidateInFlightReads while the dialog is open re-checks, and Complete waits for the answer", async () => {
    seed("processing", "processing", deduction());
    openFromPage();
    await answer(replyWith({ deduction: makeQueueDeduction({ state: "none", orderedUnits: 3 }), elsewhereByProduct: {} }));
    expect(dialogAction()).toBeEnabled();
    expect(queueCalls()).toHaveLength(1);

    holdQueue();
    // The flip-back's bump: nothing changes but the generation.
    act(() => {
      useWorkbench.getState().invalidateInFlightReads();
    });
    expect(queueCalls()).toHaveLength(2);
    expect(String(queueCalls()[1][0])).toBe("/api/workbench/queue?orderId=ord-1");
    expect(inDialog().getByText("Checking #9001…")).toBeInTheDocument();
    expect(dialogAction()).toBeDisabled();
    await clickPastDisabled(dialogAction());
    expect(fulfilCalls()).toHaveLength(0);

    // What the re-check found gates the completion: a deduction since.
    // S1R-a FR2 (QA-2), REVERSED: it asked for the elsewhere acknowledgement;
    // a deduction since the build now refuses the order.
    await answer(
      replyWith({
        bucket: "partly",
        deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 3, takenUnits: 1, elsewhereUnits: 1 }),
        elsewhereByProduct: { 501: 1 },
      })
    );
    expect(inDialog().queryByText("Checking #9001…")).toBeNull();
    expect(inDialog().getByRole("alert")).toHaveTextContent(CHANGED_SINCE_OPEN);
    expect(inDialog().queryByRole("checkbox", { name: ELSEWHERE_ACK })).toBeNull();
    expect(dialogAction()).toBeDisabled();
  });

  it("FR3 (FD2-3): the very commit that carries a new generation already holds Complete, before the re-check is issued", async () => {
    seed("processing", "processing", deduction());
    openFromPage();
    await answer(replyWith({ deduction: makeQueueDeduction({ state: "none", orderedUnits: 3 }), elsewhereByProduct: {} }));
    expect(dialogAction()).toBeEnabled();
    expect(queueCalls()).toHaveLength(1);

    // Each commit of the dialog, as it is written and before any passive
    // effect of that commit has run.
    const commits: Array<{ seq: number; reads: number; checking: unknown; disabled: boolean }> = [];
    onDialogCommit = (props) =>
      commits.push({
        seq: useWorkbench.getState().selectionSeq,
        reads: queueCalls().length,
        checking: props.checkingOrder,
        disabled: (dialogAction() as HTMLButtonElement).disabled,
      });
    holdQueue();
    const issued = useWorkbench.getState().selectionSeq;
    act(() => {
      useWorkbench.getState().invalidateInFlightReads();
    });
    onDialogCommit = null;

    // The first commit under the new generation: the re-check is not out yet
    // (one read so far), and Complete is already held.
    const first = commits.find((c) => c.seq === issued + 1);
    expect(first).toEqual({ seq: issued + 1, reads: 1, checking: true, disabled: true });
    // No commit under the new generation ever had Complete live.
    expect(commits.filter((c) => c.seq === issued + 1 && !c.disabled)).toEqual([]);
    // Then the effect issued it, once.
    expect(queueCalls()).toHaveLength(2);
    await answer(replyWith({ deduction: makeQueueDeduction({ state: "none", orderedUnits: 3 }), elsewhereByProduct: {} }));
    expect(inDialog().queryByText("Checking #9001…")).toBeNull();
    expect(dialogAction()).toBeEnabled();
    expect(queueCalls()).toHaveLength(2);
  });

  it("FR3 (FD2-3): reopening the dialog under the same generation holds Complete again until its own answer", async () => {
    seed("processing", "processing", deduction());
    dialogStub = false;
    renderPage();
    fireEvent.click(pageComplete());
    await answer(replyWith({ deduction: makeQueueDeduction({ state: "none", orderedUnits: 3 }), elsewhereByProduct: {} }));
    expect(dialogAction()).toBeEnabled();
    const seq = useWorkbench.getState().selectionSeq;

    fireEvent.click(inDialog().getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    holdQueue();
    fireEvent.click(pageComplete());
    // The same generation: an answer for it landed before, and does not count
    // for this opening's check.
    expect(useWorkbench.getState().selectionSeq).toBe(seq);
    expect(queueCalls()).toHaveLength(2);
    expect(inDialog().getByText("Checking #9001…")).toBeInTheDocument();
    expect(dialogAction()).toBeDisabled();
    await answer(replyWith({ deduction: makeQueueDeduction({ state: "none", orderedUnits: 3 }), elsewhereByProduct: {} }));
    expect(dialogAction()).toBeEnabled();
  });

  it("FR2 (FD1-2): no re-check loop — exactly one read per bump, and none for a re-stamp", async () => {
    seed("processing", "processing", deduction());
    openFromPage();
    expect(queueCalls()).toHaveLength(1);
    // The answer re-stamps the selection (a new object, the same generation).
    const before = useWorkbench.getState().selectedExternalOrder;
    await answer(replyWith({ deduction: makeQueueDeduction({ state: "none", orderedUnits: 3 }), elsewhereByProduct: {} }));
    expect(useWorkbench.getState().selectedExternalOrder).not.toBe(before);
    expect(queueCalls()).toHaveLength(1);

    holdQueue();
    act(() => {
      useWorkbench.getState().invalidateInFlightReads();
    });
    expect(queueCalls()).toHaveLength(2);
    // A second bump while that read is out: one more read, and only the latest counts.
    const second = queueAnswer;
    holdQueue();
    act(() => {
      useWorkbench.getState().invalidateInFlightReads();
    });
    expect(queueCalls()).toHaveLength(3);
    await act(async () => second.resolve(await ok(replyWith({ internalStatus: "cancelled", nativeStatus: "cancelled", bucket: "not-eligible" }))()));
    await act(async () => {});
    expect(inDialog().queryByRole("alert")).toBeNull();
    expect(dialogAction()).toBeDisabled();
    await answer(replyWith({ deduction: makeQueueDeduction({ state: "none", orderedUnits: 3 }), elsewhereByProduct: {} }));
    expect(dialogAction()).toBeEnabled();
    // Settled: the answers re-stamped, and nothing re-issued.
    await act(async () => {});
    expect(queueCalls()).toHaveLength(3);
  });

  it("FR2 (FD1-2): a bump while the dialog is closed issues no read", async () => {
    seed("processing", "processing", deduction());
    dialogStub = false;
    renderPage();
    act(() => {
      useWorkbench.getState().invalidateInFlightReads();
    });
    await act(async () => {});
    expect(queueCalls()).toHaveLength(0);
  });

  it.each<[string, () => Promise<void>]>([
    ["a rejected read", async () => {
      await act(async () => queueAnswer.reject(new TypeError("Failed to fetch")));
      await act(async () => {});
    }],
    // FR3 (FD2-3): the read's 15 s clock gives up with a TimeoutError; that
    // is an answer too, so Complete is never held for want of one.
    ["a timed-out read (its 15 s clock)", async () => {
      await act(async () => queueAnswer.reject(new DOMException("The operation timed out.", "TimeoutError")));
      await act(async () => {});
    }],
    ["a 503", async () => {
      await act(async () =>
        queueAnswer.resolve({ ok: false, status: 503, json: async () => ({ error: "busy" }) } as unknown as Response)
      );
      await act(async () => {});
    }],
    ["a malformed body", async () => answer({ success: true })],
  ])("%s: the unknown deduction is stamped, so the 'couldn't check' acknowledgement appears; the cart is kept", async (_label, fail) => {
    const user = userEvent.setup();
    seed("processing", "processing", deduction());
    const cart = useWorkbench.getState().orderItems;
    openFromPage();
    await fail();
    expect(useWorkbench.getState().selectedExternalOrder?.deduction).toEqual(UNKNOWN_DEDUCTION("read-failed"));
    // The statuses the build stamped stay.
    expect(useWorkbench.getState().selectedExternalOrder).toMatchObject({ status: "processing", nativeStatus: "processing" });
    expect(useWorkbench.getState().orderItems).toBe(cart);
    expect(dialogAction()).toBeDisabled();
    await user.click(inDialog().getByRole("checkbox", { name: UNKNOWN_ACK }));
    expect(dialogAction()).toBeEnabled();
  });

  it("a tap given before an answer that CHANGES the facts is void; under the same facts it stands", async () => {
    // S1R-a FR2 (QA-2): the facts changed here are the statuses (pending to
    // on-hold, unpaid both ways); a changed deduction refuses (next pin).
    const user = userEvent.setup();
    seed("pending", "pending", deduction());
    openFromPage();
    await user.click(inDialog().getByRole("checkbox", { name: UNPAID_ACK }));
    const same = deduction();
    const { elsewhereByProduct, ...rowDeduction } = same;
    await answer(
      replyWith({ internalStatus: "pending", nativeStatus: "on-hold", bucket: "not-eligible", deduction: rowDeduction, elsewhereByProduct })
    );
    expect(inDialog().queryByRole("alert")).toBeNull();
    expect(inDialog().getByText(COUNTER(0, 1))).toBeInTheDocument();
    expect(inDialog().getByRole("checkbox", { name: UNPAID_ACK })).toHaveAttribute("aria-checked", "false");
    expect(dialogAction()).toBeDisabled();
  });

  it("[S1R-a FR2 QA-2, REVERSED] a tap given before an answer whose DEDUCTION changed: refused, no acknowledgement left to tap", async () => {
    // Before FR2: the tap was void and the dialog asked for both ("0 of 2").
    const user = userEvent.setup();
    seed("pending", "pending", deduction());
    openFromPage();
    await user.click(inDialog().getByRole("checkbox", { name: UNPAID_ACK }));
    await answer(
      replyWith({
        internalStatus: "pending",
        nativeStatus: "pending",
        bucket: "not-eligible",
        deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 3, takenUnits: 1, elsewhereUnits: 1 }),
        elsewhereByProduct: { 501: 1 },
      })
    );
    expect(inDialog().getByRole("alert")).toHaveTextContent(CHANGED_SINCE_OPEN);
    expect(inDialog().queryByRole("checkbox")).toBeNull();
    expect(dialogAction()).toBeDisabled();
    await clickPastDisabled(dialogAction());
    expect(fulfilCalls()).toHaveLength(0);
  });

  it("control: the same facts re-stamped keep the tap", async () => {
    const user = userEvent.setup();
    seed("pending", "pending", deduction());
    openFromPage();
    await user.click(inDialog().getByRole("checkbox", { name: UNPAID_ACK }));
    const same = deduction();
    const { elsewhereByProduct, ...rowDeduction } = same;
    await answer(
      replyWith({ internalStatus: "pending", nativeStatus: "pending", bucket: "not-eligible", deduction: rowDeduction, elsewhereByProduct })
    );
    expect(inDialog().getByRole("checkbox", { name: UNPAID_ACK })).toHaveAttribute("aria-checked", "true");
    expect(dialogAction()).toBeEnabled();
  });

  // -------------------------------------------------------------------------
  // F3 S1R-a FR2 (QA-2): the order's stock changed since it was opened
  // -------------------------------------------------------------------------

  describe("S1R-a FR2 (QA-2) — refused when the re-stamped facts differ from the build's (REAL classifier)", () => {
    // One line, 5 x Widget 10mg (501). Two units were taken out for the order
    // outside it (a manual cart naming the order): ledger-only, covered 2, so
    // the row says "lower this to 3". Then another operator fulfils one unit
    // in Order Details (the Q/A's cr4 probe, q=5, L0=2, df=1).
    const CR4_ORDER = { ...orderWith("processing", "processing"), items: [line("l-1", 501, 5, "Widget 10mg")] } as ExternalOrder;
    const FACTS: ProductFacts[] = [{ productId: 501, productName: "Widget 10mg", baseName: null, unit: null, hundredths: null }];
    const stateAt = (fulfilled: number, ledgerOut: number): OrderDeduction => {
      const items: OrderItems = {
        lines: [{ productId: 501, quantity: 5, fulfilledQty: fulfilled, fromBundle: false, itemId: "l-1" }],
        unmappedLines: 0,
        unmappedUnits: 0,
        bundleLines: 0,
        unresolvableBundleLines: 0,
      };
      const deducted: DeductedProduct[] = ledgerOut > 0 ? [{ productId: 501, out: ledgerOut, corrected: 0 }] : [];
      return orderDeductionState(matchOrder({ items, deducted, products: FACTS }), items, { rawFulfilledUnits: fulfilled });
    };
    const AT_OPEN = stateAt(0, 2);
    const AFTER_FULFIL = stateAt(1, 3);
    const replyOf = (d: OrderDeduction, bucket: "partly" | "done" = "partly") => {
      const { elsewhereByProduct, ...rowDeduction } = d;
      return replyWith({ bucket, deduction: rowDeduction, elsewhereByProduct: elsewhereByProduct ?? {} });
    };
    const openCr4 = (d: OrderDeduction | undefined) => {
      act(() => {
        useWorkbench.getState().selectExternalOrder(CR4_ORDER, ROWS as unknown as ProductWithQuantity[], 1, d);
      });
    };

    it("the real classifier's two states: the fulfil moves the taken and owed units (the elsewhere ones stay)", () => {
      expect(AT_OPEN).toMatchObject({ state: "partly", takenUnits: 2, elsewhereUnits: 2, owedUnits: 3, elsewhereByProduct: { 501: 2 } });
      expect(AFTER_FULFIL).toMatchObject({ state: "partly", takenUnits: 3, elsewhereUnits: 2, owedUnits: 2 });
    });

    it("open with 2 covered -> lower as told -> another operator's fulfil re-stamped: the sentence, Complete disabled, nothing sent past it", async () => {
      openCr4(AT_OPEN);
      expect(useWorkbench.getState().selectedExternalOrder?.builtFacts).toEqual({ takenUnits: 2, elsewhereUnits: 2, owedUnits: 3 });
      dialogStub = false;
      renderPage();
      expect(screen.getByText("2 already covered for this order · lower this to 3")).toBeInTheDocument();
      act(() => {
        useWorkbench.getState().updateItemQuantity(501, 3, "l-1");
      });
      expect(screen.getByText("2 already covered for this order")).toBeInTheDocument();

      fireEvent.click(pageComplete());
      await answer(replyOf(AFTER_FULFIL));
      expect(inDialog().getByRole("alert")).toHaveTextContent(CHANGED_SINCE_OPEN);
      // No acknowledgements, no band, no row notes: refused like the others.
      expect(inDialog().queryByRole("checkbox")).toBeNull();
      expect(screen.queryByTestId("order-deduction-band")).toBeNull();
      expect(screen.queryByText(ANY_ROW_NOTE)).toBeNull();
      expect(dialogAction()).toBeDisabled();
      // The handler refuses when invoked directly.
      await clickPastDisabled(dialogAction());
      expect(fulfilCalls()).toHaveLength(0);
      // Nothing at all went out but the re-check.
      expect(fetchMock.mock.calls.filter(([u]) => !String(u).startsWith("/api/workbench/queue"))).toHaveLength(0);

      // Back on the page: Complete disabled, and the notice says why.
      fireEvent.click(inDialog().getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(pageComplete()).toBeDisabled();
      expect(screen.getByText(CHANGED_SINCE_OPEN)).toBeInTheDocument();
    });

    it("no refusal when the re-stamp is unchanged: the elsewhere acknowledgement, and Complete after the tap", async () => {
      const user = userEvent.setup();
      openCr4(AT_OPEN);
      act(() => {
        useWorkbench.getState().updateItemQuantity(501, 3, "l-1");
      });
      openFromPage();
      await answer(replyOf(AT_OPEN));
      expect(inDialog().queryByRole("alert")).toBeNull();
      expect(dialogAction()).toBeDisabled();
      await user.click(inDialog().getByRole("checkbox", { name: ELSEWHERE_ACK }));
      expect(dialogAction()).toBeEnabled();
    });

    it("no refusal when the order was opened unknown (builtFacts null): the re-stamp's own acknowledgement instead", async () => {
      const user = userEvent.setup();
      openCr4(UNKNOWN_DEDUCTION("read-failed"));
      expect(useWorkbench.getState().selectedExternalOrder?.builtFacts).toBeNull();
      openFromPage();
      await answer(replyOf(AFTER_FULFIL));
      expect(inDialog().queryByRole("alert")).toBeNull();
      expect(inDialog().queryByText(CHANGED_SINCE_OPEN)).toBeNull();
      await user.click(inDialog().getByRole("checkbox", { name: ELSEWHERE_ACK }));
      expect(dialogAction()).toBeEnabled();
      // Orchestrator (FR2 gap): opened without known facts, the cart gives the
      // plain note only, never an instruction built on facts of a different age.
      expect(screen.getAllByText(/already covered for this order/).length).toBeGreaterThan(0);
      expect(screen.queryByText(/lower this to|remove it from this cart/)).toBeNull();
    });

    it("no refusal when the re-stamp is unknown (a failed read): the 'couldn't check' acknowledgement", async () => {
      openCr4(AT_OPEN);
      openFromPage();
      await act(async () => queueAnswer.reject(new TypeError("Failed to fetch")));
      await act(async () => {});
      expect(useWorkbench.getState().selectedExternalOrder?.deduction).toEqual(UNKNOWN_DEDUCTION("read-failed"));
      expect(inDialog().queryByRole("alert")).toBeNull();
      expect(inDialog().getByRole("checkbox", { name: UNKNOWN_ACK })).toBeInTheDocument();
    });

    it("precedence: a re-stamp to fully taken out shows the full refusal, not the changed one", async () => {
      openCr4(AT_OPEN);
      openFromPage();
      await answer(replyOf(stateAt(5, 7), "done"));
      expect(useWorkbench.getState().selectedExternalOrder?.deduction?.state).toBe("full");
      expect(inDialog().getByRole("alert")).toHaveTextContent(ALREADY_DEDUCTED);
      expect(inDialog().getByRole("alert")).not.toHaveTextContent(CHANGED_SINCE_OPEN);
      expect(dialogAction()).toBeDisabled();
    });

    it("precedence: a cancellation with changed facts shows the cancelled sentence", async () => {
      openCr4(AT_OPEN);
      openFromPage();
      const { elsewhereByProduct, ...rowDeduction } = AFTER_FULFIL;
      await answer(
        replyWith({ internalStatus: "cancelled", nativeStatus: "cancelled", bucket: "not-eligible", deduction: rowDeduction, elsewhereByProduct: elsewhereByProduct ?? {} })
      );
      expect(inDialog().getByRole("alert")).toHaveTextContent(CANCELLED_SENTENCE);
      expect(inDialog().getByRole("alert")).not.toHaveTextContent(CHANGED_SINCE_OPEN);
    });
  });

  it("a manual cart (no store order) opens the dialog with no read", () => {
    act(() => {
      useWorkbench.getState().setOrderReference("manual-1");
      useWorkbench.getState().addItem(ROWS[0] as unknown as ProductWithQuantity, 1, "manual");
    });
    dialogStub = false;
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Complete & Deduct" }));
    expect(queueCalls()).toHaveLength(0);
    expect(within(screen.getByRole("alertdialog")).queryByText(/^Checking #/)).toBeNull();
  });
});

describe("S1R-a FR2 (QA-2) — the dialog alone: Complete and its handler read ANY gates.refusal", () => {
  // A refusal that is neither cancelled nor fully taken out: the dialog's own
  // `gate` and `deduction` checks pass, and the acknowledgements are empty, so
  // only `gates.refusal` holds Complete and the handler.
  function seedChanged() {
    seed("processing", "processing", deduction());
    const { selectionSeq } = useWorkbench.getState();
    act(() => {
      useWorkbench
        .getState()
        .restampOrderFacts(selectionSeq, "ord-1", { deduction: deduction({ state: "partly", reasons: ["owed"], takenUnits: 1, owedUnits: 2 }) });
    });
  }

  it("a changed-since-open refusal: the sentence as an alert, Complete disabled, nothing sent past it", async () => {
    seedChanged();
    renderDialog();
    expect(screen.getByRole("alert")).toHaveTextContent(CHANGED_SINCE_OPEN);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(dialogComplete()).toBeDisabled();
    await clickPastDisabled(dialogComplete());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("control: the same order re-stamped with the build's own facts completes", async () => {
    seed("processing", "processing", deduction());
    const { selectionSeq } = useWorkbench.getState();
    act(() => {
      useWorkbench.getState().restampOrderFacts(selectionSeq, "ord-1", { deduction: deduction() });
    });
    renderDialog();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(dialogComplete()).toBeEnabled();
    fireEvent.click(dialogComplete());
    await act(async () => {});
    expect(fulfilCalls()).toHaveLength(1);
  });
});

describe("FR1 (B1) — a stopped order stays stopped across a re-stamp (FR-R2 (3) is not re-armed by the re-read)", () => {
  const STOPPED =
    "Part of this order went through but the rest failed and the reply couldn't be read — nothing more will be sent from here. Ask an admin to check this order.";

  it("stopped; the facts re-stamped under the same selection: still stopped; selected again: cleared", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(async (url: unknown) => {
      const href = String(url);
      if (href.includes("/unfulfill")) return { ok: true, json: async () => ({ restored: [] }) } as unknown as Response;
      if (href.includes("/fulfill")) {
        return {
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError("Unexpected end of JSON input");
          },
        } as unknown as Response;
      }
      return {
        ok: false,
        status: 400,
        json: async () => ({ error: "Insufficient inventory", code: "INSUFFICIENT_STOCK" }),
      } as unknown as Response;
    });
    seed("processing", "processing", deduction());
    act(() => {
      useWorkbench.getState().addItem({ id: 777, name: "Manual Vial", currentQuantity: 9 } as unknown as ProductWithQuantity, 1);
    });
    renderDialog();
    await user.click(dialogComplete());
    expect(await screen.findByTestId("complete-order-stopped")).toHaveTextContent(STOPPED);

    // What the page does when this dialog is reopened: the facts re-read
    // (the fulfil leg went through, so the order now reads partly).
    const before = useWorkbench.getState().selectedExternalOrder;
    let restamped = false;
    act(() => {
      const { selectionSeq } = useWorkbench.getState();
      restamped = useWorkbench.getState().restampOrderFacts(selectionSeq, "ord-1", {
        status: "processing",
        nativeStatus: "processing",
        deduction: deduction({ state: "partly", reasons: ["owed"], takenUnits: 2 }),
      });
    });
    expect(restamped).toBe(true);
    expect(useWorkbench.getState().selectedExternalOrder).not.toBe(before);
    expect(screen.getByTestId("complete-order-stopped")).toHaveTextContent(STOPPED);
    expect(dialogComplete()).toBeDisabled();

    // Selected again: a fresh build, the terminal state ends (the oracle's rule).
    seed("processing", "processing", deduction());
    expect(screen.queryByTestId("complete-order-stopped")).toBeNull();
  });
});
