/**
 * F3 S1R-a FR3 (QA2-4, FD2-5): the "changed since it was opened" refusal
 * across a deploy or rollback boundary. An S1 server sends no `owedUnits`, so
 * one stamp may carry it and the other not. That is not a change in stock and
 * must not refuse; a real change in the other facts still does.
 */
import { orderGates } from "@/components/workbench/order-list";
import type { OrderDeduction } from "@/lib/reconciliation/order-deduction-state";
import type { SelectedExternalOrder } from "@/types/workbench";

const CHANGED = "Stock for this order changed since you opened it. Clear it and open it again so the cart is current.";

const deduction = (over: Partial<OrderDeduction> = {}): OrderDeduction => ({
  state: "partly",
  reasons: ["owed"],
  orderedUnits: 5,
  takenUnits: 2,
  elsewhereUnits: 2,
  elsewhereByProduct: { 501: 2 },
  untrackedLines: 0,
  owedUnits: 3,
  ...over,
});

const order = (built: SelectedExternalOrder["builtFacts"], now: OrderDeduction): SelectedExternalOrder => ({
  id: "ord-1",
  orderNumber: "9001",
  builtAtLocationId: 1,
  builtCartCount: 1,
  builtLinesByProduct: { 501: 1 },
  builtFacts: built,
  status: "processing",
  nativeStatus: "processing",
  deduction: now,
});

const BUILT = { takenUnits: 2, elsewhereUnits: 2, owedUnits: 3 };

describe("FR3 (QA2-4) — owed units absent on one side is not a change", () => {
  it("an S1 re-stamp (no owedUnits) against an S1R build: no refusal", () => {
    const { owedUnits: _omit, ...s1 } = deduction();
    expect(orderGates(order(BUILT, s1 as OrderDeduction)).refusal).toBeNull();
  });

  it("an S1R re-stamp against an S1 build (no owedUnits stamped): no refusal", () => {
    const { owedUnits: _omit, ...s1Built } = BUILT;
    expect(orderGates(order(s1Built as typeof BUILT, deduction())).refusal).toBeNull();
  });

  it("control: owed absent on one side, but taken units changed: refused", () => {
    const { owedUnits: _omit, ...s1 } = deduction({ takenUnits: 3, elsewhereUnits: 2 });
    expect(orderGates(order(BUILT, s1 as OrderDeduction)).refusal).toBe(CHANGED);
  });

  it("control (FD3-2): owed absent on the re-stamp, elsewhere units changed: refused", () => {
    const { owedUnits: _omit, ...s1 } = deduction({ elsewhereUnits: 3 });
    expect(orderGates(order(BUILT, s1 as OrderDeduction)).refusal).toBe(CHANGED);
  });

  it("control (FD3-2): owed absent on the BUILD side, taken units changed: refused", () => {
    const { owedUnits: _omit, ...s1Built } = BUILT;
    expect(orderGates(order(s1Built as typeof BUILT, deduction({ takenUnits: 3 }))).refusal).toBe(CHANGED);
  });

  it("control: owed known on both sides and different: refused", () => {
    expect(orderGates(order(BUILT, deduction({ owedUnits: 2 }))).refusal).toBe(CHANGED);
  });

  it("control: nothing changed: no refusal", () => {
    expect(orderGates(order(BUILT, deduction())).refusal).toBeNull();
  });
});
