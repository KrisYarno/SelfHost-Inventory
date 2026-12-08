/** @jest-environment jsdom */
/**
 * THE ADJUST DIALOG (reconciliation Part 2, pack § P2-B3-1R, R-b.2; the suite
 * REWRITTEN under the new labels, R-b pins).
 *
 * Phone first: it opens on Remove; one order number field under the `order`
 * chip; one optional Note; a sticky footer that says what the tap will do; the
 * blockers say why it can't; and the hosts mount it PER OPEN, so every open is
 * an empty draft. Pinned here, against a host shaped like the pages (rendered
 * only while open for a product; the product nulled on close):
 *
 *   - the defaults, the stock chip, the quantity field;
 *   - hide, don't clear (the body reads the capture only under Remove + order);
 *   - the body per path, and never an implicit pick;
 *   - the blockers, and dismissal (a non-empty draft survives Escape and a tap
 *     outside; Cancel and the X discard; a failed save keeps the draft);
 *   - the FR4 latch, re-expressed one-for-one (§ P2-B3-1R R-b pins);
 *   - the rejected pick's recovery; the footer; each toast byte for byte.
 *
 * The order field's own behaviour is pinned in `order-number-field.test.tsx`;
 * here its search answers on cue through the mocked hook.
 *
 * § P2-B3-2 (C2-6) — the COUNT, the switch's third button: last section below.
 * The version read (`/locations`) answers through its own branch of the fetch
 * mock, ahead of the product branch. Its FR1 pins (row 128: the offline read,
 * the field gate, the two new 409 notices) and its FR2 pins (row 130: the 409
 * notice kept until the count is edited, the draft it keeps open, the version
 * read that never retries on its own) close that section.
 *
 * The undo-fulfilment plan's U-8 — the Note nudge ("Is {n} the order
 * number?") under Remove + Order with an empty order field — is the very last
 * section.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider, focusManager, onlineManager } from "@tanstack/react-query";
import * as React from "react";

jest.mock("@/hooks/use-csrf", () => ({
  useCSRF: () => ({ token: "t", isLoading: false, error: null, refreshToken: async () => {} }),
  withCSRFHeaders: (h: HeadersInit) => h,
}));

const mockLocation: { selectedLocationId: number | null; locations: Array<{ id: number; name: string }> } = {
  selectedLocationId: 2,
  locations: [{ id: 2, name: "Office" }],
};
jest.mock("@/contexts/location-context", () => ({
  useLocation: () => mockLocation,
}));

const useOrderSearchMock = jest.fn();
jest.mock("@/hooks/use-order-search", () => ({
  useOrderSearch: (q: string, opts?: unknown) => useOrderSearchMock(q, opts),
}));

const toastPlain = jest.fn();
const toastSuccess = jest.fn();
const toastWarning = jest.fn();
const toastError = jest.fn();
jest.mock("sonner", () => ({
  toast: Object.assign((...a: unknown[]) => toastPlain(...a), {
    success: (...a: unknown[]) => toastSuccess(...a),
    warning: (...a: unknown[]) => toastWarning(...a),
    error: (...a: unknown[]) => toastError(...a),
    message: jest.fn(),
  }),
}));

import { QuickAdjustDialog } from "@/components/inventory/quick-adjust-dialog";
import { queryClient as appQueryClient } from "@/lib/query-client";
import { SELECTED_ORDER_REJECTED_SENTENCE } from "@/lib/orders/order-capture-sentences";
import type { DialogProduct } from "@/types/inventory";

type User = ReturnType<typeof userEvent.setup>;

const PRODUCT_A = { id: 42, name: "AOD 2mg" };
const PRODUCT_B = { id: 43, name: "BPC 5mg" };
const THIS_YEAR = new Date().getFullYear();

const ORDER_2044 = {
  id: "ord-2",
  orderNumber: "2044",
  platform: "woocommerce",
  internalStatus: "PROCESSING",
  externalCreatedAt: `${THIS_YEAR}-08-19T12:00:00.000Z`,
  itemCount: 4,
  store: "North Shop",
  thisProduct: { orderedUnits: 3, uncheckedLines: 0 },
};

/** What the stock read answers (per product id), or a failure. */
let stockAnswer: number | "error";
/**
 * What the Count's version read (`/locations`, § P2-B3-2 C2-5) answers for
 * Office (2): its row, the location absent from the answer, or a failure.
 */
let versionAnswer: { quantity: number; version: number } | "absent" | "error";
/** What the adjust route answers on the next submit. */
let adjustAnswer: { status: number; body: Record<string, unknown> };
/** The order search's rows (the mocked hook filters them by "contains"). */
let searchOrders: Array<typeof ORDER_2044>;
let fetchMock: jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  // The receiving prompt shows once per session; every test is a new session.
  window.sessionStorage.clear();
  mockLocation.selectedLocationId = 2;
  mockLocation.locations = [{ id: 2, name: "Office" }];
  stockAnswer = 40;
  versionAnswer = { quantity: 40, version: 7 };
  searchOrders = [ORDER_2044];
  useOrderSearchMock.mockImplementation((q: string) => {
    if (q === "") return { status: "pending", data: undefined, error: null };
    const orders = searchOrders.filter((o) => o.orderNumber.includes(q));
    return {
      status: "success",
      data: { orders, moreCount: 0, exactCount: orders.filter((o) => o.orderNumber === q).length },
      error: null,
    };
  });
  adjustAnswer = {
    status: 200,
    body: { success: true, log: { id: 1, orderRecordId: null }, newVersion: 2, batchId: "b-1" },
  };
  fetchMock = jest.fn(async (url: RequestInfo | URL) => {
    // § P2-B3-2: the Count's version read, AHEAD of the product branch (whose
    // `includes` would otherwise swallow it).
    const versionRead = /^\/api\/inventory\/product\/(\d+)\/locations$/.exec(String(url));
    if (versionRead) {
      if (versionAnswer === "error") return { ok: false, status: 500, json: async () => ({}) } as unknown as Response;
      const locations =
        versionAnswer === "absent" ? [] : [{ locationId: 2, locationName: "Office", ...versionAnswer }];
      const body = { productId: Number(versionRead[1]), productName: "AOD 2mg", locations };
      return { ok: true, status: 200, json: async () => body } as unknown as Response;
    }
    if (String(url).includes("/api/inventory/product/")) {
      if (stockAnswer === "error") return { ok: false, status: 500, json: async () => ({}) } as unknown as Response;
      return { ok: true, json: async () => ({ currentQuantity: stockAnswer }) } as unknown as Response;
    }
    return {
      ok: adjustAnswer.status < 400,
      status: adjustAnswer.status,
      json: async () => adjustAnswer.body,
    } as unknown as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

/**
 * The pages' shape (§ P2-B3-1R R-b.2 / M-a.3): the dialog is rendered ONLY
 * while it is open for a product, and the product is nulled when it closes.
 */
function PerOpenHost({
  onOpenChange,
  onSuccess,
  children,
}: {
  onOpenChange?: (open: boolean) => void;
  onSuccess?: () => void;
  children?: React.ReactNode;
}) {
  const [product, setProduct] = React.useState<DialogProduct | null>({ ...PRODUCT_A });
  const [open, setOpen] = React.useState(true);
  const openFor = (next: DialogProduct) => {
    setProduct({ ...next });
    setOpen(true);
  };
  return (
    <>
      <button type="button" onClick={() => openFor(PRODUCT_A)}>Adjust A</button>
      <button type="button" onClick={() => openFor(PRODUCT_B)}>Adjust B</button>
      <button type="button">Beside the dialog</button>
      {product && open && (
        <QuickAdjustDialog
          open={open}
          onOpenChange={(next) => {
            onOpenChange?.(next);
            setOpen(next);
            if (!next) setProduct(null);
          }}
          product={product}
          onSuccess={onSuccess ?? (() => {})}
        />
      )}
      {children}
    </>
  );
}

function renderHost(props: { onOpenChange?: (open: boolean) => void; onSuccess?: () => void } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <PerOpenHost {...props} />
    </QueryClientProvider>,
  );
  return client;
}

const dialog = () => screen.getByRole("dialog");
const stockChip = () => screen.getByTestId("adjust-stock");
const quantityField = () => screen.getByLabelText(/^Units to (remove|add)$/);
const chipGroup = () => within(screen.getByRole("radiogroup", { name: "What was this for?" }));
const tapChip = (user: User, name: string) => user.click(chipGroup().getByRole("radio", { name }));
const tapDirection = (user: User, name: "Remove" | "Add") => user.click(screen.getByRole("button", { name }));
const orderField = () => screen.getByRole("textbox", { name: "Order number" });
const noteField = () => screen.getByLabelText("Note (optional)");
const footer = () => screen.getByTestId("adjust-footer");
const actionButton = () => within(footer()).getAllByRole("button")[1];
const cancelButton = () => within(footer()).getByRole("button", { name: "Cancel" });
const summary = () => screen.getByTestId("adjust-summary").textContent;
const orderLine = () => screen.queryByTestId("adjust-order-line")?.textContent ?? null;
const message = () => screen.queryByTestId("adjust-message")?.textContent ?? null;
const adjustCalls = () => fetchMock.mock.calls.filter((c) => String(c[0]) === "/api/inventory/adjust");
const bodyOf = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string) as Record<string, unknown>;

async function stockReady(text = "40 units") {
  await waitFor(() => expect(stockChip()).toHaveTextContent(text));
}

/** The host, the stock read, and a quantity of 3 (on the default Remove). */
async function ready(user: User, props: Parameters<typeof renderHost>[0] = {}) {
  renderHost(props);
  await stockReady();
  await user.type(quantityField(), "3");
}

/** The `order` chip, and the field it brings. */
async function intoOrder(user: User) {
  await tapChip(user, "Order");
  await waitFor(() => expect(orderField()).toBeInTheDocument());
}

/** Type into the order field and wait for its answer to settle. */
async function typeOrder(user: User, text: string) {
  await user.type(orderField(), text);
  await waitFor(() => expect(screen.getByTestId("order-number-status")).not.toHaveTextContent("Checking…"));
}

async function pickOrder(user: User) {
  await typeOrder(user, "2044");
  await user.click(screen.getByRole("button", { name: "Use this order" }));
  expect(screen.getByTestId("order-number-picked")).toBeInTheDocument();
}

/** Tap the action, wait for the POST, and hand back the body it carried. */
async function submit(user: User): Promise<Record<string, unknown>> {
  const before = adjustCalls().length;
  await user.click(actionButton());
  await waitFor(() => expect(adjustCalls().length).toBe(before + 1));
  return bodyOf(adjustCalls()[before]);
}

/**
 * Holds the NEXT adjust POST until the returned release is called; it then
 * answers with `adjustAnswer`. Every other request answers as usual.
 */
function holdNextAdjust(): () => void {
  const answer = fetchMock.getMockImplementation() as (url: RequestInfo | URL, init?: RequestInit) => unknown;
  let release: () => void = () => {
    throw new Error("no adjust request was held");
  };
  let holding = true;
  fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
    if (holding && String(url) === "/api/inventory/adjust") {
      holding = false;
      return new Promise((resolve) => {
        release = () =>
          resolve({
            ok: adjustAnswer.status < 400,
            status: adjustAnswer.status,
            json: async () => adjustAnswer.body,
          } as unknown as Response);
      });
    }
    return answer(url, init);
  });
  return () => release();
}

// ===========================================================================
// THE DEFAULTS
// ===========================================================================

describe("it opens on Remove", () => {
  it("the title, no description, Remove selected, the remove label, and the chip", async () => {
    renderHost();
    await stockReady();

    expect(within(dialog()).getByRole("heading", { name: "Adjust stock" })).toBeInTheDocument();
    expect(dialog()).not.toHaveAttribute("aria-describedby");
    expect(screen.getByRole("button", { name: "Remove" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Add" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Remove" })).toHaveClass("min-h-[44px]");
    expect(screen.getByRole("button", { name: "Add" })).toHaveClass("min-h-[44px]");
    expect(quantityField()).toHaveAccessibleName("Units to remove");
    expect(chipGroup().getAllByRole("radio")).toHaveLength(3);
    for (const radio of chipGroup().getAllByRole("radio")) expect(radio).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByText(/receiving a shipment\?/i)).toBeNull();
    // The Reason is gone; the Note is optional.
    expect(screen.queryByLabelText(/reason/i)).toBeNull();
    expect(noteField()).toBeInTheDocument();
  });

  it("the content caps at 85dvh (tailwind-merge drops the base 85vh); the footer carries the sticky classes exactly", async () => {
    renderHost();
    await stockReady();
    expect(dialog()).toHaveClass("max-h-[85dvh]");
    expect(dialog().className).not.toContain("max-h-[85vh]");
    expect(footer().className).toBe(
      "sticky bottom-0 -mx-4 px-4 sm:-mx-6 sm:px-6 -mb-4 pb-4 sm:-mb-6 sm:pb-6 bg-background border-t pt-3",
    );
  });

  it("the chip's row layout shows the hint for the selected option only", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    await stockReady();
    expect(screen.queryByTestId("intent-chip-hint")).toBeNull();
    expect(screen.queryByText("Went out against a customer order")).toBeNull();
    await tapChip(user, "Damage / loss");
    expect(screen.getByTestId("intent-chip-hint").textContent).toBe(
      "Damaged, expired or otherwise lost — counts as shrinkage",
    );
    expect(screen.queryByText("Not classified — recorded as-is")).toBeNull();
  });
});

// ===========================================================================
// THE STOCK CHIP AND THE PREVIEW
// ===========================================================================

describe("the stock chip", () => {
  it("`Reading stock…` until the read answers, then `{n} units` (the per-location read, never a passed-in total)", async () => {
    let resolveQty!: (v: unknown) => void;
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      if (String(url).includes("/api/inventory/product/")) return new Promise((r) => (resolveQty = r));
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
    renderHost();
    expect(stockChip()).toHaveTextContent("Reading stock…");
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/inventory/product/42?locationId=2&limit=1");
    resolveQty({ ok: true, json: async () => ({ currentQuantity: 7 }) });
    await stockReady("7 units");
  });

  it("`1 unit` for one", async () => {
    stockAnswer = 1;
    renderHost();
    await stockReady("1 unit");
    expect(stockChip().textContent).not.toContain("1 units");
  });

  it("a failed read says it will be checked on save, and never reads as 0", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    stockAnswer = "error";
    renderHost();
    await waitFor(() =>
      expect(stockChip()).toHaveTextContent(
        "Couldn't read current stock — it will be checked when you save.",
      ),
    );
    await user.type(quantityField(), "50");
    // Unknown stock blocks nothing and computes nothing: the server decides.
    expect(screen.queryByTestId("quantity-preview")).toBeNull();
    expect(message()).toBeNull();
    expect(actionButton()).toBeEnabled();
  });

  it("no location: `No location selected.`, and the blocker says how to fix it", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    mockLocation.selectedLocationId = null;
    renderHost();
    expect(stockChip()).toHaveTextContent("No location selected.");
    await user.type(quantityField(), "3");
    expect(message()).toBe("Close this and choose a location first.");
    expect(actionButton()).toBeDisabled();
    expect(summary()).toBe("Remove 3 units of AOD 2mg");
    // No location, no stock read.
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/inventory/product/"))).toBe(false);
  });

  it("the preview: `After this, {location} will have {n} unit(s).` only with known stock and a quantity", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    await stockReady();
    expect(screen.queryByTestId("quantity-preview")).toBeNull();

    await user.type(quantityField(), "3");
    expect(screen.getByTestId("quantity-preview").textContent).toBe("After this, Office will have 37 units.");

    await tapDirection(user, "Add");
    expect(screen.getByTestId("quantity-preview").textContent).toBe("After this, Office will have 43 units.");

    await user.clear(quantityField());
    await user.type(quantityField(), "0");
    expect(screen.queryByTestId("quantity-preview")).toBeNull();
  });

  it("the preview says `1 unit` for one", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    stockAnswer = 4;
    renderHost();
    await stockReady("4 units");
    await user.type(quantityField(), "3");
    expect(screen.getByTestId("quantity-preview").textContent).toBe("After this, Office will have 1 unit.");
  });
});

// ===========================================================================
// THE QUANTITY FIELD
// ===========================================================================

describe("the quantity field", () => {
  it("is a numeric text field of at most 6 characters", async () => {
    renderHost();
    expect(quantityField()).toHaveAttribute("type", "text");
    expect(quantityField()).toHaveAttribute("inputmode", "numeric");
    expect(quantityField()).toHaveAttribute("maxlength", "6");
  });

  it("REFUSES a non-digit keystroke (value unchanged) and says `Whole units only.` until blur", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    await user.type(quantityField(), "3");
    await user.type(quantityField(), ".");
    expect(quantityField()).toHaveValue("3");
    const refusal = screen.getByTestId("quantity-refused");
    expect(refusal.textContent).toBe("Whole units only.");
    expect(refusal).toHaveAttribute("role", "status");

    // It persists through a later valid keystroke...
    await user.type(quantityField(), "4");
    expect(quantityField()).toHaveValue("34");
    expect(screen.getByTestId("quantity-refused")).toBeInTheDocument();

    // ...until blur.
    fireEvent.blur(quantityField());
    expect(screen.queryByTestId("quantity-refused")).toBeNull();
  });

  it("the message also goes when the field is emptied", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    await user.type(quantityField(), "3a");
    expect(quantityField()).toHaveValue("3");
    expect(screen.getByTestId("quantity-refused")).toBeInTheDocument();
    await user.type(quantityField(), "{Backspace}");
    expect(quantityField()).toHaveValue("");
    expect(screen.queryByTestId("quantity-refused")).toBeNull();
  });

  it.each([["-"], ["e"], ["1.5"], ["2,5"]])("a paste of %j is refused whole", async (pasted) => {
    renderHost();
    fireEvent.change(quantityField(), { target: { value: pasted } });
    expect(quantityField()).toHaveValue("");
    expect(screen.getByTestId("quantity-refused")).toBeInTheDocument();
  });

  it("leading zeros are stripped as typed; a lone 0 stays and blocks", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    await stockReady();
    await user.type(quantityField(), "007");
    expect(quantityField()).toHaveValue("7");
    await user.clear(quantityField());
    await user.type(quantityField(), "0");
    expect(quantityField()).toHaveValue("0");
    expect(message()).toBe("Enter how many units.");
    expect(actionButton()).toBeDisabled();
  });

  it("− on blank does nothing; + on blank gives 1; − steps down to 1 and no further; both are 44 px", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    const minus = screen.getByRole("button", { name: "Decrease quantity" });
    const plus = screen.getByRole("button", { name: "Increase quantity" });
    expect(minus).toHaveClass("h-11", "w-11");
    expect(plus).toHaveClass("h-11", "w-11");

    fireEvent.click(minus);
    expect(quantityField()).toHaveValue("");
    await user.click(plus);
    expect(quantityField()).toHaveValue("1");
    await user.click(plus);
    await user.click(plus);
    expect(quantityField()).toHaveValue("3");
    await user.click(minus);
    await user.click(minus);
    expect(quantityField()).toHaveValue("1");
    fireEvent.click(minus);
    expect(quantityField()).toHaveValue("1");
  });

  it("the label follows the direction", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    expect(quantityField()).toHaveAccessibleName("Units to remove");
    await tapDirection(user, "Add");
    expect(quantityField()).toHaveAccessibleName("Units to add");
  });
});

// ===========================================================================
// WHAT SHOWS WHERE — and HIDE, DON'T CLEAR (R107-OC-16 / G1-13, R108-OC-6)
// ===========================================================================

describe("what shows where", () => {
  it("the chip only on Remove; the order field only on Remove + Order; the receiving prompt only on Add", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    expect(screen.queryByRole("textbox", { name: "Order number" })).toBeNull();

    await tapChip(user, "Damage / loss");
    expect(screen.queryByRole("textbox", { name: "Order number" })).toBeNull();
    await tapChip(user, "Other");
    expect(screen.queryByRole("textbox", { name: "Order number" })).toBeNull();
    await intoOrder(user);

    await tapDirection(user, "Add");
    expect(screen.queryByRole("radiogroup", { name: "What was this for?" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Order number" })).toBeNull();
    expect(screen.getByText(/receiving a shipment\?/i)).toBeInTheDocument();
  });

  it("with an empty order field, the helper says a number not in the app is still saved", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    expect(screen.getByTestId("order-number-helper").textContent).toBe(
      "If the order isn't in the app yet, type its number anyway — it's saved so an admin can link it later.",
    );
  });
});

describe("hide, don't clear", () => {
  it("Remove → Add → Remove keeps the typed number; the Add body carries no identity and no intent", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await typeOrder(user, "9999");

    await tapDirection(user, "Add");
    await tapDirection(user, "Remove");
    expect(orderField()).toHaveValue("9999");
    expect(chipGroup().getByRole("radio", { name: "Order" })).toHaveAttribute("aria-checked", "true");

    await tapDirection(user, "Add");
    const body = await submit(user);
    expect(body).toMatchObject({ productId: 42, locationId: 2, delta: 3 });
    expect("intent" in body).toBe(false);
    expect("orderReference" in body).toBe(false);
    expect("selectedExternalOrderId" in body).toBe(false);
  });

  it("a PICK survives Remove → Add → Remove, and Order → Damage → Order", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await pickOrder(user);

    await tapDirection(user, "Add");
    await tapDirection(user, "Remove");
    expect(screen.getByTestId("order-number-picked")).toHaveTextContent("Order 2044 · North Shop");

    await tapChip(user, "Damage / loss");
    expect(screen.queryByTestId("order-number-picked")).toBeNull();
    await tapChip(user, "Order");
    expect(screen.getByTestId("order-number-picked")).toHaveTextContent("Order 2044 · North Shop");
  });

  it("Order → Other: the hidden number is not sent; the body says `other` only", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await typeOrder(user, "9999");
    await tapChip(user, "Other");

    const body = await submit(user);
    expect(body).toMatchObject({ delta: -3, intent: "other" });
    expect("orderReference" in body).toBe(false);
    expect("selectedExternalOrderId" in body).toBe(false);
  });

  it("Order → Damage after a pick: the hidden pick is not sent", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await pickOrder(user);
    await tapChip(user, "Damage / loss");

    const body = await submit(user);
    expect(body.intent).toBe("damage-loss");
    expect("orderReference" in body).toBe(false);
    expect("selectedExternalOrderId" in body).toBe(false);
  });

  it("ill-shaped text, then Add: the action is ENABLED and the body carries no identity (R108-OC-6)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await user.type(orderField(), "20a4");
    expect(actionButton()).toBeDisabled();

    await tapDirection(user, "Add");
    expect(message()).toBeNull();
    expect(actionButton()).toBeEnabled();
    const body = await submit(user);
    expect(body).toMatchObject({ delta: 3 });
    expect("orderReference" in body).toBe(false);
    expect("selectedExternalOrderId" in body).toBe(false);
    expect("intent" in body).toBe(false);
  });

  it("ill-shaped text, then damage-loss: the action is ENABLED and the body carries no identity (R108-OC-6)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await user.type(orderField(), "20a4");
    expect(actionButton()).toBeDisabled();

    await tapChip(user, "Damage / loss");
    expect(message()).toBeNull();
    expect(actionButton()).toBeEnabled();
    const body = await submit(user);
    expect(body).toMatchObject({ delta: -3, intent: "damage-loss" });
    expect("orderReference" in body).toBe(false);
    expect("selectedExternalOrderId" in body).toBe(false);
  });
});

// ===========================================================================
// THE BODY
// ===========================================================================

describe("the body", () => {
  it("a PICKED order sends its id only — no `orderReference`, though the field held the number", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await pickOrder(user);

    const body = await submit(user);
    expect(body).toMatchObject({ productId: 42, locationId: 2, delta: -3, intent: "order" });
    expect(body.selectedExternalOrderId).toBe("ord-2");
    expect("orderReference" in body).toBe(false);
  });

  it("a FOUND but untapped exact match sends `orderReference` and no id (seeing is not picking)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await typeOrder(user, "2044");
    expect(screen.getByRole("button", { name: "Use this order" })).toBeInTheDocument();

    const body = await submit(user);
    expect(body.orderReference).toBe("2044");
    expect("selectedExternalOrderId" in body).toBe(false);
  });

  it("no implicit pick on blur, Tab or Enter, or for a single result", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await typeOrder(user, "2044");
    // One result, found: still not a pick.
    await user.keyboard("{Enter}");
    await user.tab();
    fireEvent.blur(orderField());
    expect(screen.queryByTestId("order-number-picked")).toBeNull();
    // Enter in the field sent nothing.
    expect(adjustCalls()).toHaveLength(0);

    const body = await submit(user);
    expect(body.orderReference).toBe("2044");
    expect("selectedExternalOrderId" in body).toBe(false);
  });

  it("a number not in the app is sent as typed — normalised in view (`# 99 99` → `9999`)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await user.type(orderField(), "# 99 99");
    expect(orderField()).toHaveValue("9999");

    const body = await submit(user);
    expect(body.orderReference).toBe("9999");
    expect("selectedExternalOrderId" in body).toBe(false);
  });

  it("`order` with nothing typed sends the intent and no identity keys", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    const body = await submit(user);
    expect(body.intent).toBe("order");
    expect("orderReference" in body).toBe(false);
    expect("selectedExternalOrderId" in body).toBe(false);
  });

  it("an untapped chip sends NO intent; `reason` is never sent; the Note rides as `notes`", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await user.type(noteField(), "  box was crushed  ");

    const body = await submit(user);
    expect(body).toEqual({ productId: 42, locationId: 2, delta: -3, notes: "box was crushed" });
    expect("reason" in body).toBe(false);
    expect("intent" in body).toBe(false);
  });

  it("a whitespace-only Note is not sent", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await user.type(noteField(), "   ");
    const body = await submit(user);
    expect("notes" in body).toBe(false);
  });

  it("the Note: `Note (optional)`, 2000 characters, its placeholder and `Seen by admins and by you.`", async () => {
    renderHost();
    expect(noteField().tagName).toBe("TEXTAREA");
    expect(noteField()).toHaveAttribute("maxlength", "2000");
    expect(noteField()).toHaveAttribute("placeholder", "Anything someone reviewing this should know");
    expect(noteField()).toHaveAccessibleDescription("Seen by admins and by you.");
  });
});

// ===========================================================================
// THE BLOCKERS
// ===========================================================================

describe("the blockers", () => {
  it("an empty quantity: `Enter how many units.` and the action is dead", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    await stockReady();
    expect(message()).toBe("Enter how many units.");
    expect(actionButton()).toBeDisabled();
    await user.click(actionButton());
    expect(adjustCalls()).toHaveLength(0);
  });

  it("Remove beyond KNOWN stock: `You can't remove more than the {n} unit(s) on record at {location}.`", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    await stockReady();
    await user.type(quantityField(), "41");
    expect(message()).toBe("You can't remove more than the 40 units on record at Office.");
    expect(actionButton()).toBeDisabled();

    // The same quantity as an Add is fine.
    await tapDirection(user, "Add");
    expect(message()).toBeNull();
    expect(actionButton()).toBeEnabled();
  });

  it("`1 unit` in the stock blocker", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    stockAnswer = 1;
    renderHost();
    await stockReady("1 unit");
    await user.type(quantityField(), "2");
    expect(message()).toBe("You can't remove more than the 1 unit on record at Office.");
  });

  it("ill-shaped order text with nothing picked blocks until it is fixed, or cleared in one tap", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await user.type(orderField(), "20a4");

    expect(message()).toBe("Order number: 1–20 digits only — fix it or clear it.");
    expect(screen.getByTestId("order-number-shape").textContent).toBe("Order numbers are 1–20 digits.");
    expect(actionButton()).toBeDisabled();
    await user.click(actionButton());
    expect(adjustCalls()).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(orderField()).toHaveValue("");
    expect(message()).toBeNull();
    expect(actionButton()).toBeEnabled();
  });

  it("more than twenty digits fails the same bar", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await user.type(orderField(), "1".repeat(21));
    expect(message()).toBe("Order number: 1–20 digits only — fix it or clear it.");
    expect(actionButton()).toBeDisabled();
  });

  it("a PICKED order never blocks on the shape, even when its number is not digits", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    searchOrders = [{ ...ORDER_2044, id: "ord-wc", orderNumber: "WC-2044" }];
    await ready(user);
    await intoOrder(user);
    await typeOrder(user, "2044");
    await user.click(screen.getByTestId("order-number-row-ord-wc"));
    expect(message()).toBeNull();
    expect(actionButton()).toBeEnabled();
    const body = await submit(user);
    expect(body.selectedExternalOrderId).toBe("ord-wc");
  });

  it("only the FIRST blocker is shown", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    mockLocation.selectedLocationId = null;
    renderHost();
    expect(message()).toBe("Close this and choose a location first.");
    await user.type(quantityField(), "3");
    expect(message()).toBe("Close this and choose a location first.");
    expect(screen.getAllByTestId("adjust-message")).toHaveLength(1);
  });
});

// ===========================================================================
// DISMISSAL (the idle arms; FR4's `:647-656` SPLIT)
// ===========================================================================

describe("dismissal while idle", () => {
  async function readyEmpty(onOpenChange: jest.Mock) {
    renderHost({ onOpenChange });
    await stockReady();
  }

  const ESCAPE = (user: User) => user.keyboard("{Escape}");
  // Outside the modal, so the accessibility tree hides it.
  const OUTSIDE = (user: User) =>
    user.click(screen.getByRole("button", { name: "Beside the dialog", hidden: true }));

  it.each([
    ["Escape", ESCAPE],
    ["a click outside", OUTSIDE],
  ])("%s closes an EMPTY draft", async (_how, dismiss) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    await readyEmpty(onOpenChange);

    await dismiss(user);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onOpenChange.mock.calls).toEqual([[false]]);
  });

  const DRAFTS: Array<[string, (user: User) => Promise<void>]> = [
    ["a quantity", async (user) => user.type(quantityField(), "3")],
    ["a chip", async (user) => tapChip(user, "Other")],
    ["a note", async (user) => user.type(noteField(), "x")],
    [
      "order text",
      async (user) => {
        await intoOrder(user);
        await user.type(orderField(), "9");
        await tapChip(user, "Other");
      },
    ],
  ];

  for (const [how, dismiss] of [
    ["Escape", ESCAPE],
    ["a click outside", OUTSIDE],
  ] as const) {
    it.each(DRAFTS)(`${how} does NOT close a draft with %s`, async (_label, fill) => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const onOpenChange = jest.fn();
      await readyEmpty(onOpenChange);
      await fill(user);

      await dismiss(user);
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
  }

  it("Escape does NOT close a draft holding only a pick", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    await readyEmpty(onOpenChange);
    await intoOrder(user);
    await pickOrder(user);
    await ESCAPE(user);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("order-number-picked")).toBeInTheDocument();
  });

  it.each([
    ["the X", (user: User) => user.click(screen.getByRole("button", { name: "Close" }))],
    ["Cancel", (user: User) => user.click(cancelButton())],
  ])("%s closes an idle NON-EMPTY draft and discards it (the next open is empty)", async (_how, dismiss) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    await readyEmpty(onOpenChange);
    await user.type(quantityField(), "3");
    await intoOrder(user);
    await user.type(orderField(), "9999");
    await user.type(noteField(), "n");

    await dismiss(user);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    expect(adjustCalls()).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Adjust A" }));
    await stockReady();
    expect(quantityField()).toHaveValue("");
    expect(noteField()).toHaveValue("");
    expect(screen.queryByRole("textbox", { name: "Order number" })).toBeNull();
  });

  it("a FAILED save keeps the dialog open with the draft", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    adjustAnswer = { status: 500, body: { error: "Something broke" } };
    await readyEmpty(onOpenChange);
    await user.type(quantityField(), "3");
    await intoOrder(user);
    await typeOrder(user, "9999");
    await user.type(noteField(), "kept");

    await submit(user);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Something broke"));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(quantityField()).toHaveValue("3");
    expect(orderField()).toHaveValue("9999");
    expect(noteField()).toHaveValue("kept");
  });
});

// ===========================================================================
// A SAVE IN FLIGHT CANNOT BE DISMISSED (B3-1 FR3/FR4 — `:586-731`,
// re-expressed one-for-one through the shared latch, § P2-B3-1R M-a.1).
// ===========================================================================

describe("a save in flight cannot be dismissed", () => {
  async function readyGuarded(user: User, onOpenChange: jest.Mock) {
    renderHost({ onOpenChange });
    await stockReady();
    await user.type(quantityField(), "3");
  }

  const DISMISSALS: Array<[string, (user: User) => Promise<void>]> = [
    ["Escape", (user) => user.keyboard("{Escape}")],
    ["a click outside", (user) => user.click(screen.getByRole("button", { name: "Beside the dialog", hidden: true }))],
    ["the X", (user) => user.click(screen.getByRole("button", { name: "Close" }))],
    // Disabled while saving (the fieldset and its own prop); a click is dropped.
    ["Cancel", async () => void fireEvent.click(cancelButton())],
  ];

  it.each(DISMISSALS)("%s does not close it while the request is in flight; the answer does", async (_how, dismiss) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    await readyGuarded(user, onOpenChange);

    const release = holdNextAdjust();
    await user.click(actionButton());
    await waitFor(() => expect(actionButton()).toHaveTextContent("Removing 3 units…"));
    expect(cancelButton()).toBeDisabled();

    await dismiss(user);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(actionButton()).toHaveTextContent("Removing 3 units…");

    release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    expect(toastSuccess).toHaveBeenCalledWith("Removed 3 units of AOD 2mg at Office.");
  });

  it("while saving the WHOLE form is frozen, and the label reads `Removing 3 units…` / `Adding 3 units…`", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    await stockReady();
    await user.type(quantityField(), "3");
    await tapDirection(user, "Add");

    const release = holdNextAdjust();
    await user.click(actionButton());
    await waitFor(() => expect(actionButton()).toHaveTextContent("Adding 3 units…"));
    const fieldset = dialog().querySelector("fieldset");
    expect(fieldset).toHaveAttribute("disabled");
    expect(fieldset).toHaveClass("min-w-0");
    expect(quantityField()).toBeDisabled();
    expect(noteField()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove" })).toBeDisabled();
    expect(actionButton()).toBeDisabled();
    release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  // B3-1 FD3-1: the rendered state lags the request, so a guard that reads only
  // the render admits a dismissal (or a second tap) in the instant after the
  // tap. The latch's synchronous ref closes it. M-a's one-`act` form: the tap,
  // the not-yet-rendered label, and the dismissal in ONE act — the instant that
  // remains. (Escape is ALSO held by the non-empty-draft rule, so its arm stays
  // green without the latch; Cancel and the X are held by the latch alone.)
  const INSTANT_DISMISSALS: Array<[string, () => void]> = [
    ["Escape", () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })],
    ["Cancel", () => fireEvent.click(cancelButton())],
    ["the X", () => fireEvent.click(screen.getByRole("button", { name: "Close" }))],
  ];

  it.each(INSTANT_DISMISSALS)(
    "%s in the instant before \"Removing 3 units…\" renders does not close it (FD3-1)",
    async (_how, dismiss) => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const onOpenChange = jest.fn();
      await readyGuarded(user, onOpenChange);

      const release = holdNextAdjust();
      act(() => {
        fireEvent.click(actionButton());
        // The window is real: the request has started, the render has not caught up.
        expect(actionButton()).toHaveTextContent("Remove 3 units");
        dismiss();
      });
      expect(onOpenChange).not.toHaveBeenCalled();

      await waitFor(() => expect(adjustCalls()).toHaveLength(1));
      expect(onOpenChange).not.toHaveBeenCalled();
      release();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(onOpenChange.mock.calls).toEqual([[false]]);
      expect(adjustCalls()).toHaveLength(1);
    },
  );

  it("a second tap in that instant sends ONE request, never two (FD3-1)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    await readyGuarded(user, onOpenChange);

    const release = holdNextAdjust();
    act(() => {
      fireEvent.click(actionButton());
      expect(actionButton()).toHaveTextContent("Remove 3 units");
      fireEvent.click(actionButton());
    });

    await waitFor(() => expect(adjustCalls().length).toBeGreaterThanOrEqual(1));
    release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(adjustCalls()).toHaveLength(1);
  });

  // B3-1 FD4-1: the latch is released on a FAILED save too — otherwise one
  // 4xx/5xx would leave the dialog ignoring the action, Cancel, Escape and X.
  it("after a failed save the latch is released: the action sends again, Cancel closes (FD4-1)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    adjustAnswer = { status: 400, body: { error: "Insufficient stock. Available: 2, Requested: 3" } };
    await readyGuarded(user, onOpenChange);

    await user.click(actionButton());
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Insufficient stock. Available: 2, Requested: 3"));
    expect(adjustCalls()).toHaveLength(1);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await waitFor(() => expect(actionButton()).toBeEnabled());
    await user.click(actionButton());
    await waitFor(() => expect(adjustCalls()).toHaveLength(2));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(2));

    await waitFor(() => expect(cancelButton()).toBeEnabled());
    await user.click(cancelButton());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onOpenChange.mock.calls).toEqual([[false]]);
  });
});

// ===========================================================================
// MOUNTED PER OPEN — FR3's same-product keep (`:382` / `:396`) INVERTED, and
// FR2/FR3's product-swap pins re-expressed against the hosts' contract.
// ===========================================================================

describe("every open is a fresh draft", () => {
  async function cancelAndOpen(user: User, which: "Adjust A" | "Adjust B") {
    await user.click(cancelButton());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: which }));
    await stockReady();
  }

  it("A → pick → Cancel → A again: the pick is GONE (inverted)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await pickOrder(user);

    await cancelAndOpen(user, "Adjust A");
    expect(screen.queryByTestId("order-number-picked")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Order number" })).toBeNull();

    await user.type(quantityField(), "3");
    await intoOrder(user);
    expect(orderField()).toHaveValue("");
    const body = await submit(user);
    expect(body).toMatchObject({ productId: 42, delta: -3, intent: "order" });
    expect("selectedExternalOrderId" in body).toBe(false);
    expect("orderReference" in body).toBe(false);
  });

  it("A → type a number → Cancel → A again: the number is GONE (inverted)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await typeOrder(user, "9999");

    await cancelAndOpen(user, "Adjust A");
    await user.type(quantityField(), "3");
    await intoOrder(user);
    expect(orderField()).toHaveValue("");
    const body = await submit(user);
    expect("orderReference" in body).toBe(false);
  });

  it.each([
    ["a pick", (user: User) => pickOrder(user)],
    ["a typed number", (user: User) => typeOrder(user, "9999")],
  ])("A → %s → Cancel → B: B's draft is empty and its body names no order", async (_label, enter) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await enter(user);

    await cancelAndOpen(user, "Adjust B");
    expect(screen.getByText("BPC 5mg")).toBeInTheDocument();
    expect(quantityField()).toHaveValue("");
    expect(screen.getByRole("button", { name: "Remove" })).toHaveAttribute("aria-pressed", "true");
    for (const radio of chipGroup().getAllByRole("radio")) expect(radio).toHaveAttribute("aria-checked", "false");

    await user.type(quantityField(), "3");
    await intoOrder(user);
    expect(orderField()).toHaveValue("");
    const body = await submit(user);
    expect(body).toMatchObject({ productId: 43, delta: -3, intent: "order" });
    expect("selectedExternalOrderId" in body).toBe(false);
    expect("orderReference" in body).toBe(false);
  });

  // FD1-1's probe, against the hosts' contract: a layout effect reads the
  // screen after EVERY commit, before any passive effect. No commit ever shows
  // product B beside A's capture, because B's dialog is a new mount.
  it.each([
    ["a pick", (user: User) => pickOrder(user)],
    ["a typed number", (user: User) => typeOrder(user, "9999")],
  ])("no COMMITTED render ever shows product B with A's capture (%s)", async (_label, enter) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const mismatches: string[] = [];
    function CommitProbe() {
      React.useLayoutEffect(() => {
        const showsB = document.body.textContent?.includes(PRODUCT_B.name) ?? false;
        const picked = document.querySelector('[data-testid="order-number-picked"]');
        const field = document.querySelector<HTMLInputElement>('input[placeholder="e.g. 20105"]');
        if (showsB && (picked !== null || (field !== null && field.value !== ""))) {
          mismatches.push(`picked=${picked?.textContent ?? "-"}; text=${field?.value ?? "-"}`);
        }
      });
      return null;
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <PerOpenHost>
          <CommitProbe />
        </PerOpenHost>
      </QueryClientProvider>,
    );
    await stockReady();
    await user.type(quantityField(), "3");
    await intoOrder(user);
    await enter(user);

    await cancelAndOpen(user, "Adjust B");
    await intoOrder(user);
    expect(mismatches).toEqual([]);
    expect(orderField()).toHaveValue("");
  });

  // FR3's Q/A window, against the hosts' contract: A's save settles, the
  // success closes (and so unmounts) the dialog, and B opens on a new mount.
  // Nothing queued by A's dialog can land in B's.
  it("A's save settling never reaches B: B opens empty and its body names no order", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await pickOrder(user);

    const releaseA = holdNextAdjust();
    await user.click(actionButton());
    await waitFor(() => expect(adjustCalls()).toHaveLength(1));
    releaseA();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(screen.getByRole("button", { name: "Adjust B" }));
    await stockReady();
    await user.type(quantityField(), "3");
    await intoOrder(user);
    expect(screen.queryByTestId("order-number-picked")).toBeNull();
    expect(orderField()).toHaveValue("");
    const body = await submit(user);
    expect(body).toMatchObject({ productId: 43, delta: -3 });
    expect("selectedExternalOrderId" in body).toBe(false);
    expect("orderReference" in body).toBe(false);
  });
});

// ===========================================================================
// THE REJECTED PICK (R-b.2)
// ===========================================================================

describe("the rejected pick", () => {
  const REJECTED = { status: 400, body: { error: SELECTED_ORDER_REJECTED_SENTENCE, code: "VALIDATION_ERROR" } };

  it("no toast; the pick becomes its number; a NON-blocking notice; the action stays enabled", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    adjustAnswer = REJECTED;
    await ready(user, { onOpenChange });
    await intoOrder(user);
    await pickOrder(user);

    await submit(user);
    // REV 116 (CR-OC-1): the retry RESOLVES the number, so the notice no longer
    // promises "without linking it" — it says when it links.
    await waitFor(() =>
      expect(message()).toBe(
        'That order can\'t be used anymore — tap "Remove 3 units" again to save the number; it links only if one order with that number is found.',
      ),
    );
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastPlain).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("order-number-picked")).toBeNull();
    expect(orderField()).toHaveValue("2044");
    expect(orderLine()).toBe("Order number to save: 2044");
    expect(screen.getByTestId("adjust-message")).toHaveClass("text-warning");
    expect(actionButton()).toBeEnabled();
  });

  it("a second tap sends the REFERENCE (no id)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = REJECTED;
    await ready(user);
    await intoOrder(user);
    await pickOrder(user);
    const first = await submit(user);
    expect(first.selectedExternalOrderId).toBe("ord-2");
    await waitFor(() => expect(message()).not.toBeNull());

    adjustAnswer = { status: 200, body: { success: true, log: { id: 1, orderRecordId: null }, batchId: "b-2" } };
    const second = await submit(user);
    expect(second.orderReference).toBe("2044");
    expect("selectedExternalOrderId" in second).toBe(false);
  });

  it("the notice is cleared by the next edit", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = REJECTED;
    await ready(user);
    await intoOrder(user);
    await pickOrder(user);
    await submit(user);
    await waitFor(() => expect(message()).not.toBeNull());

    await user.type(noteField(), "x");
    expect(message()).toBeNull();
  });

  it("an ill-shaped picked number becomes EMPTY text, and the notice says it saves without one", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    searchOrders = [{ ...ORDER_2044, id: "ord-wc", orderNumber: "WC-2044" }];
    adjustAnswer = REJECTED;
    await ready(user);
    await intoOrder(user);
    await typeOrder(user, "2044");
    await user.click(screen.getByTestId("order-number-row-ord-wc"));

    await submit(user);
    await waitFor(() =>
      expect(message()).toBe(
        'That order can\'t be used anymore — tap "Remove 3 units" again to save without an order number.',
      ),
    );
    expect(orderField()).toHaveValue("");
    expect(actionButton()).toBeEnabled();

    adjustAnswer = { status: 200, body: { success: true, log: { id: 1, orderRecordId: null }, batchId: "b-2" } };
    const second = await submit(user);
    expect("orderReference" in second).toBe(false);
    expect("selectedExternalOrderId" in second).toBe(false);
  });

  // REV 116 (CR-OC-4): the picked order vanished between the resolver's check
  // and the lock — a 409 `ORDER_GONE` — is the same fact, and gets the same
  // recovery (it used to be an error toast with the pick kept: three taps out).
  it("a 409 ORDER_GONE on a pick gets the SAME recovery: no toast, the number kept, the notice, the action enabled", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    adjustAnswer = {
      status: 409,
      body: { error: "order ord-2 no longer exists", code: "ORDER_GONE" },
    };
    await ready(user, { onOpenChange });
    await intoOrder(user);
    await pickOrder(user);

    const first = await submit(user);
    expect(first.selectedExternalOrderId).toBe("ord-2");
    await waitFor(() =>
      expect(message()).toBe(
        'That order can\'t be used anymore — tap "Remove 3 units" again to save the number; it links only if one order with that number is found.',
      ),
    );
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastPlain).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("order-number-picked")).toBeNull();
    expect(orderField()).toHaveValue("2044");
    expect(orderLine()).toBe("Order number to save: 2044");
    expect(actionButton()).toBeEnabled();

    // The next tap saves the NUMBER, with no id.
    adjustAnswer = { status: 200, body: { success: true, log: { id: 1, orderRecordId: null }, batchId: "b-2" } };
    const second = await submit(user);
    expect(second.orderReference).toBe("2044");
    expect("selectedExternalOrderId" in second).toBe(false);
  });

  // FR-R2 (7), QA-8: the error toast goes through the house reader
  // (`apiErrorMessage`), whose own copy for ORDER_GONE names no internal id.
  it("an ORDER_GONE on a TYPED number (no pick) is a failed save: the house sentence, never the internal id", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = {
      status: 409,
      body: { error: "order ord-2 no longer exists", code: "ORDER_GONE" },
    };
    await ready(user);
    await intoOrder(user);
    await typeOrder(user, "9999");
    await submit(user);
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(toastError.mock.calls[0]).toEqual(["this order no longer exists — refresh and re-check"]);
    expect(String(toastError.mock.calls[0][0])).not.toContain("ord-2");
    expect(message()).toBeNull();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  // FR-R2 (2), QA-2: the search's cached answer still offered the dead order
  // after a rejection (its 30 s staleTime), so the restored number read
  // "found" from the cache with no new request — pick, reject, pick again.
  // The REAL search hook here, under the host's real QueryClient.
  it("after a rejection the field asks the search AGAIN; it never re-offers the dead order from the cache", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const actual = jest.requireActual("@/hooks/use-order-search") as {
      useOrderSearch: (q: string, opts?: unknown) => unknown;
    };
    useOrderSearchMock.mockImplementation((q: string, opts?: unknown) => actual.useOrderSearch(q, opts));
    // The order exists for the first search; it is gone by the second.
    let searchAnswer: Record<string, unknown> = { orders: [ORDER_2044], moreCount: 0, exactCount: 1 };
    const answerOthers = fetchMock.getMockImplementation() as (url: RequestInfo | URL, init?: RequestInit) => unknown;
    fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).startsWith("/api/reconciliation/orders/search")) {
        const body = searchAnswer;
        return Promise.resolve({ ok: true, status: 200, json: async () => body } as unknown as Response);
      }
      return answerOthers(url, init);
    });
    const searchCalls = () =>
      fetchMock.mock.calls.filter((c) => String(c[0]).startsWith("/api/reconciliation/orders/search"));
    adjustAnswer = REJECTED;

    await ready(user);
    await intoOrder(user);
    await user.type(orderField(), "2044");
    await user.click(await screen.findByRole("button", { name: "Use this order" }));
    expect(screen.getByTestId("order-number-picked")).toBeInTheDocument();
    expect(searchCalls()).toHaveLength(1);

    searchAnswer = { orders: [], moreCount: 0, exactCount: 0 };
    await submit(user);
    await waitFor(() => expect(message()).not.toBeNull());
    expect(orderField()).toHaveValue("2044");

    // A NEW request for the restored number — not the cached "found".
    await waitFor(() => expect(searchCalls()).toHaveLength(2));
    expect(String(searchCalls()[1][0])).toBe("/api/reconciliation/orders/search?q=2044&productId=42&limit=5");
    await waitFor(() =>
      expect(screen.getByTestId("order-number-status")).toHaveTextContent(
        "No order 2044 found. If the number is right, it's saved with this removal so an admin can link it later.",
      ),
    );
    expect(screen.queryByRole("button", { name: "Use this order" })).toBeNull();
    expect(screen.queryByTestId("order-number-row-ord-2")).toBeNull();
  });

  // FR-R2 (2), orchestrator fold: the re-check RESETS the search, so while it is
  // in flight the field says "Checking…" — never the dead order's cached "found"
  // with a "Use this order" that would re-pick it.
  it("while the re-check is in flight the field reads Checking… and offers no stale order", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const actual = jest.requireActual("@/hooks/use-order-search") as {
      useOrderSearch: (q: string, opts?: unknown) => unknown;
    };
    useOrderSearchMock.mockImplementation((q: string, opts?: unknown) => actual.useOrderSearch(q, opts));
    let searchCount = 0;
    let releaseSecond: (() => void) | null = null;
    const answerOthers = fetchMock.getMockImplementation() as (url: RequestInfo | URL, init?: RequestInit) => unknown;
    fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).startsWith("/api/reconciliation/orders/search")) {
        searchCount += 1;
        if (searchCount === 1) {
          const body = { orders: [ORDER_2044], moreCount: 0, exactCount: 1 };
          return Promise.resolve({ ok: true, status: 200, json: async () => body } as unknown as Response);
        }
        const body = { orders: [], moreCount: 0, exactCount: 0 };
        return new Promise((resolve) => {
          releaseSecond = () => resolve({ ok: true, status: 200, json: async () => body } as unknown as Response);
        });
      }
      return answerOthers(url, init);
    });
    adjustAnswer = REJECTED;

    await ready(user);
    await intoOrder(user);
    await user.type(orderField(), "2044");
    await user.click(await screen.findByRole("button", { name: "Use this order" }));
    await submit(user);
    await waitFor(() => expect(message()).not.toBeNull());

    // The second search is held: the field must not show the cached "found".
    await waitFor(() => expect(searchCount).toBe(2));
    expect(screen.getByTestId("order-number-status")).toHaveTextContent("Checking…");
    expect(screen.queryByRole("button", { name: "Use this order" })).toBeNull();

    await act(async () => {
      releaseSecond?.();
    });
    await waitFor(() =>
      expect(screen.getByTestId("order-number-status")).toHaveTextContent(/^No order 2044 found\./),
    );
  });

  it("any OTHER 400 is a failed save: the server's sentence, and the pick is kept", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = { status: 400, body: { error: "something else entirely", code: "VALIDATION_ERROR" } };
    await ready(user);
    await intoOrder(user);
    await pickOrder(user);
    await submit(user);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("something else entirely"));
    expect(screen.getByTestId("order-number-picked")).toBeInTheDocument();
    expect(message()).toBeNull();
  });
});

// ===========================================================================
// THE FOOTER
// ===========================================================================

describe("the footer", () => {
  it("the summary and the action label follow the direction and the count", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    await stockReady();
    expect(summary()).toBe("Remove units of AOD 2mg at Office");
    expect(actionButton()).toHaveTextContent(/^Remove units$/);

    await user.type(quantityField(), "1");
    expect(summary()).toBe("Remove 1 unit of AOD 2mg at Office");
    expect(actionButton()).toHaveTextContent(/^Remove 1 unit$/);

    await user.type(quantityField(), "2");
    expect(summary()).toBe("Remove 12 units of AOD 2mg at Office");
    expect(actionButton()).toHaveTextContent(/^Remove 12 units$/);

    await tapDirection(user, "Add");
    expect(summary()).toBe("Add 12 units of AOD 2mg at Office");
    expect(actionButton()).toHaveTextContent(/^Add 12 units$/);

    await user.clear(quantityField());
    expect(summary()).toBe("Add units of AOD 2mg at Office");
    expect(actionButton()).toHaveTextContent(/^Add units$/);
  });

  it("the order line, under Remove + Order only: the pick, the number to save, or none", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    expect(orderLine()).toBeNull();

    await intoOrder(user);
    expect(orderLine()).toBe("No order number — this removal won't be linked to an order.");

    await typeOrder(user, "9999");
    expect(orderLine()).toBe("Order number to save: 9999");

    await user.clear(orderField());
    await pickOrder(user);
    expect(orderLine()).toBe("Order 2044 · North Shop");

    await tapChip(user, "Other");
    expect(orderLine()).toBeNull();
    await tapChip(user, "Order");
    await tapDirection(user, "Add");
    expect(orderLine()).toBeNull();
  });

  it("the action and Cancel are 44 px", async () => {
    renderHost();
    expect(actionButton()).toHaveClass("min-h-[44px]");
    expect(cancelButton()).toHaveClass("min-h-[44px]");
  });
});

// ===========================================================================
// THE TOASTS (unit/units by count)
// ===========================================================================

describe("the toasts", () => {
  it("Add", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onSuccess = jest.fn();
    const onOpenChange = jest.fn();
    await ready(user, { onSuccess, onOpenChange });
    await tapDirection(user, "Add");
    await submit(user);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(toastSuccess.mock.calls[0]).toEqual(["Added 3 units of AOD 2mg at Office."]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it.each([["no chip", null], ["Other", "Other"], ["Damage / loss", "Damage / loss"]])(
    "Remove, chip %s",
    async (_label, chip) => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      await ready(user);
      if (chip) await tapChip(user, chip);
      await submit(user);
      await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
      expect(toastSuccess.mock.calls[0]).toEqual(["Removed 3 units of AOD 2mg at Office."]);
    },
  );

  it("one unit", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    await stockReady();
    await user.type(quantityField(), "1");
    await submit(user);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(toastSuccess.mock.calls[0]).toEqual(["Removed 1 unit of AOD 2mg at Office."]);
  });

  it("Remove under Order, nothing entered — even when the server stamped (an API-side stamp is not the operator's)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer.body = { success: true, log: { id: 1, orderRecordId: "ord-9" }, batchId: "b-1" };
    await ready(user);
    await intoOrder(user);
    await submit(user);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(toastSuccess.mock.calls[0]).toEqual([
      "Removed 3 units of AOD 2mg at Office — not linked to an order.",
    ]);
  });

  it("stamped from a TYPED number", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer.body = { success: true, log: { id: 1, orderRecordId: "ord-9" }, batchId: "b-1" };
    await ready(user);
    await intoOrder(user);
    await typeOrder(user, "9999");
    await submit(user);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(toastSuccess.mock.calls[0]).toEqual(["Removed 3 units of AOD 2mg — linked to order 9999."]);
    expect(toastPlain).not.toHaveBeenCalled();
  });

  it("stamped from a PICK", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer.body = { success: true, log: { id: 1, orderRecordId: "ord-2" }, batchId: "b-1" };
    await ready(user);
    await intoOrder(user);
    await pickOrder(user);
    await submit(user);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(toastSuccess.mock.calls[0]).toEqual(["Removed 3 units of AOD 2mg — linked to order 2044."]);
  });

  it("typed, NOT stamped: the plain toast, held for 10 s; the success toasts carry no options", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await typeOrder(user, "9999");
    await submit(user);
    await waitFor(() => expect(toastPlain).toHaveBeenCalledTimes(1));
    expect(toastPlain.mock.calls[0]).toEqual([
      "Removed 3 units of AOD 2mg. Order 9999 wasn't linked — the number is saved so an admin can link it later.",
      { duration: 10000 },
    ]);
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it("a PICK the server did not stamp is never said as linked", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    // The ledger row is readable and carries no stamp (FR-R1 (7): a 200 with
    // NO readable `log` is its own case, below).
    adjustAnswer.body = { success: true, log: { id: 1, orderRecordId: null } };
    await ready(user);
    await intoOrder(user);
    await pickOrder(user);
    await submit(user);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(toastSuccess.mock.calls[0]).toEqual([
      "Removed 3 units of AOD 2mg at Office — not linked to an order.",
    ]);
    expect(toastPlain).not.toHaveBeenCalled();
  });

  // FR-R1 (7), CR-OC-5: a 200 whose `log` can't be read says nothing about a
  // link either way — the removal happened, and that is all that is known.
  it.each([
    ["an empty body `{}` (what an unparseable body arrives as)", {}],
    ["a body with no `log`", { success: true, batchId: "b-1" }],
    ["a `log` that is not an object", { success: true, log: null }],
  ])("a 200 with no readable log after a TYPED number (%s): the plain removal toast, never \"wasn't linked\"", async (_label, body) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    adjustAnswer = { status: 200, body };
    await ready(user, { onOpenChange });
    await intoOrder(user);
    await typeOrder(user, "9999");
    await submit(user);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(toastSuccess.mock.calls[0]).toEqual(["Removed 3 units of AOD 2mg at Office."]);
    expect(toastPlain).not.toHaveBeenCalled();
    expect(onOpenChange.mock.calls).toEqual([[false]]);
  });

  it("a 200 with no readable log after a PICK: the plain removal toast, never \"not linked\"", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = { status: 200, body: {} };
    await ready(user);
    await intoOrder(user);
    await pickOrder(user);
    await submit(user);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(toastSuccess.mock.calls[0]).toEqual(["Removed 3 units of AOD 2mg at Office."]);
  });

  it("a server 400 still renders the server's own sentence, and the dialog stays", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = {
      status: 400,
      body: {
        error: "a reference attributes stock that left — put stock back with a correction",
        code: "VALIDATION_ERROR",
      },
    };
    await ready(user);
    await intoOrder(user);
    await typeOrder(user, "9999");
    await submit(user);
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(toastError.mock.calls[0][0]).toBe(
      "a reference attributes stock that left — put stock back with a correction",
    );
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastPlain).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

// ===========================================================================
// FOCUS: the order field takes it only right after the chip turns to Order
// ===========================================================================

describe("focus", () => {
  const original = Element.prototype.scrollIntoView;
  let scrollIntoView: jest.Mock;
  beforeEach(() => {
    scrollIntoView = jest.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  afterEach(() => {
    Element.prototype.scrollIntoView = original;
  });

  it("tapping Order focuses the order field and scrolls it to the centre", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    expect(orderField()).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
  });

  it("the field shown again by a direction change does NOT take focus", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await tapDirection(user, "Add");
    await tapDirection(user, "Remove");
    expect(orderField()).not.toHaveFocus();
    expect(screen.getByRole("button", { name: "Remove" })).toHaveFocus();
  });
});

// ===========================================================================
// THE COUNT — the switch's third button (§ P2-B3-2 C2-6; rows 124-125)
// ===========================================================================

const countField = () => screen.getByLabelText(/^How many are on the shelf/);
const tapCount = (user: User) => user.click(screen.getByRole("button", { name: "Count" }));
const countMinus = () => screen.getByRole("button", { name: "Decrease count" });
const countPlus = () => screen.getByRole("button", { name: "Increase count" });
const OFFLINE = "You're offline — stock will be read when you reconnect.";

/**
 * The location context is mocked as a plain object, so a change to it shows
 * only on the dialog's next render: one keystroke in the Note gives it one.
 */
async function rerenderWith(user: User, change: () => void) {
  change();
  await user.type(noteField(), "x");
}

// FR1 (row 128 (1)): a pin that takes the device offline must never leave the
// next test offline — react-query's onlineManager is a module singleton.
afterEach(() => {
  act(() => {
    onlineManager.setOnline(true);
  });
});
const versionReads = () =>
  fetchMock.mock.calls.filter((c) => /^\/api\/inventory\/product\/\d+\/locations$/.test(String(c[0])));
const unitsReads = () =>
  fetchMock.mock.calls.filter(
    (c) => String(c[0]).startsWith("/api/inventory/product/") && !String(c[0]).endsWith("/locations"),
  );

/** The host, the units read, then Count and its version read. */
async function intoCount(user: User, props: Parameters<typeof renderHost>[0] = {}, chip = "40 units") {
  const client = renderHost(props);
  await stockReady();
  await tapCount(user);
  await stockReady(chip);
  return client;
}

/**
 * Holds the NEXT version read until the returned release is called; it then
 * answers with `versionAnswer` as it stands at release. Every other request
 * answers as usual.
 */
function holdNextVersionRead(): () => void {
  const answer = fetchMock.getMockImplementation() as (url: RequestInfo | URL, init?: RequestInit) => unknown;
  let release: () => void = () => {
    throw new Error("no version read was held");
  };
  let holding = true;
  fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
    if (holding && /\/locations$/.test(String(url))) {
      holding = false;
      return new Promise((resolve) => {
        release = () => resolve(answer(url, init));
      });
    }
    return answer(url, init);
  });
  return () => release();
}

const COUNT_CHANGED = (previousQuantity: number, counted: number) => ({
  status: 200,
  body: {
    success: true,
    changed: true,
    batchId: "b-c",
    countedQuantity: counted,
    previousQuantity,
    delta: counted - previousQuantity,
    newVersion: 8,
    log: { id: 9, delta: counted - previousQuantity },
  },
});
const COUNT_CONFIRMED = (counted: number) => ({
  status: 200,
  body: { success: true, changed: false, batchId: "b-c", countedQuantity: counted, previousQuantity: counted, delta: 0, newVersion: 7 },
});
const STALE_VERSION = {
  status: 409,
  body: {
    error: "Stock changed while you counted",
    code: "OPTIMISTIC_LOCK_ERROR",
    currentVersion: 8,
    expectedVersion: 7,
  },
};

describe("the switch: Remove | Add | Count", () => {
  it("three buttons in ONE group, in that order; Remove pressed on open", async () => {
    renderHost();
    await stockReady();
    const group = screen.getByRole("group", { name: "Remove, add or count" });
    expect(group).toHaveClass("grid", "grid-cols-3");
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Remove", "Add", "Count"]);
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    expect(screen.queryByRole("group", { name: "Remove or add" })).toBeNull();
  });

  it("the 360 px budget: 44 px tall, `px-2 gap-1.5` (the Button default's `px-4 gap-2` merged away), icons only from 400 px", async () => {
    renderHost();
    await stockReady();
    const group = screen.getByRole("group", { name: "Remove, add or count" });
    for (const button of within(group).getAllByRole("button")) {
      expect(button).toHaveClass("min-h-[44px]", "px-2", "gap-1.5");
      expect(button).not.toHaveClass("px-4");
      expect(button).not.toHaveClass("gap-2");
      const icon = button.querySelector("svg");
      expect(icon).not.toBeNull();
      expect(icon).toHaveClass("hidden", "min-[400px]:block");
    }
  });

  it("Count is pressed once tapped; Count hides the chip, the order field, the units field and its preview", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    expect(screen.getByTestId("quantity-preview")).toBeInTheDocument();

    await tapCount(user);
    expect(screen.getByRole("button", { name: "Count" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Remove" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("radiogroup", { name: "What was this for?" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Order number" })).toBeNull();
    expect(screen.queryByLabelText(/^Units to (remove|add)$/)).toBeNull();
    expect(screen.queryByTestId("quantity-preview")).toBeNull();
    expect(countField()).toBeInTheDocument();
    // The Note stays, unchanged.
    expect(noteField()).toHaveAccessibleDescription("Seen by admins and by you.");
  });

  it("Add → Count hides the receiving prompt", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await tapDirection(user, "Add");
    expect(screen.getByText(/receiving a shipment\?/i)).toBeInTheDocument();
    await tapCount(user);
    expect(screen.queryByText(/receiving a shipment\?/i)).toBeNull();
  });
});

describe("the count field", () => {
  it("EMPTY on entry with NO placeholder; its own id; numeric text of at most 6; the label names the location", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await intoCount(user);
    expect(countField()).toHaveValue("");
    expect(countField()).not.toHaveAttribute("placeholder");
    expect(countField()).toHaveAttribute("id", "count");
    expect(countField()).toHaveAttribute("type", "text");
    expect(countField()).toHaveAttribute("inputmode", "numeric");
    expect(countField()).toHaveAttribute("maxlength", "6");
    expect(countField()).toHaveAccessibleName("How many are on the shelf at Office?");
    // The record is in the stock line above, never inside the field.
    expect(stockChip()).toHaveTextContent("40 units");
  });

  it("no location: `How many are on the shelf?`", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    mockLocation.selectedLocationId = null;
    renderHost();
    await tapCount(user);
    expect(countField()).toHaveAccessibleName("How many are on the shelf?");
  });

  it("REFUSES a non-digit (value unchanged) with `Whole units only.` until blur; leading zeros stripped; a lone 0 stays", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await intoCount(user);
    await user.type(countField(), "3");
    await user.type(countField(), ".");
    expect(countField()).toHaveValue("3");
    const refusal = screen.getByTestId("count-refused");
    expect(refusal.textContent).toBe("Whole units only.");
    expect(refusal).toHaveAttribute("role", "status");
    fireEvent.blur(countField());
    expect(screen.queryByTestId("count-refused")).toBeNull();

    await user.clear(countField());
    await user.type(countField(), "007");
    expect(countField()).toHaveValue("7");
    await user.clear(countField());
    await user.type(countField(), "0");
    expect(countField()).toHaveValue("0");
  });

  it("`0` is a valid count: Save is live and the body sends 0", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await intoCount(user);
    await user.type(countField(), "0");
    expect(message()).toBeNull();
    expect(actionButton()).toBeEnabled();
    const body = await submit(user);
    expect(body.countedQuantity).toBe(0);
  });

  it("− is dead on empty and on 0; + from empty gives 1 (never the record + 1); − steps down to 0; both 44 px", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await intoCount(user);
    const minus = screen.getByRole("button", { name: "Decrease count" });
    const plus = screen.getByRole("button", { name: "Increase count" });
    expect(minus).toHaveClass("h-11", "w-11");
    expect(plus).toHaveClass("h-11", "w-11");
    expect(minus).toBeDisabled();

    await user.click(plus);
    expect(countField()).toHaveValue("1");
    await user.click(minus);
    expect(countField()).toHaveValue("0");
    expect(minus).toBeDisabled();
  });
});

describe("the count's body", () => {
  it("EXACTLY `{ productId, locationId, intent, countedQuantity, expectedVersion, notes }` — expectedVersion from the version read", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    versionAnswer = { quantity: 40, version: 13 };
    await intoCount(user);
    await user.type(countField(), "35");
    await user.type(noteField(), "  shelf recount  ");
    const body = await submit(user);
    expect(body).toEqual({
      productId: 42,
      locationId: 2,
      intent: "count",
      countedQuantity: 35,
      expectedVersion: 13,
      notes: "shelf recount",
    });
  });

  it("no `delta`, no chip intent, no order keys and no `reason` — even with a units number, a chip and an order typed first", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    await typeOrder(user, "9999");
    await tapCount(user);
    await stockReady();
    await user.type(countField(), "35");
    const body = await submit(user);
    expect(Object.keys(body).sort()).toEqual(
      ["countedQuantity", "expectedVersion", "intent", "locationId", "productId"].sort(),
    );
    expect(body.intent).toBe("count");
  });

  it("a whitespace-only Note is not sent", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await intoCount(user);
    await user.type(countField(), "35");
    await user.type(noteField(), "   ");
    const body = await submit(user);
    expect("notes" in body).toBe(false);
  });
});

describe("the count: hide, don't clear", () => {
  it("Remove `3` → Count shows an EMPTY field → Remove shows `3` again; and the count survives too", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await tapCount(user);
    expect(countField()).toHaveValue("");
    // The field takes a count only once the record is known (row 128 (2)).
    await stockReady();
    await user.type(countField(), "9");

    await tapDirection(user, "Remove");
    expect(quantityField()).toHaveValue("3");
    await tapCount(user);
    expect(countField()).toHaveValue("9");
  });

  it("a count typed, then Remove: the body is the removal's, and carries no `countedQuantity` and no version", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await tapCount(user);
    await stockReady();
    await user.type(countField(), "35");

    await tapDirection(user, "Remove");
    const body = await submit(user);
    expect(body).toEqual({ productId: 42, locationId: 2, delta: -3 });
  });
});

describe("the reads", () => {
  it("the version read is DISABLED outside Count, the units read DISABLED in it", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const client = renderHost();
    await stockReady();
    expect(versionReads()).toHaveLength(0);
    expect(unitsReads()).toHaveLength(1);
    const units = () => client.getQueryCache().find({ queryKey: ["product-location-quantity", 42, 2] });
    const version = () => client.getQueryCache().find({ queryKey: ["product-location-version", 42, 2] });
    expect(units()?.isDisabled()).toBe(false);
    expect(version()?.isDisabled()).toBe(true);

    await tapCount(user);
    await stockReady();
    expect(versionReads()).toHaveLength(1);
    expect(String(versionReads()[0][0])).toBe("/api/inventory/product/42/locations");
    expect(units()?.isDisabled()).toBe(true);
    expect(version()?.isDisabled()).toBe(false);

    await tapDirection(user, "Add");
    expect(version()?.isDisabled()).toBe(true);
    expect(units()?.isDisabled()).toBe(false);
    expect(unitsReads()).toHaveLength(1);
  });

  it("every number in count mode is the version read's, not the units read's", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    stockAnswer = 40;
    versionAnswer = { quantity: 12, version: 3 };
    await intoCount(user, {}, "12 units");
    expect(stockChip()).not.toHaveTextContent("40");
    await user.type(countField(), "10");
    expect(screen.getByTestId("count-preview").textContent).toBe(
      "The record says 12 units — saving sets it to 10 (-2).",
    );
    expect(summary()).toBe("Set AOD 2mg at Office to 10 units (record: 12)");
  });

  it("THE TOKEN PIN: a count typed, Count → Remove → Count with the server's version moved meanwhile → ONE read, and the body sends the FIRST read's version", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    versionAnswer = { quantity: 40, version: 7 };
    await intoCount(user);
    await user.type(countField(), "35");

    // A sale lands while the operator looks at Remove.
    versionAnswer = { quantity: 38, version: 9 };
    await tapDirection(user, "Remove");
    await tapCount(user);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(versionReads()).toHaveLength(1);
    expect(stockChip()).toHaveTextContent("40 units");
    expect(countField()).toHaveValue("35");
    const body = await submit(user);
    expect(body.expectedVersion).toBe(7);
    expect(versionReads()).toHaveLength(1);
  });

  it("a window focus and a reconnect re-read nothing under a typed count — even with the cached answer marked stale", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const client = await intoCount(user);
    await user.type(countField(), "35");
    versionAnswer = { quantity: 38, version: 9 };
    // FR1 (row 128 (9)): `staleTime: Infinity` alone would keep a fresh answer
    // from re-reading on focus or reconnect, so the pin would hold with either
    // option removed. Stale by invalidation (no refetch from the invalidation
    // itself): only `refetchOnWindowFocus: false` and `refetchOnReconnect: false`
    // now stand between those events and a re-read.
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["product-location-version"], refetchType: "none" });
    });
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(versionReads()).toHaveLength(1);
    const body = await submit(user);
    expect(body.expectedVersion).toBe(7);
  });

  it("a reopen reads afresh (the dialog mounts per open)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await intoCount(user);
    await user.click(cancelButton());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    versionAnswer = { quantity: 38, version: 9 };
    await user.click(screen.getByRole("button", { name: "Adjust A" }));
    await stockReady();
    expect(screen.getByRole("button", { name: "Remove" })).toHaveAttribute("aria-pressed", "true");
    await tapCount(user);
    await stockReady("38 units");
    expect(versionReads()).toHaveLength(2);
    expect(countField()).toHaveValue("");
  });
});

describe("the count's stock line and messages (first that applies)", () => {
  it("no location: `No location selected.`, the destructive blocker, Save dead, no read — and no \"at null\" anywhere", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    mockLocation.selectedLocationId = null;
    renderHost();
    await tapCount(user);
    expect(stockChip()).toHaveTextContent("No location selected.");
    expect(message()).toBe("Close this and choose a location first.");
    expect(screen.getByTestId("adjust-message")).toHaveClass("text-destructive");
    expect(summary()).toBe("Count AOD 2mg");
    // Row 128 (2): no record can be known with no location, so nothing can be typed.
    expect(countField()).toBeDisabled();
    expect(countPlus()).toBeDisabled();
    expect(countMinus()).toBeDisabled();
    expect(actionButton()).toHaveTextContent(/^Save count$/);
    expect(actionButton()).toBeDisabled();
    expect(dialog().textContent).not.toContain("null");
    expect(versionReads()).toHaveLength(0);
  });

  it("a count typed, then the location gone: `Count 3 units of AOD 2mg` — no \"at null\" anywhere, Save dead", async () => {
    // Since row 128 (2) the field is dead with no location, so a typed count
    // with none is reached the only way left: typed against a known record,
    // then the location dropped under it.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await intoCount(user);
    await user.type(countField(), "3");
    await rerenderWith(user, () => {
      mockLocation.selectedLocationId = null;
    });
    expect(stockChip()).toHaveTextContent("No location selected.");
    expect(message()).toBe("Close this and choose a location first.");
    expect(summary()).toBe("Count 3 units of AOD 2mg");
    expect(actionButton()).toHaveTextContent(/^Save count$/);
    expect(actionButton()).toBeDisabled();
    expect(dialog().textContent).not.toContain("null");
    // Row 128 (2): with no location the field and both steppers are dead, the count kept.
    expect(countField()).toHaveValue("3");
    expect(countField()).toBeDisabled();
    expect(countPlus()).toBeDisabled();
    expect(countMinus()).toBeDisabled();
  });

  // REPLACED by row 128 (2) — a decided behaviour change, not a weakened pin.
  // Row 127's pin here was "a count typed during Reading stock… becomes
  // savable"; the field is now DISABLED while the read is reading, offline or
  // failed, and enabled once the record is known, so no count can be typed
  // before the version it will be checked against is on screen.
  it("the read in flight: `Reading stock…` in the stock line and a MUTED footer wait; the field and its steppers DISABLED, Save dead, no numbers — then known: the field live", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    await stockReady();
    const release = holdNextVersionRead();
    await tapCount(user);
    await waitFor(() => expect(versionReads()).toHaveLength(1));

    expect(stockChip()).toHaveTextContent("Reading stock…");
    expect(message()).toBe("Reading stock…");
    expect(screen.getByTestId("adjust-message")).toHaveClass("text-muted-foreground");
    expect(screen.getByTestId("adjust-message")).not.toHaveClass("text-destructive");
    expect(countField()).toBeDisabled();
    expect(countPlus()).toBeDisabled();
    expect(countMinus()).toBeDisabled();
    await user.type(countField(), "35");
    expect(countField()).toHaveValue("");
    expect(message()).toBe("Reading stock…");
    expect(actionButton()).toBeDisabled();
    expect(summary()).toBe("Count AOD 2mg at Office");
    expect(actionButton()).toHaveTextContent(/^Save count$/);
    expect(screen.queryByTestId("count-preview")).toBeNull();

    await act(async () => {
      release();
    });
    await stockReady("40 units");
    expect(countField()).toBeEnabled();
    expect(countPlus()).toBeEnabled();
    expect(message()).toBe("Enter the number you counted.");
    await user.type(countField(), "35");
    expect(message()).toBeNull();
    expect(actionButton()).toBeEnabled();
  });

  it.each([
    ["a failed read", "error" as const],
    ["the location absent from the answer (`null`)", "absent" as const],
  ])("%s: `Couldn't read current stock.` + `Try again` (44 px) → a SECOND read, then the record", async (_label, failure) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    versionAnswer = failure;
    renderHost();
    await stockReady();
    await tapCount(user);
    await waitFor(() => expect(stockChip()).toHaveTextContent("Couldn't read current stock."));
    expect(stockChip().textContent).not.toMatch(/\d/);
    expect(message()).toBe("Couldn't read current stock — tap Try again.");
    expect(screen.getByTestId("adjust-message")).toHaveClass("text-destructive");
    // Row 128 (2): nothing can be typed against a failed read.
    expect(countField()).toBeDisabled();
    expect(countPlus()).toBeDisabled();
    await user.type(countField(), "35");
    expect(countField()).toHaveValue("");
    expect(message()).toBe("Couldn't read current stock — tap Try again.");
    expect(actionButton()).toBeDisabled();

    const retry = screen.getByTestId("count-retry");
    expect(retry).toHaveTextContent("Try again");
    expect(retry).toHaveClass("min-h-[44px]");
    versionAnswer = { quantity: 40, version: 7 };
    await user.click(retry);
    await stockReady("40 units");
    expect(versionReads()).toHaveLength(2);
    expect(countField()).toBeEnabled();
    await user.type(countField(), "35");
    expect(message()).toBeNull();
    expect(actionButton()).toBeEnabled();
  });

  it("nothing entered: `Enter the number you counted.` (destructive), Save dead", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await intoCount(user);
    expect(message()).toBe("Enter the number you counted.");
    expect(screen.getByTestId("adjust-message")).toHaveClass("text-destructive");
    expect(actionButton()).toBeDisabled();
    await user.click(actionButton());
    expect(adjustCalls()).toHaveLength(0);
  });
});

describe("the count's preview, summary and label", () => {
  it("differ (down and up), and match — the preview sentences", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await intoCount(user);
    expect(screen.queryByTestId("count-preview")).toBeNull();

    await user.type(countField(), "35");
    expect(screen.getByTestId("count-preview").textContent).toBe(
      "The record says 40 units — saving sets it to 35 (-5).",
    );
    await user.clear(countField());
    await user.type(countField(), "42");
    expect(screen.getByTestId("count-preview").textContent).toBe(
      "The record says 40 units — saving sets it to 42 (+2).",
    );
    await user.clear(countField());
    await user.type(countField(), "40");
    expect(screen.getByTestId("count-preview").textContent).toBe("Matches the record — saving confirms 40 units.");
  });

  it("unit or units, by the number", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    versionAnswer = { quantity: 1, version: 2 };
    await intoCount(user, {}, "1 unit");
    await user.type(countField(), "0");
    expect(screen.getByTestId("count-preview").textContent).toBe("The record says 1 unit — saving sets it to 0 (-1).");
    expect(summary()).toBe("Set AOD 2mg at Office to 0 units (record: 1)");
    await user.clear(countField());
    await user.type(countField(), "1");
    expect(screen.getByTestId("count-preview").textContent).toBe("Matches the record — saving confirms 1 unit.");
    expect(summary()).toBe("Confirm 1 unit of AOD 2mg at Office");
  });

  it("the four summaries and the labels", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    mockLocation.locations = [
      { id: 2, name: "Office" },
      { id: 3, name: "Warehouse" },
    ];
    renderHost();
    await stockReady();
    const release = holdNextVersionRead();
    await tapCount(user);
    // Empty.
    expect(summary()).toBe("Count AOD 2mg at Office");
    expect(actionButton()).toHaveTextContent(/^Save count$/);
    // Differ.
    await act(async () => {
      release();
    });
    await stockReady("40 units");
    await user.type(countField(), "35");
    expect(summary()).toBe("Set AOD 2mg at Office to 35 units (record: 40)");
    expect(actionButton()).toHaveTextContent(/^Set to 35$/);
    // Match.
    await user.clear(countField());
    await user.type(countField(), "40");
    expect(summary()).toBe("Confirm 40 units of AOD 2mg at Office");
    expect(actionButton()).toHaveTextContent(/^Confirm 40$/);
    // Entered, the record not known. Since row 128 (2) nothing can be typed
    // before the record is known, so this is reached the one way left: a count
    // typed against a known record, then the location switched under it — the
    // count stays, and the new location's record is being read.
    const releaseWarehouse = holdNextVersionRead();
    await rerenderWith(user, () => {
      mockLocation.selectedLocationId = 3;
    });
    await waitFor(() => expect(stockChip()).toHaveTextContent("Reading stock…"));
    expect(summary()).toBe("Count 40 units of AOD 2mg at Warehouse");
    expect(actionButton()).toHaveTextContent(/^Save count$/);
    // Row 128 (2), with a count in the field: the field and BOTH steppers are
    // dead while the new location's record is read (`−` is otherwise live on 40).
    expect(countField()).toHaveValue("40");
    expect(countField()).toBeDisabled();
    expect(countPlus()).toBeDisabled();
    expect(countMinus()).toBeDisabled();
    await act(async () => {
      releaseWarehouse();
    });
  });

  it("while saving: `Saving count…`, the form frozen", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = COUNT_CHANGED(40, 35);
    await intoCount(user);
    await user.type(countField(), "35");
    const release = holdNextAdjust();
    await user.click(actionButton());
    await waitFor(() => expect(actionButton()).toHaveTextContent(/^Saving count…$/));
    expect(actionButton()).toBeDisabled();
    expect(countField()).toBeDisabled();
    release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("the count's answers", () => {
  it("200 changed → `Counted … — stock went from {previousQuantity FROM THE 200} to {n}.`, then close + onSuccess", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onSuccess = jest.fn();
    const onOpenChange = jest.fn();
    // The 200's previousQuantity (41) differs from the screen's 40 on purpose:
    // the toast reads the ANSWER, never the screen.
    adjustAnswer = COUNT_CHANGED(41, 35);
    await intoCount(user, { onSuccess, onOpenChange });
    await user.type(countField(), "35");
    await submit(user);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(toastSuccess.mock.calls[0]).toEqual(["Counted 35 of AOD 2mg at Office — stock went from 41 to 35."]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it("200 unchanged → `Count confirmed — … matches the record.`", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onSuccess = jest.fn();
    adjustAnswer = COUNT_CONFIRMED(40);
    await intoCount(user, { onSuccess });
    await user.type(countField(), "40");
    await submit(user);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(toastSuccess.mock.calls[0]).toEqual(["Count confirmed — 40 of AOD 2mg at Office matches the record."]);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an empty body `{}` (what an unparseable body arrives as)", {}],
    ["`changed` not a boolean", { success: true, changed: "yes", previousQuantity: 41 }],
    ["`changed: true` with no readable `previousQuantity`", { success: true, changed: true }],
  ])("a 200 that can't be read (%s) → `Saved the count of …` — nothing claimed about what changed", async (_label, body) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    adjustAnswer = { status: 200, body };
    await intoCount(user, { onOpenChange });
    await user.type(countField(), "35");
    await submit(user);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(toastSuccess.mock.calls[0]).toEqual(["Saved the count of 35 for AOD 2mg at Office."]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
  });

  it("a 404 → the house reader's toast (`Product not found`), and the dialog stays with the count", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = { status: 404, body: { error: "Product not found", code: "NOT_FOUND" } };
    await intoCount(user);
    await user.type(countField(), "35");
    await submit(user);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Product not found"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(countField()).toHaveValue("35");
  });

  it("one POST per double tap", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = COUNT_CHANGED(40, 35);
    await intoCount(user);
    await user.type(countField(), "35");
    const release = holdNextAdjust();
    act(() => {
      fireEvent.click(actionButton());
      fireEvent.click(actionButton());
    });
    await waitFor(() => expect(adjustCalls().length).toBeGreaterThanOrEqual(1));
    release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(adjustCalls()).toHaveLength(1);
  });
});

describe("the count's 409 (stock moved while the operator counted)", () => {
  it("the NOTICE with both numbers — NOT `Enter the number you counted.`; the field EMPTY; a re-read; no toast; still open", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    adjustAnswer = STALE_VERSION;
    await intoCount(user, { onOpenChange });
    await user.type(countField(), "35");
    // A sale landed since the read: the re-read answers it.
    versionAnswer = { quantity: 38, version: 8 };

    const body = await submit(user);
    expect(body.expectedVersion).toBe(7);
    await waitFor(() =>
      expect(message()).toBe(
        "Stock changed while you were counting — you entered 35; the record now says 38. Count again, then save.",
      ),
    );
    expect(message()).not.toBe("Enter the number you counted.");
    expect(screen.getByTestId("adjust-message")).toHaveClass("text-warning");
    expect(countField()).toHaveValue("");
    expect(versionReads()).toHaveLength(2);
    expect(stockChip()).toHaveTextContent("38 units");
    expect(actionButton()).toBeDisabled();
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastPlain).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("while the re-read is in flight: `Reading stock…` (muted) and NO old number — `data` still holds it, unshown", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = STALE_VERSION;
    await intoCount(user);
    await user.type(countField(), "35");
    versionAnswer = { quantity: 38, version: 8 };
    const release = holdNextVersionRead();

    await submit(user);
    await waitFor(() => expect(versionReads()).toHaveLength(2));
    await waitFor(() => expect(stockChip()).toHaveTextContent("Reading stock…"));
    expect(stockChip()).not.toHaveTextContent("40");
    expect(message()).toBe("Reading stock…");
    expect(screen.getByTestId("adjust-message")).toHaveClass("text-muted-foreground");
    expect(summary()).toBe("Count AOD 2mg at Office");
    expect(actionButton()).toHaveTextContent(/^Save count$/);
    expect(actionButton()).toBeDisabled();

    await act(async () => {
      release();
    });
    await stockReady("38 units");
    await waitFor(() => expect(message()).toMatch(/^Stock changed while you were counting/));
  });

  it("the next save sends the RE-READ version; the notice goes on the next edit", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = STALE_VERSION;
    await intoCount(user);
    await user.type(countField(), "35");
    versionAnswer = { quantity: 38, version: 8 };
    await submit(user);
    await waitFor(() => expect(message()).toMatch(/^Stock changed while you were counting/));

    await user.type(countField(), "3");
    expect(message()).toBeNull();
    adjustAnswer = COUNT_CHANGED(38, 3);
    const second = await submit(user);
    expect(second.expectedVersion).toBe(8);
    expect(second.countedQuantity).toBe(3);
  });

  it("the re-read FAILING: the read's error state shows first; once `Try again` reads the record, the notice still echoes the count (row 128 (4))", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = STALE_VERSION;
    await intoCount(user);
    await user.type(countField(), "35");
    versionAnswer = "error";
    await submit(user);
    await waitFor(() => expect(versionReads()).toHaveLength(2));
    await waitFor(() => expect(message()).toBe("Couldn't read current stock — tap Try again."));
    expect(screen.getByTestId("count-retry")).toBeInTheDocument();
    expect(countField()).toHaveValue("");
    expect(toastError).not.toHaveBeenCalled();

    // The read recovers: the operator's number is never dropped unexplained.
    versionAnswer = { quantity: 38, version: 8 };
    await user.click(screen.getByTestId("count-retry"));
    await stockReady("38 units");
    expect(versionReads()).toHaveLength(3);
    expect(message()).toBe("Stock changed while you were counting — you entered 35. Count again, then save.");
    expect(message()).not.toBe("Enter the number you counted.");
    expect(screen.getByTestId("adjust-message")).toHaveClass("text-warning");
    expect(countField()).toHaveValue("");
    expect(countField()).toBeEnabled();
    expect(actionButton()).toBeDisabled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("the list and the units read refresh: back on Remove the units read asks again (OC1-6)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = STALE_VERSION;
    const client = await intoCount(user);
    const invalidate = jest.spyOn(client, "invalidateQueries");
    await user.type(countField(), "35");
    versionAnswer = { quantity: 38, version: 8 };
    stockAnswer = 38;
    await submit(user);
    await waitFor(() => expect(message()).toMatch(/^Stock changed while you were counting/));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["inventory-products"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["product-location-quantity", 42] });
    // The units read is disabled in count mode: invalidated, not re-read yet.
    expect(unitsReads()).toHaveLength(1);

    await tapDirection(user, "Remove");
    await stockReady("38 units");
    expect(unitsReads()).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// FR1 (row 128): the offline read, the field gate, and the 409 that finds the
// count already saved.
// ---------------------------------------------------------------------------

describe("FR1 — the count's read states and the 409 notices (row 128)", () => {
  it("(1) a refetch PAUSED offline after a 409: `You're offline — …` in the stock line AND the footer, MUTED; the refuted record unshown; the field and Save dead — on reconnect the read completes and the field enables", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    adjustAnswer = STALE_VERSION;
    await intoCount(user);
    await user.type(countField(), "35");
    versionAnswer = { quantity: 38, version: 8 };
    const release = holdNextAdjust();
    await user.click(actionButton());
    await waitFor(() => expect(adjustCalls()).toHaveLength(1));
    // The connection drops while the 409 is on its way back: the re-read
    // cannot start, and react-query PAUSES it (`fetchStatus: "paused"`) with
    // the refuted record still in `data`.
    act(() => {
      onlineManager.setOnline(false);
    });
    await act(async () => {
      release();
    });

    await waitFor(() => expect(message()).toBe(OFFLINE));
    expect(screen.getByTestId("adjust-message")).toHaveClass("text-muted-foreground");
    expect(screen.getByTestId("adjust-message")).not.toHaveClass("text-destructive");
    expect(stockChip()).toHaveTextContent(OFFLINE);
    expect(stockChip()).not.toHaveTextContent("40");
    expect(screen.queryByTestId("count-preview")).toBeNull();
    expect(summary()).toBe("Count AOD 2mg at Office");
    expect(versionReads()).toHaveLength(1);
    expect(countField()).toHaveValue("");
    expect(countField()).toBeDisabled();
    expect(countPlus()).toBeDisabled();
    expect(actionButton()).toBeDisabled();
    expect(toastError).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // A paused read resumes on reconnect whatever `refetchOnReconnect` says.
    act(() => {
      onlineManager.setOnline(true);
    });
    await stockReady("38 units");
    expect(versionReads()).toHaveLength(2);
    await waitFor(() =>
      expect(message()).toBe(
        "Stock changed while you were counting — you entered 35; the record now says 38. Count again, then save.",
      ),
    );
    expect(countField()).toBeEnabled();
  });

  it("(1) a FIRST read started offline shows the same, MUTED, with no read sent — on reconnect it completes and the field enables", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    await stockReady();
    act(() => {
      onlineManager.setOnline(false);
    });
    await tapCount(user);

    await waitFor(() => expect(stockChip()).toHaveTextContent(OFFLINE));
    expect(message()).toBe(OFFLINE);
    expect(screen.getByTestId("adjust-message")).toHaveClass("text-muted-foreground");
    expect(screen.getByTestId("adjust-message")).not.toHaveClass("text-destructive");
    expect(stockChip().textContent).not.toMatch(/\d/);
    expect(versionReads()).toHaveLength(0);
    expect(countField()).toBeDisabled();
    expect(actionButton()).toBeDisabled();

    act(() => {
      onlineManager.setOnline(true);
    });
    await stockReady("40 units");
    expect(versionReads()).toHaveLength(1);
    expect(countField()).toBeEnabled();
    expect(message()).toBe("Enter the number you counted.");
  });

  // (2) THE FIELD GATE — the replacement for row 127's "a count typed during
  // Reading stock… becomes savable" (no location: the no-location pin above).
  it.each([
    [
      "reading",
      "Reading stock…",
      () => holdNextVersionRead(),
      async (_user: User, release: () => void) => {
        await act(async () => {
          release();
        });
      },
    ],
    [
      "offline",
      OFFLINE,
      () => {
        act(() => {
          onlineManager.setOnline(false);
        });
        return () => {};
      },
      async () => {
        act(() => {
          onlineManager.setOnline(true);
        });
      },
    ],
    [
      "failed",
      "Couldn't read current stock.",
      () => {
        versionAnswer = "error";
        return () => {};
      },
      async (user: User) => {
        versionAnswer = { quantity: 40, version: 7 };
        await user.click(screen.getByTestId("count-retry"));
      },
    ],
  ])("(2) the field and its steppers are DISABLED while the read is %s, and live once the record is known", async (_state, line, enter, recover) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderHost();
    await stockReady();
    const release = enter();
    await tapCount(user);
    await waitFor(() => expect(stockChip()).toHaveTextContent(line));

    expect(countField()).toBeDisabled();
    expect(countPlus()).toBeDisabled();
    expect(countMinus()).toBeDisabled();
    await user.type(countField(), "35");
    expect(countField()).toHaveValue("");
    expect(actionButton()).toBeDisabled();

    await recover(user, release);
    await stockReady("40 units");
    expect(countField()).toBeEnabled();
    expect(countPlus()).toBeEnabled();
    // `−` keeps its own rule (dead on empty), and lives once there is a count.
    expect(countMinus()).toBeDisabled();
    await user.type(countField(), "2");
    expect(countField()).toHaveValue("2");
    expect(countMinus()).toBeEnabled();
    expect(actionButton()).toBeEnabled();
  });

  it("(3) a 409 whose re-read ALREADY says the sent count: `The record already says 35 — …` (a reply lost after the commit)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    adjustAnswer = STALE_VERSION;
    await intoCount(user, { onOpenChange });
    await user.type(countField(), "35");
    // The first tap committed; its reply was lost. The record now IS the count.
    versionAnswer = { quantity: 35, version: 8 };

    const body = await submit(user);
    expect(body.expectedVersion).toBe(7);
    await waitFor(() =>
      expect(message()).toBe(
        "The record already says 35 — your count may already have been saved. Check the product's history, or count again.",
      ),
    );
    expect(screen.getByTestId("adjust-message")).toHaveClass("text-warning");
    expect(stockChip()).toHaveTextContent("35 units");
    expect(versionReads()).toHaveLength(2);
    expect(countField()).toHaveValue("");
    expect(actionButton()).toBeDisabled();
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// FR2 (row 130): after a 409 the operator's number never vanishes unexplained.
// The notice is set BEFORE the re-read is awaited, is replaced by the re-read's
// own sentence when that read succeeds, and is cleared ONLY by the count
// field's own edits — a Note edit or a mode toggle keeps it. While it stands
// the draft is not empty, so Escape and a tap outside do not throw it away.
// And the version read never retries on its own (row 130 (3)).
// ---------------------------------------------------------------------------

const NOTICE_REREAD_FAILED = "Stock changed while you were counting — you entered 35. Count again, then save.";
const NOTICE_MOVED = "Stock changed while you were counting — you entered 35; the record now says 38. Count again, then save.";
const NOTICE_ALREADY =
  "The record already says 35 — your count may already have been saved. Check the product's history, or count again.";
const ESCAPE_KEY = (user: User) => user.keyboard("{Escape}");
const TAP_OUTSIDE = (user: User) =>
  user.click(screen.getByRole("button", { name: "Beside the dialog", hidden: true }));

/** Count, a count of 35, and the save answering 409 (the re-read answers `versionAnswer`). */
async function countedThenStale(user: User, props: Parameters<typeof renderHost>[0] = {}) {
  adjustAnswer = STALE_VERSION;
  await intoCount(user, props);
  await user.type(countField(), "35");
}

/** As above, with the re-read answering 38 units: the notice with both numbers. */
async function staleWithNotice(user: User, props: Parameters<typeof renderHost>[0] = {}) {
  await countedThenStale(user, props);
  versionAnswer = { quantity: 38, version: 8 };
  await submit(user);
  await waitFor(() => expect(message()).toBe(NOTICE_MOVED));
  expect(countField()).toHaveValue("");
}

describe("FR2 — the 409 notice stays until the count is edited (row 130)", () => {
  // A pin below hides the tab — react-query's focusManager is a module singleton.
  afterEach(() => {
    act(() => {
      focusManager.setFocused(undefined);
    });
  });

  it("(1) the re-read FAILS; the operator edits the Note, toggles Remove → Count, then taps Try again: the footer still echoes the count", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await countedThenStale(user);
    versionAnswer = "error";
    await submit(user);
    await waitFor(() => expect(message()).toBe("Couldn't read current stock — tap Try again."));

    await user.type(noteField(), "checked the back shelf");
    await tapDirection(user, "Remove");
    await tapCount(user);
    await waitFor(() => expect(message()).toBe("Couldn't read current stock — tap Try again."));

    versionAnswer = { quantity: 38, version: 8 };
    await user.click(screen.getByTestId("count-retry"));
    await stockReady("38 units");
    expect(message()).toBe(NOTICE_REREAD_FAILED);
    expect(message()).not.toBe("Enter the number you counted.");
    expect(screen.getByTestId("adjust-message")).toHaveClass("text-warning");
    expect(countField()).toHaveValue("");
    expect(actionButton()).toBeDisabled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("(2) the re-read SUCCEEDS: a Note edit keeps the notice, and so does a mode toggle (no read asked for)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await staleWithNotice(user);

    await user.type(noteField(), "x");
    expect(message()).toBe(NOTICE_MOVED);

    await tapDirection(user, "Remove");
    expect(message()).not.toBe(NOTICE_MOVED);
    await tapDirection(user, "Add");
    await tapCount(user);
    await stockReady("38 units");
    expect(message()).toBe(NOTICE_MOVED);
    expect(screen.getByTestId("adjust-message")).toHaveClass("text-warning");
    expect(versionReads()).toHaveLength(2);
  });

  it.each([
    ["own input", (user: User) => user.type(countField(), "3"), "3"],
    ["`+` stepper", (user: User) => user.click(countPlus()), "1"],
  ])("(2) the count field's %s clears the notice", async (_how, edit, value) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await staleWithNotice(user);
    // The field is EMPTY after every 409, so `−` is dead while a notice stands:
    // the only count edits that can meet a notice are the input and `+`.
    expect(countMinus()).toBeDisabled();

    await edit(user);
    expect(countField()).toHaveValue(value);
    expect(message()).toBeNull();
    expect(actionButton()).toBeEnabled();
  });

  it.each([
    ["Escape", ESCAPE_KEY],
    ["a click outside", TAP_OUTSIDE],
  ])("(3) %s does NOT close the dialog while the notice stands and the field is empty", async (_how, dismiss) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    await staleWithNotice(user, { onOpenChange });
    // Nothing else is in the draft: the notice alone keeps it.
    expect(noteField()).toHaveValue("");

    await dismiss(user);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(message()).toBe(NOTICE_MOVED);
  });

  // B3-2-FD2-2: the notice keeps the draft in EVERY mode, not only in Count —
  // switching away and dismissing must not drop the counted number unexplained.
  it.each([
    ["Escape", ESCAPE_KEY],
    ["a click outside", TAP_OUTSIDE],
  ])("(3) after switching to Remove, %s still does NOT close the dialog while the notice stands; back in Count it is still there", async (_how, dismiss) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    await staleWithNotice(user, { onOpenChange });

    await tapDirection(user, "Remove");
    await dismiss(user);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await tapCount(user);
    await stockReady("38 units");
    expect(message()).toBe(NOTICE_MOVED);
  });

  it("(3) Cancel still discards: the dialog closes, and the next open has no count and no notice", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    await staleWithNotice(user, { onOpenChange });

    await user.click(cancelButton());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    expect(adjustCalls()).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Adjust A" }));
    await stockReady();
    expect(screen.getByRole("button", { name: "Remove" })).toHaveAttribute("aria-pressed", "true");
    await tapCount(user);
    await stockReady("38 units");
    expect(countField()).toHaveValue("");
    expect(message()).toBe("Enter the number you counted.");
  });

  it.each([
    ["the record moved", { quantity: 38, version: 8 }, "38 units", NOTICE_MOVED],
    ["the record already says the count", { quantity: 35, version: 8 }, "35 units", NOTICE_ALREADY],
  ])("(4) the re-read PAUSED offline after a 409 (%s): Escape is blocked while it waits; on reconnect the result's notice shows", async (_label, reread, line, notice) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    await countedThenStale(user, { onOpenChange });
    versionAnswer = reread;
    const release = holdNextAdjust();
    await user.click(actionButton());
    await waitFor(() => expect(adjustCalls()).toHaveLength(1));
    // Offline before the 409 lands: the re-read is PAUSED, and the handler's
    // `await` on it does not return until the connection does.
    act(() => {
      onlineManager.setOnline(false);
    });
    await act(async () => {
      release();
    });
    await waitFor(() => expect(message()).toBe(OFFLINE));
    expect(countField()).toHaveValue("");
    expect(versionReads()).toHaveLength(1);

    await ESCAPE_KEY(user);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    act(() => {
      onlineManager.setOnline(true);
    });
    await stockReady(line);
    await waitFor(() => expect(message()).toBe(notice));
    expect(versionReads()).toHaveLength(2);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("(row 130 (3)) a failing read under the APP's `retry: 1` default, in a hidden tab: ONE read, then `Couldn't read current stock.` — never `You're offline` in between", async () => {
    // The pin's premise: the app's query client retries once by default.
    expect(appQueryClient.getDefaultOptions().queries?.retry).toBe(1);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const client = new QueryClient({
      defaultOptions: { queries: { ...appQueryClient.getDefaultOptions().queries }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <PerOpenHost />
      </QueryClientProvider>,
    );
    await stockReady();
    versionAnswer = "error";
    // Every state the stock line and the footer pass through, as they render.
    const seen = new Set<string>();
    const observer = new MutationObserver(() => {
      seen.add(screen.queryByTestId("adjust-stock")?.textContent ?? "");
      seen.add(message() ?? "");
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    // A hidden tab: react-query PAUSES a retry it cannot continue unfocused.
    act(() => {
      focusManager.setFocused(false);
    });
    try {
      await tapCount(user);
      await waitFor(() => expect(stockChip()).toHaveTextContent("Couldn't read current stock."), {
        timeout: 3000,
      });
    } finally {
      observer.disconnect();
    }
    expect(message()).toBe("Couldn't read current stock — tap Try again.");
    expect(screen.getByTestId("count-retry")).toBeInTheDocument();
    expect(versionReads()).toHaveLength(1);
    expect(Array.from(seen).filter((text) => text.includes("You're offline"))).toEqual([]);
  });
});

describe("the count: dismissal", () => {
  it.each([
    ["Escape", (user: User) => user.keyboard("{Escape}")],
    ["a click outside", (user: User) => user.click(screen.getByRole("button", { name: "Beside the dialog", hidden: true }))],
  ])("%s does NOT close a draft holding only a count", async (_how, dismiss) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    await intoCount(user, { onOpenChange });
    await user.type(countField(), "35");
    await dismiss(user);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("Cancel discards: the next open is on Remove, and its Count field is empty", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenChange = jest.fn();
    await intoCount(user, { onOpenChange });
    await user.type(countField(), "35");
    await user.click(cancelButton());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    expect(adjustCalls()).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Adjust A" }));
    await stockReady();
    expect(screen.getByRole("button", { name: "Remove" })).toHaveAttribute("aria-pressed", "true");
    await tapCount(user);
    expect(countField()).toHaveValue("");
  });
});

// ===========================================================================
// THE NOTE NUDGE (undo-fulfilment plan U-8, K-4; R-1 (a))
// ===========================================================================
//
// Order #1041 was removed with "1041" typed in the Note instead of the order
// field, saved unlinked, and completed again later. Under Remove + Order with
// the order field EMPTY, a Note holding exactly one plausible order number
// (`orderNumberInNote`, pinned in its own unit suite) gets asked about it, in
// the "won't be linked" line's place, with `Use {n}`. `Use` takes the typed
// path; it never edits the Note, and the nudge never blocks the save.
//
// While it shows, the footer holds a THIRD button ahead of Cancel, so the
// action is found here by its name, never by `actionButton()`'s position.

const NUDGE_1041 = "Is 1041 the order number? Put it in the order field to link it.";
const NOT_LINKED = "No order number — this removal won't be linked to an order.";
const useNoteNumber = () => screen.queryByTestId("adjust-use-note-number");
const removeThree = () => within(footer()).getByRole("button", { name: "Remove 3 units" });

/** Remove + Order, quantity 3, and the Note typed. */
async function nudgeReady(user: User, note: string) {
  await ready(user);
  await intoOrder(user);
  await user.type(noteField(), note);
}

describe("the Note nudge (U-8)", () => {
  it("Remove + Order + a Note of `order #1041` + an empty field: the nudge REPLACES the won't-be-linked line, with `Use 1041`", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    await intoOrder(user);
    expect(orderLine()).toBe(NOT_LINKED);

    await user.type(noteField(), "order #1041");
    expect(orderLine()).toBe(NUDGE_1041);
    expect(screen.getAllByTestId("adjust-order-line")).toHaveLength(1);
    expect(document.body).not.toHaveTextContent("won't be linked");

    const use = within(footer()).getByRole("button", { name: "Use 1041" });
    expect(use).toBe(useNoteNumber());
    expect(use).toHaveAttribute("type", "button");
    expect(use).toHaveClass("min-h-[44px]");
    // `variant="outline" size="sm"`.
    expect(use).toHaveClass("border-input", "h-8", "text-xs");
  });

  it("two candidates (`1041 and 1042`): the won't-be-linked line, and no button", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await nudgeReady(user, "1041 and 1042");
    expect(orderLine()).toBe(NOT_LINKED);
    expect(useNoteNumber()).toBeNull();
  });

  it("no candidate (`1 damaged`): the won't-be-linked line, and no button", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await nudgeReady(user, "1 damaged");
    expect(orderLine()).toBe(NOT_LINKED);
    expect(useNoteNumber()).toBeNull();
  });

  it("the Note is read as it stands: the nudge follows its edits", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await nudgeReady(user, "1041 and 1042");
    expect(useNoteNumber()).toBeNull();
    await user.clear(noteField());
    await user.type(noteField(), "  #1041  ");
    expect(orderLine()).toBe(NUDGE_1041);
    await user.type(noteField(), "1042");
    expect(orderLine()).toBe(NOT_LINKED);
    expect(useNoteNumber()).toBeNull();
  });

  it.each([
    ["no chip", null],
    ["Other", "Other"],
    ["Damage / loss", "Damage / loss"],
  ])("under %s: no nudge (no order line at all)", async (_label, chip) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await ready(user);
    if (chip) await tapChip(user, chip);
    await user.type(noteField(), "order #1041");
    expect(orderLine()).toBeNull();
    expect(useNoteNumber()).toBeNull();
  });

  it("under Add and under Count: no nudge; back on Remove + Order it returns (hide, don't clear)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await nudgeReady(user, "order #1041");
    expect(orderLine()).toBe(NUDGE_1041);

    await tapDirection(user, "Add");
    expect(orderLine()).toBeNull();
    expect(useNoteNumber()).toBeNull();

    await tapCount(user);
    await stockReady();
    expect(orderLine()).toBeNull();
    expect(useNoteNumber()).toBeNull();

    await tapDirection(user, "Remove");
    expect(orderLine()).toBe(NUDGE_1041);
    expect(useNoteNumber()).not.toBeNull();
  });

  it("a typed number (`2000`) hides it; clearing the field brings it back", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await nudgeReady(user, "order #1041");
    await typeOrder(user, "2000");
    expect(orderLine()).toBe("Order number to save: 2000");
    expect(useNoteNumber()).toBeNull();

    await user.clear(orderField());
    expect(orderLine()).toBe(NUDGE_1041);
    expect(useNoteNumber()).not.toBeNull();
  });

  it("text that is not an order number hides it too (the field's own blocker shows)", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await nudgeReady(user, "order #1041");
    await user.type(orderField(), "x");
    expect(orderLine()).toBeNull();
    expect(useNoteNumber()).toBeNull();
    expect(message()).toBe("Order number: 1–20 digits only — fix it or clear it.");
  });

  it("a pick hides it; Change back to the empty field brings it back", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await nudgeReady(user, "order #1041");
    await pickOrder(user);
    expect(orderLine()).toBe("Order 2044 · North Shop");
    expect(useNoteNumber()).toBeNull();

    await user.click(screen.getByRole("button", { name: "Change" }));
    await user.clear(orderField());
    expect(orderLine()).toBe(NUDGE_1041);
  });

  it("`Use 1041` fills the field; the line becomes the number to save; the Note is unchanged", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await nudgeReady(user, "order #1041");
    await user.click(within(footer()).getByRole("button", { name: "Use 1041" }));

    expect(orderField()).toHaveValue("1041");
    expect(orderLine()).toBe("Order number to save: 1041");
    expect(useNoteNumber()).toBeNull();
    expect(noteField()).toHaveValue("order #1041");
    await waitFor(() => expect(screen.getByTestId("order-number-status")).not.toHaveTextContent("Checking…"));
  });

  it("saving after `Use 1041`: `orderReference: \"1041\"` and the Note as typed, no `selectedExternalOrderId`", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await nudgeReady(user, "order #1041");
    await user.click(within(footer()).getByRole("button", { name: "Use 1041" }));
    await waitFor(() => expect(screen.getByTestId("order-number-status")).not.toHaveTextContent("Checking…"));

    const body = await submit(user);
    expect(body).toEqual({
      productId: 42,
      locationId: 2,
      delta: -3,
      intent: "order",
      orderReference: "1041",
      notes: "order #1041",
    });
    expect("selectedExternalOrderId" in body).toBe(false);
  });

  it("the nudge blocks nothing: Save is enabled while it shows, and saving untapped links nothing", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await nudgeReady(user, "order #1041");
    expect(useNoteNumber()).not.toBeNull();
    expect(removeThree()).toBeEnabled();
    expect(message()).toBeNull();

    await user.click(removeThree());
    await waitFor(() => expect(adjustCalls()).toHaveLength(1));
    const body = bodyOf(adjustCalls()[0]);
    expect(body).toEqual({ productId: 42, locationId: 2, delta: -3, intent: "order", notes: "order #1041" });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(toastSuccess.mock.calls[0]).toEqual(["Removed 3 units of AOD 2mg at Office — not linked to an order."]);
  });
});
