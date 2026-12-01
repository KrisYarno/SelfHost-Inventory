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
//   - the note reads the latest stamp (F2, mixed ages); a re-stamp whose
//     unit facts changed refuses the order instead (FR2 QA-2): no notes;
//   - FR2 QA-1 (replacing FR1's whole-cart rule): M is defined only for a
//     product the build gave exactly ONE store line, still in the cart.
//     Binning a sibling of the product's line keeps it plain (FR1 CR-1 = OC-1
//     stays closed); binning ANOTHER product's line changes nothing here;
//   - FR1 CR-2, narrowed by FR2 (QA-1): a hand-added line of the product turns
//     off the instruction's TEXT only; M still measures the shortfall line.
// Display only: the cart's quantities never change (S3).

import * as React from "react";
import { act, render, screen, within } from "@testing-library/react";

jest.mock("sonner", () => ({
  toast: { error: jest.fn(), warning: jest.fn(), success: jest.fn(), message: jest.fn(), info: jest.fn() },
}));

import { OrderList, cartRowNotes, orderGates } from "@/components/workbench/order-list";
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

  it("[FR1 OC-6] the note is in the shortfall line's amber, not the bare text-warning-foreground", () => {
    seed([line("l-1", 501, 3)], { 501: 10 }, { 501: 1 });
    render(<OrderList />);
    const note = screen.getByTestId("cart-row-note");
    expect(note).toHaveClass("text-xs", "text-amber-700", "dark:text-amber-400");
    expect(note).not.toHaveClass("text-warning-foreground");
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
          // F3 S1R-a FR2 (mechanical): the build's one line of 501, so only
          // the missing neededQuantity keeps the note plain. FR3 (QA2-1): the
          // built facts are the deduction's own, so the orchestrator's
          // "no built facts, no instruction" rule is NOT what keeps it plain.
          builtLinesByProduct: { 501: 1 },
          builtFacts: {
            takenUnits: partly({ 501: 1 }).takenUnits,
            elsewhereUnits: partly({ 501: 1 }).elsewhereUnits,
            owedUnits: partly({ 501: 1 }).owedUnits,
          },
          status: "processing",
          nativeStatus: "processing",
          deduction: partly({ 501: 1 }),
        },
      });
    });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order"]);
  });

  it("[FR2 QA-2, REVERSED] a re-stamp that raises the covered units after the build changes the order's facts: refused, so no note", () => {
    // Before FR2 this pinned the note following the re-stamp ("3 already
    // covered for this order · remove it from this cart"). The covered units
    // rose because stock was taken out since the open (another operator, an
    // Adjust): the cart is stale, so the order is refused until it is opened
    // again, and a refused order has no row notes (QA-2).
    seed([line("l-1", 501, 3)], { 501: 10 }, { 501: 1 });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order · lower this to 2"]);

    const { selectionSeq } = useWorkbench.getState();
    act(() => {
      expect(useWorkbench.getState().restampOrderFacts(selectionSeq, "ord-1", { deduction: partly({ 501: 3 }) })).toBe(true);
    });
    expect(orderGates(useWorkbench.getState().selectedExternalOrder).refusal).toBe(
      "Stock for this order changed since you opened it. Clear it and open it again so the cart is current."
    );
    expect(notes()).toEqual([]);
    expect(screen.queryByTestId("order-deduction-band")).toBeNull();
  });

  it("mixed ages: with the unit facts unchanged, the note reads the latest stamp's covered units against the build's neededQuantity", () => {
    seed([line("l-1", 501, 3)], { 501: 10 }, { 501: 1 });
    render(<OrderList />);
    const { selectionSeq } = useWorkbench.getState();
    // Only elsewhereByProduct moves; taken, elsewhere and owed units are the build's.
    act(() => {
      useWorkbench.getState().restampOrderFacts(selectionSeq, "ord-1", { deduction: { ...partly({ 501: 3 }), elsewhereUnits: 1 } });
    });
    expect(orderGates(useWorkbench.getState().selectedExternalOrder).refusal).toBeNull();
    // neededQuantity (3) is the build's; the covered units (3) are the stamp's: M = 0.
    expect(notes()).toEqual(["3 already covered for this order · remove it from this cart"]);
  });

  it("[FR1 CR-2] a hand-added line of the product: no note on it, and the store line's note is plain (no instruction)", () => {
    // Before FR1 this pinned "lower this to 2": the instruction ignored the
    // hand-added unit, so following it could over-deduct (CR-2).
    seed([line("l-1", 501, 3)], { 501: 10 }, { 501: 1 });
    act(() => {
      useWorkbench.getState().addItem({ id: 501, name: "Product 501", currentQuantity: 10 } as unknown as ProductWithQuantity, 1, "manual");
    });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order"]);
    expect(document.body).not.toHaveTextContent(/lower this|remove it/);
  });

  it("[FR2 QA-1, CR-2 narrowed; REVERSED] a hand-added line of the product: the plain note, and the shortfall still measured against M", () => {
    // Before FR2 the hand-added line turned M off, so the shortfall fell back
    // to the line's need: "5 needed · 10 in stock here · 3 not in this cart"
    // beside a store line already lowered to M. Now only the text is off.
    // Needs 5, 3 covered: M = 2. The store line is lowered to 2.
    seed([line("l-1", 501, 5)], { 501: 10 }, { 501: 3 });
    act(() => {
      useWorkbench.getState().addItem({ id: 501, name: "Product 501", currentQuantity: 10 } as unknown as ProductWithQuantity, 1, "manual");
      useWorkbench.getState().updateItemQuantity(501, 2, "l-1");
    });
    render(<OrderList />);
    expect(notes()).toEqual(["3 already covered for this order"]);
    expect(screen.queryByText(SHORTFALL)).toBeNull();
  });

  it("[FR2 QA-1, CR-2 narrowed] beside a hand-added line, a store line below M shows the shortfall against M, not the line's need", () => {
    // Needs 5, 1 covered: M = 4. Only 3 in stock here, so the cart holds 3.
    seed([line("l-1", 501, 5)], { 501: 3 }, { 501: 1 });
    act(() => {
      useWorkbench.getState().addItem({ id: 501, name: "Product 501", currentQuantity: 3 } as unknown as ProductWithQuantity, 1, "manual");
    });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order"]);
    expect(screen.getByText("4 needed · 3 in stock here · 1 not in this cart")).toBeInTheDocument();
    expect(screen.queryByText(/^5 needed/)).toBeNull();
  });

  it("[FR1 CR-2] control: a hand-added line of ANOTHER product leaves the instruction", () => {
    seed([line("l-1", 501, 3)], { 501: 10, 502: 10 }, { 501: 1 });
    act(() => {
      useWorkbench.getState().addItem({ id: 502, name: "Product 502", currentQuantity: 10 } as unknown as ProductWithQuantity, 1, "manual");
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

describe("F3 S1R-a FR2 (QA-1; FR1 CR-1 = OC-1) — a binned store line: per product, from the build", () => {
  const INSTRUCTION = /lower this|remove it/;

  it("[CR-1 stays closed] two store lines of one product, the FIRST binned: the remaining line's note is plain, never 'remove' or 'lower'", () => {
    // Needs 2 and 4, 1 covered. Alone, the second line would read M = 3 and
    // "lower this to 3"; the build gave 501 two lines, so M is never defined.
    seed([line("l-1", 501, 2, { name: "First" }), line("l-2", 501, 4, { name: "Second" })], { 501: 10 }, { 501: 1 });
    expect(useWorkbench.getState().selectedExternalOrder?.builtLinesByProduct).toEqual({ 501: 2 });
    act(() => {
      useWorkbench.getState().removeItem(501, "l-1");
    });
    render(<OrderList />);
    expect(useWorkbench.getState().orderItems.map((item) => item.fulfillmentItemId)).toEqual(["l-2"]);
    expect(notes()).toEqual(["1 already covered for this order"]);
    expect(document.body).not.toHaveTextContent(INSTRUCTION);
    // M undefined: the shortfall line is as before S1R (the cart holds the line's need: none).
    expect(screen.queryByText(SHORTFALL)).toBeNull();
  });

  it("[CR-1 stays closed] the same with the SECOND line binned", () => {
    // Alone, the first line would read M = 1 and "lower this to 1".
    seed([line("l-1", 501, 2, { name: "First" }), line("l-2", 501, 4, { name: "Second" })], { 501: 10 }, { 501: 1 });
    act(() => {
      useWorkbench.getState().removeItem(501, "l-2");
    });
    render(<OrderList />);
    expect(useWorkbench.getState().orderItems.map((item) => item.fulfillmentItemId)).toEqual(["l-1"]);
    expect(notes()).toEqual(["1 already covered for this order"]);
    expect(document.body).not.toHaveTextContent(INSTRUCTION);
  });

  it("[QA-1, REVERSED] binning a DIFFERENT product's store line leaves this product's instruction", () => {
    // Before FR2 this pinned "every instruction off" (FR1's whole-cart rule,
    // "conservative, accepted"): QA-1 showed it switches a correct
    // instruction off.
    seed([line("l-1", 501, 3), line("l-2", 502, 2)], { 501: 10, 502: 10 }, { 501: 1 });
    const { unmount } = render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order · lower this to 2"]);
    unmount();

    act(() => {
      useWorkbench.getState().removeItem(502, "l-2");
    });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order · lower this to 2"]);
  });

  it("[QA-1, REVERSED] after a different product's bin, the shortfall is still measured against M", () => {
    // Before FR2 this pinned the line's need ("5 needed · 3 in stock here · 2
    // not in this cart"): M was undefined once any line was binned.
    // l-2 needs 5, 1 covered: M = 4; 3 in stock, so the cart holds 3.
    seed([line("l-1", 502, 1), line("l-2", 501, 5)], { 501: 3, 502: 10 }, { 501: 1 });
    act(() => {
      useWorkbench.getState().removeItem(502, "l-1");
    });
    render(<OrderList />);
    expect(notes()).toEqual(["1 already covered for this order"]);
    expect(screen.getByText("4 needed · 3 in stock here · 1 not in this cart")).toBeInTheDocument();
    expect(screen.queryByText(/^5 needed/)).toBeNull();
  });

  it("[QA-1] follow A's 'remove it from this cart': B keeps 'lower this to 1'", () => {
    // A needs 2, 2 covered: M = 0. B needs 3, 2 covered: M = 1 (the Q/A's probe D).
    seed([line("a", 501, 2), line("b", 502, 3)], { 501: 10, 502: 10 }, { 501: 2, 502: 2 });
    const { unmount } = render(<OrderList />);
    expect(notes()).toEqual([
      "2 already covered for this order · remove it from this cart",
      "2 already covered for this order · lower this to 1",
    ]);
    unmount();

    act(() => {
      useWorkbench.getState().removeItem(501, "a");
    });
    render(<OrderList />);
    expect(notes()).toEqual(["2 already covered for this order · lower this to 1"]);
    expect(screen.queryByText(SHORTFALL)).toBeNull();
  });

  it("[QA-1] lower B to 1 as told, then bin A as told: B shows neither a shortfall nor an instruction", () => {
    // The Q/A's probe A: before FR2, B's shortfall fell back to its need
    // ("3 needed · 10 in stock here · 2 not in this cart").
    seed([line("a", 501, 2), line("b", 502, 3)], { 501: 10, 502: 10 }, { 501: 2, 502: 2 });
    act(() => {
      useWorkbench.getState().updateItemQuantity(502, 1, "b");
    });
    act(() => {
      useWorkbench.getState().removeItem(501, "a");
    });
    render(<OrderList />);
    expect(notes()).toEqual(["2 already covered for this order"]);
    expect(document.body).not.toHaveTextContent(INSTRUCTION);
    expect(screen.queryByText(SHORTFALL)).toBeNull();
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
    expect(cartRowNotes([wc("a", 1, 2, 2)], null, [], { 1: 1 }).size).toBe(0);
  });

  it("first line only; the target per the rule; a product with nothing covered gets none", () => {
    const notesOf = cartRowNotes(
      [wc("a", 1, 2, 2), wc("b", 1, 1, 1), wc("c", 2, 4, 4), wc("d", 3, 1, 1)],
      { 1: 1, 2: 1, 3: 0 },
      [],
      { 1: 2, 2: 1, 3: 1 }
    );
    expect(Object.fromEntries(notesOf)).toEqual({
      a: { covered: 1, target: null, instruct: true },
      c: { covered: 1, target: 3, instruct: true },
    });
  });

  it("[FR2 QA-1, CR-2 narrowed; REVERSED] a manual line of the product turns off the instruction, not the target", () => {
    // FR1 turned the target off here (target: null), which also moved the
    // shortfall line back to the line's need.
    const notesOf = cartRowNotes(
      [wc("a", 1, 2, 2), wc("b", 1, 1, 1), wc("c", 2, 4, 4), wc("d", 3, 1, 1), manual(2)],
      { 1: 1, 2: 1, 3: 0 },
      [],
      { 1: 2, 2: 1, 3: 1 }
    );
    expect(Object.fromEntries(notesOf)).toEqual({
      a: { covered: 1, target: null, instruct: true },
      c: { covered: 1, target: 3, instruct: false },
    });
    // A manual line of another product leaves it.
    expect(Object.fromEntries(cartRowNotes([wc("c", 2, 4, 4), manual(9)], { 2: 1 }, [], { 2: 1 }))).toEqual({
      c: { covered: 1, target: 3, instruct: true },
    });
  });

  it("[FR2 QA-1, REVERSED] the target per product, from the build's count of its store lines", () => {
    // FR1 read one count for the whole cart: any binned line turned every
    // target off. Now another product's bin does not matter.
    const cart = [wc("c", 2, 4, 4), wc("e", 5, 1, 1)];
    expect(Object.fromEntries(cartRowNotes(cart, { 2: 1 }, [], { 2: 1, 5: 1 }))).toEqual({ c: { covered: 1, target: 3, instruct: true } });
    // Product 5's line binned (the build had it): product 2 keeps its target.
    expect(Object.fromEntries(cartRowNotes([wc("c", 2, 4, 4)], { 2: 1 }, [], { 2: 1, 5: 1 }))).toEqual({
      c: { covered: 1, target: 3, instruct: true },
    });
    // A store line the build put in the cart beside some other product's: unchanged.
    expect(Object.fromEntries(cartRowNotes(cart, { 2: 1 }, [], { 2: 1, 5: 1, 7: 2 }))).toEqual({ c: { covered: 1, target: 3, instruct: true } });
    // The build gave product 2 two lines (one since binned): off (CR-1 stays closed).
    expect(Object.fromEntries(cartRowNotes(cart, { 2: 1 }, [], { 2: 2, 5: 1 }))).toEqual({ c: { covered: 1, target: null, instruct: true } });
    // The build has no count for the product, or there is no build (no selected order): off.
    expect(Object.fromEntries(cartRowNotes(cart, { 2: 1 }, [], { 5: 1 }))).toEqual({ c: { covered: 1, target: null, instruct: true } });
    expect(Object.fromEntries(cartRowNotes(cart, { 2: 1 }, [], null))).toEqual({ c: { covered: 1, target: null, instruct: true } });
    // Manual lines are not the build's: they do not count toward it.
    expect(Object.fromEntries(cartRowNotes([...cart, manual(9)], { 2: 1 }, [], { 2: 1, 5: 1 }))).toEqual({
      c: { covered: 1, target: 3, instruct: true },
    });
  });

  it("a bundle-class skipped line turns every target off", () => {
    expect(Object.fromEntries(cartRowNotes([wc("c", 2, 4, 4)], { 2: 1 }, [bundle], { 2: 1 }))).toEqual({
      c: { covered: 1, target: null, instruct: true },
    });
  });

  it("M never goes below 0", () => {
    expect(Object.fromEntries(cartRowNotes([wc("c", 2, 1, 1)], { 2: 5 }, [], { 2: 1 }))).toEqual({ c: { covered: 5, target: 0, instruct: true } });
  });
});
