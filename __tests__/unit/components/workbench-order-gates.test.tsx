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
//   | fully deducted          | Complete disabled, "Already       | refuses, the same way                  |
//   |                         |   deducted for this order."       |                                        |
//   | unpaid                  | unchanged                         | acknowledgement UNPAID_ACK             |
//   | units deducted          | the cart's band, and a note on    | acknowledgement                        |
//   |   elsewhere             |   the product's store-order row   |                                        |
//   | deduction unknown       | the cart's band                   | acknowledgement                        |
//
// The order's acknowledgements are their own block, with their own counter and
// their own gate on Complete, rendered even with zero skipped lines; they reset
// on open; and `handleComplete` refuses past the disabled action. An older
// selection with none of the fields changes nothing. The request bodies do not
// change (I1): an acknowledged order posts exactly what a clean one posts.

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
jest.mock("@/components/workbench/complete-order-dialog", () => {
  const actual = jest.requireActual("@/components/workbench/complete-order-dialog");
  return {
    ...actual,
    CompleteOrderDialog: (props: Record<string, unknown>) => {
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

// ---------------------------------------------------------------------------
// Copy (plan M3-4, verbatim)
// ---------------------------------------------------------------------------

const ALREADY_DEDUCTED = "Already deducted for this order.";
const ELSEWHERE_ACK =
  "Some of this order was already deducted outside its order lines (a manual cart, Adjust, or a hand-added line).";
const ELSEWHERE_BAND =
  "Some of this order was already deducted outside its order lines (a manual cart, Adjust, or a hand-added line). Check the box before packing.";
const UNKNOWN_ACK = "Couldn't check what was already deducted for this order.";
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
  elsewhereUnits: 0,
  elsewhereByProduct: {},
  untrackedLines: 0,
  ...over,
});
const ELSEWHERE = deduction({ state: "partly", reasons: ["owed"], takenUnits: 1, elsewhereUnits: 1, elsewhereByProduct: { 501: 1 } });
const FULL = deduction({ state: "full", takenUnits: 3 });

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
    ["internal cancelled", "cancelled", "on-hold"],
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
  it("the page: Complete disabled, 'Already deducted for this order.'", () => {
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

describe("M3-4 (G1-8) — units deducted elsewhere: the band, the row note and the acknowledgement", () => {
  it("the page: the band in the cart and the note on the product's store-order row only", () => {
    seed("processing", "processing", ELSEWHERE);
    renderPage();
    expect(screen.getByTestId("order-deduction-band")).toHaveTextContent(ELSEWHERE_BAND);
    expect(screen.getAllByText("1 already deducted for this order elsewhere")).toHaveLength(1);
    // The note sits on product 501's row (Widget 10mg), and only there.
    const row = screen.getByText("1 already deducted for this order elsewhere").closest("div.rounded-xl") as HTMLElement;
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
    expect(screen.getAllByText("1 already deducted for this order elsewhere")).toHaveLength(1);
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

describe("M3-4 (G1-3) — the deduction could not be checked: the band and the acknowledgement", () => {
  it("the page: the band, no row notes, Complete live", () => {
    seed("processing", "processing", UNKNOWN_DEDUCTION("read-failed"));
    renderPage();
    expect(screen.getByTestId("order-deduction-band")).toHaveTextContent(UNKNOWN_ACK);
    expect(screen.queryByText(/already deducted for this order elsewhere/)).toBeNull();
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
