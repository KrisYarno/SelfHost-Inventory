/** @jest-environment jsdom */
//
// Facelift F3 S1R-a (spec §15.5; plan A5, F2, F3, REV 2.1 FV-4, FV-7) — THE
// OPENED ORDER'S CART ROW NOTES, on the real cart (`OrderList` over the real
// zustand store).
//
//   - the note sits on the FIRST store-order line of each product only (PX-3),
//     from the stamped `elsewhereByProduct[p]`: "N already covered for this
//     order";
//   - M = max(0, neededQuantity − covered), defined only when (a) the product
//     has exactly one store-order line and (b) the order has no bundle line,
//     and the line carries `neededQuantity` (F2);
//   - "· lower this to M" (M ≥ 1) or "· remove it from this cart" (M = 0) only
//     while the cart holds MORE than M (F3 (c)); never "lower this to 0";
//   - the shortfall line is measured against M when M is defined, and hidden
//     once the cart holds M or more (FV-4); otherwise as before;
//   - the note follows a re-stamp that raises the covered units (F2, mixed ages).
// Display only: the cart's quantities never change (S3).

import * as React from "react";
import { act, render, screen, within } from "@testing-library/react";

jest.mock("sonner", () => ({
  toast: { error: jest.fn(), warning: jest.fn(), success: jest.fn(), message: jest.fn(), info: jest.fn() },
}));

import { OrderList, cartRowNotes } from "@/components/workbench/order-list";
import { useWorkbench } from "@/hooks/use-workbench";
import type { OrderDeduction } from "@/lib/reconciliation/order-deduction-state";
import type { ExternalOrder } from "@/types/external-orders";
import type { ProductWithQuantity } from "@/types/product";
import type { OrderItem, UnmappedExternalItem } from "@/types/workbench";

type ExternalItem = NonNullable<ExternalOrder["items"]>[number];

const line = (id: string, productId: number, quantity: number, over: Partial<ExternalItem> = {}) =>
  ({
    id,
    orderId: "ord-1",
    externalItemId: null,
    externalProductId: `wc-${id}`,
    externalVariantId: null,
    name: `Line ${id}`,
    variantName: null,
    sku: null,
    quantity,
    fulfilledQty: 0,
    price: 10,
    productLinkId: `pl-${id}`,
    isMapped: true,
    productLink: { internalProductId: productId, internalProduct: { id: productId } },
    ...over,
  }) as unknown as ExternalItem;

const BUNDLE_LINE = line("kit", 900, 1, {
  name: "Starter Kit",
  productLink: { internalProductId: 900, isBundle: true } as never,
});

const order = (items: ExternalItem[]): ExternalOrder =>
  ({
    id: "ord-1",
    companyId: "co-1",
    integrationId: "int-1",
    externalId: "9001",
    orderNumber: "9001",
    total: 1,
    customerName: "Ada L",
    internalStatus: "processing",
    nativeStatus: "processing",
    items,
  }) as unknown as ExternalOrder;

const products = (stock: Record<number, number>) =>
  Object.entries(stock).map(([id, currentQuantity]) => ({
    id: Number(id),
    name: `Product ${id}`,
    currentQuantity,
  })) as unknown as ProductWithQuantity[];

const partly = (elsewhereByProduct: Record<number, number>): OrderDeduction => ({
  state: "partly",
  reasons: ["owed"],
  orderedUnits: 10,
  takenUnits: 1,
  owedUnits: 9,
  elsewhereUnits: Object.values(elsewhereByProduct).reduce((a, b) => a + b, 0),
  elsewhereByProduct,
  untrackedLines: 0,
});

function seed(items: ExternalItem[], stock: Record<number, number>, covered: Record<number, number>) {
  act(() => {
    useWorkbench.getState().selectExternalOrder(order(items), products(stock), 1, partly(covered));
  });
}

beforeEach(() => {
  act(() => {
    useWorkbench.getState().clearOrder();
  });
  localStorage.clear();
});

const notes = () => screen.queryAllByTestId("cart-row-note").map((el) => el.textContent);
const SHORTFALL = /needed ·/;

describe("F3 S1R-a (F3) — the instruction: one store-order line, no bundle, the cart above M", () => {
  it("M >= 1: 'lower this to M'; the shortfall line stays hidden (the cart holds M or more)", () => {
    seed([line("l-1", 501, 3)], { 501: 10 }, { 501: 1 });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order · lower this to 2"]);
    expect(screen.queryByText(SHORTFALL)).toBeNull();
  });

  it("M = 0: 'remove it from this cart', never 'lower this to 0'", () => {
    seed([line("l-1", 501, 2)], { 501: 10 }, { 501: 2 });
    render(<OrderList />);
    expect(notes()).toEqual(["2 already covered for this order · remove it from this cart"]);
    expect(document.body).not.toHaveTextContent("lower this to 0");
  });

  it("the cart already at M: the plain note, and no shortfall", () => {
    seed([line("l-1", 501, 3)], { 501: 10 }, { 501: 1 });
    act(() => {
      useWorkbench.getState().updateItemQuantity(501, 2, "l-1");
    });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order"]);
    expect(screen.queryByText(SHORTFALL)).toBeNull();
  });

  it("the cart below M: the plain note, and the shortfall measured against M, not the line's need", () => {
    // Needs 5, 1 covered: M = 4. Only 3 in stock here, so the cart holds 3.
    seed([line("l-1", 501, 5)], { 501: 3 }, { 501: 1 });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order"]);
    expect(screen.getByText("4 needed · 3 in stock here · 1 not in this cart")).toBeInTheDocument();
    expect(screen.queryByText(/^5 needed/)).toBeNull();
  });

  it("the shortfall interplay: short of the line's need but above M, the instruction shows and the shortfall does not", () => {
    // Needs 5, 3 covered: M = 2. 3 in stock: the cart holds 3 (< 5, > 2).
    seed([line("l-1", 501, 5)], { 501: 3 }, { 501: 3 });
    render(<OrderList />);
    expect(notes()).toEqual(["3 already covered for this order · lower this to 2"]);
    expect(screen.queryByText(SHORTFALL)).toBeNull();
  });

  it("the cart's quantity never changes (S3): the note only says it", () => {
    seed([line("l-1", 501, 3)], { 501: 10 }, { 501: 1 });
    render(<OrderList />);
    expect(useWorkbench.getState().orderItems.map((item) => item.quantity)).toEqual([3]);
  });
});

describe("F3 S1R-a (A5, F3 (a)) — two store-order lines of one product: the note on the FIRST only, and plain", () => {
  it("one note, on the first line's row; no instruction; each line's shortfall as before", () => {
    seed([line("l-1", 501, 2, { name: "First" }), line("l-2", 501, 4, { name: "Second" })], { 501: 3 }, { 501: 1 });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order"]);
    const rows = screen.getAllByRole("heading", { name: "Product 501" }).map((h) => h.closest("div.rounded-xl") as HTMLElement);
    expect(within(rows[0]).getByTestId("cart-row-note")).toBeInTheDocument();
    expect(within(rows[1]).queryByTestId("cart-row-note")).toBeNull();
    // M is undefined: the second line (needs 4, 3 in stock) keeps today's shortfall.
    expect(within(rows[1]).getByText("4 needed · 3 in stock here · 1 not in this cart")).toBeInTheDocument();
  });
});

describe("F3 S1R-a (F3 (b), FV-7 (a)) — a bundle line on the order: the plain note, the shortfall as before", () => {
  it("no instruction while a bundle-class line is on the order", () => {
    seed([line("l-1", 501, 5), BUNDLE_LINE], { 501: 3 }, { 501: 1 });
    expect(useWorkbench.getState().unmappedExternalItems.map((item) => item.class)).toEqual(["bundle"]);
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order"]);
    // M undefined: measured against the line's need, as before.
    expect(screen.getByText("5 needed · 3 in stock here · 2 not in this cart")).toBeInTheDocument();
  });

  it("control: the same order without the bundle line gets the instruction's M", () => {
    seed([line("l-1", 501, 5)], { 501: 10 }, { 501: 1 });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order · lower this to 4"]);
  });
});

describe("F3 S1R-a (F2) — the note's target and its ages", () => {
  it("a store-order line without neededQuantity gets the plain note", () => {
    const item: OrderItem = {
      product: { id: 501, name: "Product 501", currentQuantity: 10 } as unknown as ProductWithQuantity,
      quantity: 3,
      fulfillmentItemId: "l-1",
      source: "wc-order",
    };
    act(() => {
      useWorkbench.setState({
        orderSource: "wc-order",
        orderItems: [item],
        unmappedExternalItems: [],
        selectedExternalOrder: {
          id: "ord-1",
          orderNumber: "9001",
          builtAtLocationId: 1,
          builtCartCount: 1,
          status: "processing",
          nativeStatus: "processing",
          deduction: partly({ 501: 1 }),
        },
      });
    });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order"]);
  });

  it("a re-stamp that raises the covered units after the build: the note follows the new value (mixed ages)", () => {
    seed([line("l-1", 501, 3)], { 501: 10 }, { 501: 1 });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order · lower this to 2"]);

    const { selectionSeq } = useWorkbench.getState();
    act(() => {
      expect(useWorkbench.getState().restampOrderFacts(selectionSeq, "ord-1", { deduction: partly({ 501: 3 }) })).toBe(true);
    });
    // neededQuantity (3) is the build's; the covered units (3) are the stamp's: M = 0.
    expect(notes()).toEqual(["3 already covered for this order · remove it from this cart"]);
  });

  it("a hand-added line of the product is not a store-order line: no note, and it does not count toward (a)", () => {
    seed([line("l-1", 501, 3)], { 501: 10 }, { 501: 1 });
    act(() => {
      useWorkbench.getState().addItem({ id: 501, name: "Product 501", currentQuantity: 10 } as unknown as ProductWithQuantity, 1, "manual");
    });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order · lower this to 2"]);
  });

  it("the words: 'covered', never 'deducted' or 'elsewhere' (a credit reads 'covered' too)", () => {
    seed([line("l-1", 501, 3), line("l-2", 502, 2)], { 501: 10, 502: 10 }, { 501: 1, 502: 2 });
    render(<OrderList />);
    for (const note of notes()) {
      expect(note).toMatch(/already covered for this order/);
      expect(note).not.toMatch(/deduct|elsewhere/i);
    }
    expect(notes()).toHaveLength(2);
  });
});

describe("cartRowNotes (pure) — keyed by the line's fulfillmentItemId", () => {
  const wc = (id: string, productId: number, quantity: number, neededQuantity?: number): OrderItem => ({
    product: { id: productId, name: `P${productId}`, currentQuantity: 10 } as unknown as ProductWithQuantity,
    quantity,
    fulfillmentItemId: id,
    source: "wc-order",
    ...(neededQuantity !== undefined ? { neededQuantity } : {}),
  });
  const manual = (productId: number): OrderItem => ({
    product: { id: productId, name: `P${productId}`, currentQuantity: 10 } as unknown as ProductWithQuantity,
    quantity: 1,
    source: "manual",
  });
  const bundle: UnmappedExternalItem = { name: "Kit", quantity: 1, class: "bundle" };

  it("null elsewhereByProduct (a refused or unknown order): no notes", () => {
    expect(cartRowNotes([wc("a", 1, 2, 2)], null, []).size).toBe(0);
  });

  it("first line only; the target per the rule; a product with nothing covered gets none", () => {
    const notesOf = cartRowNotes([wc("a", 1, 2, 2), wc("b", 1, 1, 1), wc("c", 2, 4, 4), wc("d", 3, 1, 1), manual(2)], { 1: 1, 2: 1, 3: 0 }, []);
    expect(Object.fromEntries(notesOf)).toEqual({
      a: { covered: 1, target: null },
      c: { covered: 1, target: 3 },
    });
  });

  it("a bundle-class skipped line turns every target off", () => {
    expect(Object.fromEntries(cartRowNotes([wc("c", 2, 4, 4)], { 2: 1 }, [bundle]))).toEqual({ c: { covered: 1, target: null } });
  });

  it("M never goes below 0", () => {
    expect(Object.fromEntries(cartRowNotes([wc("c", 2, 1, 1)], { 2: 5 }, []))).toEqual({ c: { covered: 5, target: 0 } });
  });
});
