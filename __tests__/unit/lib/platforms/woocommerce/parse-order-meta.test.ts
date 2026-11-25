/**
 * Prod 2026-11-24: "Invalid WooCommerce order payload" at
 * line_items[n].meta_data[m].display_value: "Expected string, received object".
 *
 * WooCommerce's REST order line items carry meta_data entries whose
 * display_value is a COPY of the meta value, prepared for display: when a
 * plugin stores an array on a line item, display_value arrives as a JSON
 * object or array. The adapter's schema demanded a string, so ONE such meta row
 * rejected the whole order, on the scheduled sync (the order is skipped) and on
 * the webhook (400, delivery FAILED). The reader already ignored non-string
 * display values (adapter normalizeLineItem); the schema now matches it.
 */
import { WooCommerceAdapter } from "@/lib/platforms/woocommerce/adapter";

function order(lineItems: unknown[]) {
  return {
    id: 4242,
    order_key: "wc_order_test",
    number: "4242",
    status: "processing",
    date_created: "2026-11-24T10:00:00",
    date_created_gmt: "2026-11-24T16:00:00",
    currency: "USD",
    total: "50.00",
    customer_id: 0,
    billing: { first_name: "Test", last_name: "Buyer", email: "buyer@example.test" },
    line_items: lineItems,
  };
}

function line(id: number, meta: unknown[], extra: Record<string, unknown> = {}) {
  return {
    id,
    product_id: 100 + id,
    variation_id: 0,
    name: `Item ${id}`,
    sku: `SKU-${id}`,
    quantity: 1,
    price: 10,
    total: "10.00",
    meta_data: meta,
    ...extra,
  };
}

const adapter = new WooCommerceAdapter();

describe("WooCommerce order parsing: line-item meta display values of any type", () => {
  it("accepts an order whose line-item meta display_value is an OBJECT (the prod payload's shape)", () => {
    const payload = order([
      line(1, [{ id: 1, key: "_plain", value: "x", display_key: "_plain", display_value: "x" }]),
      line(2, [
        { id: 2, key: "_a", value: "a", display_key: "_a", display_value: "a" },
        { id: 3, key: "_bundle_data", value: { parent: 7, qty: 2 }, display_key: "_bundle_data", display_value: { parent: 7, qty: 2 } },
      ]),
    ]);
    const parsed = adapter.parseOrderWebhook(JSON.stringify(payload));
    expect(parsed.externalId).toBe("4242");
    expect(parsed.lineItems).toHaveLength(2);
  });

  it("accepts ARRAY, number, boolean and null display values", () => {
    const payload = order([
      line(1, [
        { id: 1, key: "_list", value: ["a", "b"], display_key: "_list", display_value: ["a", "b"] },
        { id: 2, key: "_n", value: 3, display_key: "_n", display_value: 3 },
        { id: 3, key: "_b", value: true, display_key: "_b", display_value: true },
        { id: 4, key: "_z", value: null, display_key: "_z", display_value: null },
      ]),
    ]);
    expect(adapter.parseOrderWebhook(JSON.stringify(payload)).lineItems).toHaveLength(1);
  });

  it("variant names still come from string display values only; an object display value never becomes a name", () => {
    const payload = order([
      line(
        1,
        [
          { id: 1, key: "pa_size", value: "10mg", display_key: "Size", display_value: "10 mg" },
          { id: 2, key: "pa_extra", value: { x: 1 }, display_key: "Extra", display_value: { x: 1 } },
        ],
        { variation_id: 55, name: "Tirz" },
      ),
    ]);
    const [item] = adapter.parseOrderWebhook(JSON.stringify(payload)).lineItems;
    expect(item.variantName).toBe("10 mg");
  });

  it("a readable (non-underscore) key with an OBJECT display value never becomes a variant name either", () => {
    // Exercises the display_key branch of the variant filter, not only the pa_ branch.
    const payload = order([
      line(
        1,
        [
          { id: 1, key: "pa_size", value: "10mg", display_key: "Size", display_value: "10 mg" },
          { id: 2, key: "Extra", value: { x: 1 }, display_key: "Extra", display_value: { x: 1 } },
        ],
        { variation_id: 55, name: "Tirz" },
      ),
    ]);
    const [item] = adapter.parseOrderWebhook(JSON.stringify(payload)).lineItems;
    expect(item.variantName).toBe("10 mg");
  });

  it("a genuinely invalid order is still rejected (the schema is not switched off)", () => {
    const bad = { ...order([line(1, [])]), id: "not-a-number" };
    expect(() => adapter.parseOrderWebhook(JSON.stringify(bad))).toThrow(/Invalid WooCommerce order payload/);
  });

  it("the meta entry schema itself is still enforced: a meta row without a key is rejected", () => {
    const bad = order([line(1, [{ id: 1, value: "x", display_value: "x" }])]);
    expect(() => adapter.parseOrderWebhook(JSON.stringify(bad))).toThrow(/Invalid WooCommerce order payload/);
  });
});
