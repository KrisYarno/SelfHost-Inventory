/**
 * Facelift F3 S1R-b (plan B-11 as amended by REV 2 R2-1; REV 2.1 FV-3, FV-15)
 * — the store's `orderLines` stamp, for the Order details panel's Items.
 *
 *   - `selectExternalOrder` stamps EVERY stored line, in the order's own order:
 *     `{ itemId, name, quantity, skippedClass }`, with the ORDERED quantity
 *     (FV-15), never the remainder;
 *   - a fully fulfilled line is stamped too, with `skippedClass: null` (FV-3:
 *     it gives no reason);
 *   - a line that went into the cart is `null`; a skipped one carries the
 *     class its build branch recorded (each of the five);
 *   - nothing else moves: the cart and the skipped lines are what they were;
 *   - `restampOrderFacts` keeps it (it spreads the current order), and a stale
 *     re-stamp changes nothing.
 */

import { useWorkbench } from "@/hooks/use-workbench";
import { UNKNOWN_DEDUCTION } from "@/lib/reconciliation/order-deduction-state";
import type { ExternalOrder } from "@/types/external-orders";
import type { ProductWithQuantity } from "@/types/product";

type ExternalItem = NonNullable<ExternalOrder["items"]>[number];

/** A stored line, mapped to product 501 by default. */
function line(overrides: Record<string, unknown>): ExternalItem {
  return {
    id: "l-x",
    orderId: "ord-x",
    externalItemId: null,
    externalProductId: "wc-x",
    externalVariantId: null,
    name: "Widget 10mg",
    variantName: null,
    sku: null,
    quantity: 2,
    fulfilledQty: 0,
    price: 10,
    productLinkId: "pl-x",
    isMapped: true,
    productLink: { internalProductId: 501, internalProduct: { id: 501 }, isBundle: false },
    ...overrides,
  } as unknown as ExternalItem;
}

const LINES: ExternalItem[] = [
  // In the cart (product 501, stock 10).
  line({ id: "l-cart", name: "Widget 10mg", quantity: 3, fulfilledQty: 1 }),
  // Fully fulfilled: skipped by the build, still one of the order's items.
  line({ id: "l-done", name: "Done 5mg", quantity: 2, fulfilledQty: 2 }),
  // Never mapped.
  line({ id: "l-unmapped", name: "Mystery 5mg", quantity: 4, isMapped: false, productLink: null, productLinkId: null }),
  // A link with no product.
  line({
    id: "l-nolink",
    name: "Orphan 10mg",
    quantity: 1,
    productLink: { internalProductId: null, internalProduct: null, isBundle: false },
  }),
  // A bundle.
  line({ id: "l-bundle", name: "Kit", quantity: 1, productLink: { internalProductId: null, internalProduct: null, isBundle: true } }),
  // Mapped to a product the stock rows do not hold.
  line({ id: "l-unavail", name: "Gone 1mg", quantity: 2, productLink: { internalProductId: 999, internalProduct: { id: 999 }, isBundle: false } }),
  // Mapped to a product with none in stock here.
  line({ id: "l-oos", name: "Empty 2mg", quantity: 5, productLink: { internalProductId: 502, internalProduct: { id: 502 }, isBundle: false } }),
];

const ORDER = {
  id: "ord-x",
  companyId: "co-1",
  integrationId: "int-1",
  externalId: "9001",
  orderNumber: "9001",
  total: 1,
  customerName: "Ada L",
  internalStatus: "processing",
  nativeStatus: "processing",
  items: LINES,
} as unknown as ExternalOrder;

const ROWS = [
  { id: 501, name: "Widget 10mg", currentQuantity: 10 },
  { id: 502, name: "Empty 2mg", currentQuantity: 0 },
] as unknown as ProductWithQuantity[];

const store = () => useWorkbench.getState();

beforeEach(() => {
  store().clearOrder();
  useWorkbench.setState({ orderSource: "manual" });
});

const EXPECTED_LINES = [
  { itemId: "l-cart", name: "Widget 10mg", quantity: 3, skippedClass: null },
  { itemId: "l-done", name: "Done 5mg", quantity: 2, skippedClass: null },
  { itemId: "l-unmapped", name: "Mystery 5mg", quantity: 4, skippedClass: "unmapped" },
  { itemId: "l-nolink", name: "Orphan 10mg", quantity: 1, skippedClass: "link-without-product" },
  { itemId: "l-bundle", name: "Kit", quantity: 1, skippedClass: "bundle" },
  { itemId: "l-unavail", name: "Gone 1mg", quantity: 2, skippedClass: "unavailable" },
  { itemId: "l-oos", name: "Empty 2mg", quantity: 5, skippedClass: "out-of-stock" },
];

describe("[S1R-b B-11, R2-1] selectExternalOrder stamps every stored line", () => {
  it("every line, in order, with its ORDERED quantity and the class its build branch recorded", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    expect(store().selectedExternalOrder?.orderLines).toEqual(EXPECTED_LINES);
  });

  it("exactly four keys per line (no productId, no fulfilledQty: R2-1)", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    for (const stamped of store().selectedExternalOrder?.orderLines ?? []) {
      expect(Object.keys(stamped).sort()).toEqual(["itemId", "name", "quantity", "skippedClass"]);
    }
  });

  it("[FV-3] a fully fulfilled line is stamped with skippedClass null, and the build still skips it", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    expect(store().selectedExternalOrder?.orderLines?.[1]).toEqual({
      itemId: "l-done",
      name: "Done 5mg",
      quantity: 2,
      skippedClass: null,
    });
    expect(store().orderItems.map((item) => item.fulfillmentItemId)).not.toContain("l-done");
    expect(store().unmappedExternalItems.map((item) => item.externalItemId)).not.toContain("l-done");
  });

  it("no cart behaviour changes: the cart and the skipped lines are the build's own", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    expect(
      store().orderItems.map((item) => ({ id: item.fulfillmentItemId, qty: item.quantity, needed: item.neededQuantity }))
    ).toEqual([{ id: "l-cart", qty: 2, needed: 2 }]);
    expect(store().unmappedExternalItems.map((item) => [item.externalItemId, item.class, item.quantity])).toEqual([
      ["l-unmapped", "unmapped", 4],
      ["l-nolink", "link-without-product", 1],
      ["l-bundle", "bundle", 1],
      ["l-unavail", "unavailable", 2],
      ["l-oos", "out-of-stock", 5],
    ]);
    expect(store().selectedExternalOrder?.builtCartCount).toBe(1);
  });

  it("an order with no items stamps an empty list", () => {
    store().selectExternalOrder({ ...ORDER, items: undefined } as unknown as ExternalOrder, ROWS, 1);
    expect(store().selectedExternalOrder?.orderLines).toEqual([]);
  });

  it("a rebuild stamps the lines again, from the order it was given", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    store().selectExternalOrder({ ...ORDER, items: [LINES[0]] } as unknown as ExternalOrder, ROWS, 1);
    expect(store().selectedExternalOrder?.orderLines).toEqual([EXPECTED_LINES[0]]);
  });
});

describe("[S1R-b B-11] restampOrderFacts keeps orderLines", () => {
  it("a re-stamp (a failed read's unknown deduction) leaves the lines exactly as stamped", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    const before = store().selectedExternalOrder?.orderLines;
    const seq = store().selectionSeq;
    expect(store().restampOrderFacts(seq, "ord-x", { deduction: UNKNOWN_DEDUCTION("read-failed") })).toBe(true);
    expect(store().selectedExternalOrder?.deduction).toEqual(UNKNOWN_DEDUCTION("read-failed"));
    expect(store().selectedExternalOrder?.orderLines).toBe(before);
    expect(store().selectedExternalOrder?.orderLines).toEqual(EXPECTED_LINES);
  });

  it("a re-stamp with statuses keeps them too", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    const seq = store().selectionSeq;
    store().restampOrderFacts(seq, "ord-x", {
      status: "cancelled",
      nativeStatus: "cancelled",
      deduction: UNKNOWN_DEDUCTION("match-error"),
    });
    expect(store().selectedExternalOrder?.status).toBe("cancelled");
    expect(store().selectedExternalOrder?.orderLines).toEqual(EXPECTED_LINES);
  });

  it("a stale re-stamp changes nothing", () => {
    store().selectExternalOrder(ORDER, ROWS, 1);
    const seq = store().selectionSeq;
    store().invalidateInFlightReads();
    expect(store().restampOrderFacts(seq, "ord-x", { deduction: UNKNOWN_DEDUCTION("read-failed") })).toBe(false);
    expect(store().selectedExternalOrder?.orderLines).toEqual(EXPECTED_LINES);
  });
});
