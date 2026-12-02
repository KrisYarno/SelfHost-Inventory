/**
 * Facelift F0 FR2-1 (plan 2026-11-17-facelift-f0, REV 7) — the store's
 * `selectionSeq`, the SELECTION's generation.
 *
 * An order read captures it when it is issued and is stale once it has moved.
 * So every action that changes the selected order or the cart's source moves
 * it — including a re-selection of the SAME order, which an order-id check
 * could not tell apart — and `invalidateInFlightReads` moves it alone. The
 * cart's own edits (quantities, the bin, a hand line, the reference) are not a
 * new selection and leave it where it is.
 */

import { useWorkbench } from "@/hooks/use-workbench";
import type { ExternalOrder } from "@/types/external-orders";
import type { ProductWithQuantity } from "@/types/product";

type ExternalItem = NonNullable<ExternalOrder["items"]>[number];

const LINE = {
  id: "x-1",
  orderId: "ord-x",
  externalItemId: null,
  externalProductId: "wc-x-1",
  externalVariantId: null,
  name: "Widget 10mg",
  variantName: null,
  sku: null,
  quantity: 2,
  fulfilledQty: 0,
  price: 10,
  productLinkId: "pl-x-1",
  isMapped: true,
  productLink: { internalProductId: 501, internalProduct: { id: 501 } },
} as unknown as ExternalItem;

const ORDER = {
  id: "ord-x",
  companyId: "co-1",
  integrationId: "int-1",
  externalId: "9001",
  orderNumber: "9001",
  total: 1,
  customerName: "Ada L",
  internalStatus: "processing",
  items: [LINE],
} as unknown as ExternalOrder;

const ROWS = [{ id: 501, name: "Widget 10mg", currentQuantity: 10 }] as unknown as ProductWithQuantity[];

const seq = () => useWorkbench.getState().selectionSeq;
const store = () => useWorkbench.getState();

beforeEach(() => {
  store().clearOrder();
  useWorkbench.setState({ orderSource: "manual" });
  store().clearQueue();
});

describe("FR2-1 — selectionSeq moves with every new selection", () => {
  it.each<[string, () => void]>([
    ["selectExternalOrder", () => store().selectExternalOrder(ORDER, ROWS, 1)],
    ["clearExternalOrder", () => store().clearExternalOrder()],
    ["setOrderSource('manual')", () => store().setOrderSource("manual")],
    ["setOrderSource('wc-order')", () => store().setOrderSource("wc-order")],
    ["clearOrder", () => store().clearOrder()],
    ["invalidateInFlightReads", () => store().invalidateInFlightReads()],
  ])("%s bumps it by one", (_name, act) => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    const before = seq();
    act();
    expect(seq()).toBe(before + 1);
  });

  it("advanceQueue bumps it when it moves to the next order", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    store().addToQueue("NEXT-1");
    const before = seq();
    expect(store().advanceQueue()).toBe("NEXT-1");
    expect(seq()).toBe(before + 1);
  });

  it("selecting the SAME order again is a new selection", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    const first = seq();
    store().clearExternalOrder();
    store().selectExternalOrder(ORDER, ROWS, 1);
    expect(store().selectedExternalOrder?.id).toBe("ord-x");
    expect(seq()).toBe(first + 2);
  });

  it("invalidateInFlightReads changes nothing else", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    const { selectionSeq: before, ...rest } = store();
    store().invalidateInFlightReads();
    const { selectionSeq: after, ...restAfter } = store();
    expect(after).toBe(before + 1);
    expect(restAfter).toEqual(rest);
    expect(restAfter.orderItems).toBe(rest.orderItems);
    expect(restAfter.selectedExternalOrder).toBe(rest.selectedExternalOrder);
  });

  it("the cart's own edits are not a new selection", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    const before = seq();
    store().updateItemQuantity(501, 1, "x-1");
    store().addItem({ id: 777, name: "Manual Vial", currentQuantity: 9 } as unknown as ProductWithQuantity, 1, "manual");
    store().removeItem(777);
    store().setOrderReference("9001-b");
    store().setIsProcessing(true);
    store().setIsProcessing(false);
    store().addToQueue("Q-1");
    store().removeFromQueue(0);
    expect(seq()).toBe(before);
  });
});

describe("F3 S1 (plan M2-1) — beginOpen: an open is a new selection from the tap", () => {
  it("bumps it by one and returns the new generation", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    const before = seq();
    const returned = store().beginOpen();
    expect(returned).toBe(before + 1);
    expect(seq()).toBe(returned);
  });

  it("each open gets its own generation", () => {
    const first = store().beginOpen();
    const second = store().beginOpen();
    expect(second).toBe(first + 1);
  });

  it("puts the cart in store mode, from Manual", () => {
    expect(store().orderSource).toBe("manual");
    store().beginOpen();
    expect(store().orderSource).toBe("wc-order");
  });

  it("does NOT clear the cart: the order, its lines, its skipped lines and the reference stay until the build replaces them", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    store().addItem({ id: 777, name: "Manual Vial", currentQuantity: 9 } as unknown as ProductWithQuantity, 1, "manual");
    const { selectionSeq: before, ...rest } = store();
    store().beginOpen();
    const { selectionSeq: after, ...restAfter } = store();
    expect(after).toBe(before + 1);
    expect(restAfter).toEqual(rest);
    expect(restAfter.orderItems).toBe(rest.orderItems);
    expect(restAfter.selectedExternalOrder).toBe(rest.selectedExternalOrder);
    expect(restAfter.unmappedExternalItems).toBe(rest.unmappedExternalItems);
    expect(restAfter.orderReference).toBe("9001");
  });
});

describe("F3 S1 FR1 (B1) — restampOrderFacts: the order's facts, re-read as the dialog opens", () => {
  const FRESH = {
    state: "full",
    reasons: [],
    orderedUnits: 2,
    takenUnits: 2,
    owedUnits: 0,
    elsewhereUnits: 0,
    elsewhereByProduct: {},
    untrackedLines: 0,
  } as const;
  const deductionOf = () => ({ ...FRESH, reasons: [], elsewhereByProduct: {} });

  it("stamps the statuses and the deduction onto the selected order, under the SAME generation", () => {
    store().selectExternalOrder({ ...ORDER, nativeStatus: "processing" } as ExternalOrder, ROWS, 1);
    const before = seq();
    const deduction = deductionOf();
    expect(store().restampOrderFacts(before, "ord-x", { status: "cancelled", nativeStatus: "cancelled", deduction })).toBe(
      true
    );
    expect(seq()).toBe(before);
    expect(store().selectedExternalOrder).toMatchObject({
      id: "ord-x",
      status: "cancelled",
      nativeStatus: "cancelled",
      builtAtLocationId: 1,
      builtCartCount: 1,
    });
    expect(store().selectedExternalOrder?.deduction).toBe(deduction);
  });

  it("never rebuilds the cart: the lines (hand-added included), the skipped lines, the reference and the mode stay", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    store().updateItemQuantity(501, 1, "x-1");
    store().addItem({ id: 777, name: "Manual Vial", currentQuantity: 9 } as unknown as ProductWithQuantity, 1, "manual");
    const before = store();
    store().restampOrderFacts(seq(), "ord-x", { deduction: deductionOf() });
    const after = store();
    expect(after.orderItems).toBe(before.orderItems);
    expect(after.unmappedExternalItems).toBe(before.unmappedExternalItems);
    expect(after.orderReference).toBe(before.orderReference);
    expect(after.orderSource).toBe(before.orderSource);
  });

  it("a fact left out keeps its value (a failed read re-stamps only the deduction)", () => {
    store().selectExternalOrder({ ...ORDER, nativeStatus: "on-hold" } as ExternalOrder, ROWS, 1);
    store().restampOrderFacts(seq(), "ord-x", { deduction: deductionOf() });
    expect(store().selectedExternalOrder).toMatchObject({ status: "processing", nativeStatus: "on-hold" });
    // A null native status is a fact, not an absence.
    store().restampOrderFacts(seq(), "ord-x", { nativeStatus: null, deduction: deductionOf() });
    expect(store().selectedExternalOrder?.nativeStatus).toBeNull();
  });

  it.each<[string, () => void]>([
    ["the order was cleared", () => store().clearExternalOrder()],
    ["the order was selected again", () => store().selectExternalOrder(ORDER, ROWS, 1)],
    ["another open began", () => store().beginOpen()],
    ["the reads in flight were invalidated", () => store().invalidateInFlightReads()],
  ])("a stale answer does nothing (%s) and returns false", (_label, move) => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    const issued = seq();
    move();
    const before = store().selectedExternalOrder;
    expect(store().restampOrderFacts(issued, "ord-x", { status: "cancelled", deduction: deductionOf() })).toBe(false);
    expect(store().selectedExternalOrder).toBe(before);
  });

  it("an answer for another order does nothing, even under the current generation", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    const before = store().selectedExternalOrder;
    expect(store().restampOrderFacts(seq(), "ord-other", { status: "cancelled", deduction: deductionOf() })).toBe(false);
    expect(store().selectedExternalOrder).toBe(before);
  });
});

describe("F3 S1R-a FR2 (QA-1, QA-2) — the build's stamps: lines per product and the unit facts, kept by a re-stamp", () => {
  const LINE_B = { ...LINE, id: "x-2", externalProductId: "wc-x-2", productLinkId: "pl-x-2", quantity: 1 } as unknown as ExternalItem;
  const LINE_C = {
    ...LINE,
    id: "x-3",
    externalProductId: "wc-x-3",
    productLinkId: "pl-x-3",
    productLink: { internalProductId: 502, internalProduct: { id: 502 } },
  } as unknown as ExternalItem;
  const ROWS_2 = [...ROWS, { id: 502, name: "Gadget 5mg", currentQuantity: 4 }] as unknown as ProductWithQuantity[];
  const PARTLY = {
    state: "partly" as const,
    reasons: ["owed" as const],
    orderedUnits: 5,
    takenUnits: 1,
    owedUnits: 4,
    elsewhereUnits: 1,
    elsewhereByProduct: { 501: 1 },
    untrackedLines: 0,
  };

  it("builtLinesByProduct counts the store-order lines the build put in the cart, per product", () => {
    store().selectExternalOrder({ ...ORDER, items: [LINE, LINE_B, LINE_C] } as ExternalOrder, ROWS_2, 1);
    expect(store().orderItems.map((item) => item.fulfillmentItemId)).toEqual(["x-1", "x-2", "x-3"]);
    expect(store().selectedExternalOrder?.builtLinesByProduct).toEqual({ 501: 2, 502: 1 });
    // A line the build skipped (nothing in stock here) is not the cart's.
    store().selectExternalOrder({ ...ORDER, items: [LINE, LINE_C] } as ExternalOrder, [ROWS_2[0], { ...ROWS_2[1], currentQuantity: 0 }], 1);
    expect(store().selectedExternalOrder?.builtLinesByProduct).toEqual({ 501: 1 });
  });

  it("builtFacts carries the build's taken, elsewhere and owed units as they are", () => {
    store().selectExternalOrder(ORDER, ROWS, 1, PARTLY);
    expect(store().selectedExternalOrder?.builtFacts).toEqual({ takenUnits: 1, elsewhereUnits: 1, owedUnits: 4 });
  });

  it.each<[string, Parameters<ReturnType<typeof store>["selectExternalOrder"]>[3]]>([
    ["no deduction", undefined],
    [
      "an unknown deduction",
      { state: "unknown", reasons: ["read-failed"], orderedUnits: 0, takenUnits: null, owedUnits: null, elsewhereUnits: null, elsewhereByProduct: null, untrackedLines: 0 },
    ],
  ])("builtFacts is null for a build with %s", (_label, deduction) => {
    store().selectExternalOrder(ORDER, ROWS, 1, deduction);
    expect(store().selectedExternalOrder?.builtFacts).toBeNull();
  });

  it("a re-stamp keeps both stamps as built (it spreads the selected order); a rebuild re-stamps them", () => {
    store().selectExternalOrder({ ...ORDER, items: [LINE, LINE_C] } as ExternalOrder, ROWS_2, 1, PARTLY);
    const built = store().selectedExternalOrder!;
    store().restampOrderFacts(seq(), "ord-x", { deduction: { ...PARTLY, takenUnits: 2, owedUnits: 3 } });
    const restamped = store().selectedExternalOrder!;
    expect(restamped).not.toBe(built);
    expect(restamped.deduction?.takenUnits).toBe(2);
    expect(restamped.builtLinesByProduct).toBe(built.builtLinesByProduct);
    expect(restamped.builtFacts).toBe(built.builtFacts);
    expect(restamped.builtFacts).toEqual({ takenUnits: 1, elsewhereUnits: 1, owedUnits: 4 });

    // A rebuild (the location's stock, or the open again) is a new build: new stamps.
    store().selectExternalOrder({ ...ORDER, items: [LINE] } as ExternalOrder, ROWS_2, 1, { ...PARTLY, takenUnits: 2, owedUnits: 3 });
    expect(store().selectedExternalOrder?.builtLinesByProduct).toEqual({ 501: 1 });
    expect(store().selectedExternalOrder?.builtFacts).toEqual({ takenUnits: 2, elsewhereUnits: 1, owedUnits: 3 });
  });
});
