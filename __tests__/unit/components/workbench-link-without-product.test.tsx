/** @jest-environment jsdom */
//
// Facelift F3 S1R-a (spec §15.4; plan A6, F4, F5) — A LINK WITH NO PRODUCT,
// from the store to every surface that renders it. NOT an oracle: the three
// oracle suites stay byte-identical but for their copy constant.
//
// The line is built by the REAL zustand store (`selectExternalOrder`), so the
// pins cover the hook -> dialog and hook -> alert seams:
//   - detection (F5): `isMapped !== false`, a non-bundle link, and a null
//     `internalProductId`, tested after the bundle branch and before the
//     unmapped fallthrough; a bundle link with a null product stays a bundle;
//   - the dialog (F4): the line renders under its own label with its §15.2
//     tail, needs ONE tap, and then unlocks Complete (the dialog itself is
//     unchanged: the class is tap-required because it is not `bundle`);
//   - the alert (F4): the line renders, and is never offered Set up.

import * as React from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }),
}));
jest.mock("@/hooks/use-csrf", () => ({
  useCSRF: () => ({ token: "test-csrf", isLoading: false, error: null, refreshToken: jest.fn() }),
  withCSRFHeaders: (h: Record<string, string>) => ({ ...h, "x-csrf-token": "test-csrf" }),
}));
jest.mock("@/contexts/location-context", () => ({
  useLocation: () => ({ selectedLocationId: 1, locations: [{ id: 1, name: "Main" }] }),
}));
jest.mock("sonner", () => ({
  toast: { error: jest.fn(), warning: jest.fn(), success: jest.fn(), message: jest.fn() },
}));
jest.mock("next-auth/react", () => ({
  useSession: jest.fn(() => ({ data: { user: { isAdmin: true } } })),
}));
jest.mock("@/components/products/product-map-dialog", () => ({ ProductMapDialog: () => null }));

import { CompleteOrderDialog } from "@/components/workbench/complete-order-dialog";
import { UnmappedItemsAlert } from "@/components/workbench/unmapped-items-alert";
import { useWorkbench } from "@/hooks/use-workbench";
import { SKIPPED_LINE_COPY } from "@/lib/workbench/skipped-lines";
import type { ExternalOrder } from "@/types/external-orders";
import type { ProductWithQuantity } from "@/types/product";

type ExternalItem = NonNullable<ExternalOrder["items"]>[number];

const orderItem = (over: Partial<ExternalItem>): ExternalItem => ({
  id: "it-0",
  orderId: "ord-1",
  externalItemId: null,
  externalProductId: "wc-p-000",
  externalVariantId: null,
  name: "Item",
  variantName: null,
  sku: null,
  quantity: 1,
  fulfilledQty: 0,
  price: 10,
  productLinkId: null,
  isMapped: false,
  ...over,
});

const CART_ITEM = orderItem({
  id: "it-cart",
  name: "Widget In Stock",
  quantity: 2,
  isMapped: true,
  productLinkId: "pl-1",
  productLink: {
    id: "pl-1",
    internalProductId: 501,
    externalSku: null,
    externalTitle: null,
    internalProduct: { id: 501, name: "Widget In Stock", baseName: null, variant: null },
  },
});

/** A mapped, non-bundle link that names no internal product. */
const LINKED_TO_NOTHING = orderItem({
  id: "it-orphan",
  name: "Orphan Link 10mg",
  quantity: 3,
  fulfilledQty: 1,
  isMapped: true,
  externalProductId: "wc-p-303",
  productLinkId: "pl-9",
  productLink: { id: "pl-9", internalProductId: null, externalSku: null, externalTitle: null, isBundle: false },
});

const makeOrder = (items: ExternalItem[]): ExternalOrder =>
  ({
    id: "ord-1",
    companyId: "co-1",
    integrationId: "int-1",
    externalId: "9001",
    orderNumber: "9001",
    nativeStatus: "processing",
    internalStatus: "processing",
    total: 1,
    customerName: "Ada L",
    items,
  }) as unknown as ExternalOrder;

const LOADED_PRODUCTS = [{ id: 501, name: "Widget In Stock", currentQuantity: 10 }] as unknown as ProductWithQuantity[];

function seed(items: ExternalItem[]) {
  act(() => {
    useWorkbench.getState().selectExternalOrder(makeOrder(items), LOADED_PRODUCTS, 1);
  });
}

beforeEach(() => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ success: true }) }) as unknown as Response);
  act(() => {
    useWorkbench.getState().clearOrder();
  });
  localStorage.clear();
});

const classesOf = () =>
  useWorkbench.getState().unmappedExternalItems.map((item) => [item.externalItemId, item.class] as const);

// ---------------------------------------------------------------------------
// Detection (F5)
// ---------------------------------------------------------------------------

describe("F3 S1R-a (F5) — the store detects a link with no product", () => {
  it("a mapped, non-bundle link with a null product: `link-without-product`, its remaining quantity, never in the cart", () => {
    seed([CART_ITEM, LINKED_TO_NOTHING]);
    expect(classesOf()).toEqual([["it-orphan", "link-without-product"]]);
    expect(useWorkbench.getState().unmappedExternalItems[0]).toMatchObject({
      name: "Orphan Link 10mg",
      quantity: 2,
      externalProductId: "wc-p-303",
    });
    expect(useWorkbench.getState().orderItems.map((item) => item.fulfillmentItemId)).toEqual(["it-cart"]);
  });

  it("`isMapped` absent (not false) with such a link is the same class (`isMapped !== false`)", () => {
    seed([{ ...LINKED_TO_NOTHING, isMapped: undefined as unknown as boolean }]);
    expect(classesOf()).toEqual([["it-orphan", "link-without-product"]]);
  });

  it("an `internalProductId` that is undefined reads as null (`== null`)", () => {
    seed([
      {
        ...LINKED_TO_NOTHING,
        productLink: { ...LINKED_TO_NOTHING.productLink!, internalProductId: undefined as unknown as null },
      },
    ]);
    expect(classesOf()).toEqual([["it-orphan", "link-without-product"]]);
  });

  it("a BUNDLE link with a null product stays a bundle, and its copy never says to remove a link", () => {
    seed([
      {
        ...LINKED_TO_NOTHING,
        id: "it-kit",
        productLink: { ...LINKED_TO_NOTHING.productLink!, isBundle: true },
      },
    ]);
    expect(classesOf()).toEqual([["it-kit", "bundle"]]);
    expect(SKIPPED_LINE_COPY.bundle).not.toMatch(/remove|link/i);
  });

  it("`isMapped: false` is unmapped, whatever its link says (the unmapped fallthrough)", () => {
    seed([{ ...LINKED_TO_NOTHING, isMapped: false }]);
    expect(classesOf()).toEqual([["it-orphan", "unmapped"]]);
  });

  it("control: a link WITH a product is not this class", () => {
    seed([CART_ITEM]);
    expect(classesOf()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The dialog (F4): rendered, one tap, then Complete
// ---------------------------------------------------------------------------

describe("F3 S1R-a (F4) — the completion dialog renders the line, needs one tap, then unlocks Complete", () => {
  function renderDialog() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <CompleteOrderDialog open onOpenChange={jest.fn()} onSuccess={jest.fn()} />
      </QueryClientProvider>
    );
  }
  const completeButton = () => screen.getByRole("button", { name: "Complete & Fulfill" });

  it("its own label, its §15.2 tail, ONE tap target; Complete waits for it, then unlocks", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    seed([CART_ITEM, LINKED_TO_NOTHING]);
    renderDialog();

    expect(screen.getByText("Linked to nothing (1)")).toBeInTheDocument();
    expect(screen.getByText(SKIPPED_LINE_COPY["link-without-product"])).toBeInTheDocument();
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes).toHaveLength(1);
    const box = screen.getByRole("checkbox", { name: /Orphan Link 10mg/ });
    expect(box).toHaveAttribute("aria-checked", "false");
    expect(completeButton()).toBeDisabled();

    await user.click(box);
    expect(box).toHaveAttribute("aria-checked", "true");
    expect(completeButton()).toBeEnabled();
  });

  it("control: with no such line, nothing to tap (the pin above is not the cart line's)", () => {
    seed([CART_ITEM]);
    renderDialog();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(completeButton()).toBeEnabled();
  });
});

// ---------------------------------------------------------------------------
// The alert (F4): rendered, never offered Set up
// ---------------------------------------------------------------------------

describe("F3 S1R-a (F4) — the page alert renders the line the store built", () => {
  it("one sentence under 'Linked to nothing', the admin's way to the mappings screen, and no Set up", () => {
    seed([CART_ITEM, LINKED_TO_NOTHING]);
    render(<UnmappedItemsAlert items={useWorkbench.getState().unmappedExternalItems} integrationId="int-1" />);
    const group = screen.getByTestId("skipped-group-link-without-product");
    expect(within(group).getByText("Linked to nothing (1)")).toBeInTheDocument();
    expect(within(group).getByTestId("skipped-line-sentence")).toHaveTextContent(
      "Orphan Link 10mg ×2 is linked to nothing in stock. An admin needs to remove that link and set it up again."
    );
    expect(screen.queryByRole("button", { name: /^(map|set up)$/i })).toBeNull();
    expect(within(group).getByRole("link", { name: "Remove the link, then set it up" })).toHaveAttribute(
      "href",
      "/admin/product-mappings"
    );
  });
});
