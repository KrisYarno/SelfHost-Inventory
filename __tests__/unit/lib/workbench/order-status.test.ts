/**
 * @jest-environment node
 *
 * Facelift F3 S1, plan M1-1 — the ONE owner of the store-order status rules
 * (G1-23, G2s-6, G2s-13; REV 3 R2-9).
 *
 * Pins every row of the status-word table, both arms of `isEligibleStatus`
 * (native wins; the internal fallback), `orderGate` for each internal status,
 * and that `refunded` and `failed` gate as cancelled (OC-12). F3 S1 FR1
 * (CR1-3): the native status wins in the gate too, and both drift shapes are
 * pinned. F3 S1 FR4 (QA-3): internal `pending` under a native status with no
 * rule is `unknown-status`, named by its word, never "isn't paid yet".
 * F3 S1R-a1 (A1-1; spec §15.9): the queue's floor, its label (the floor's
 * UTC day, derived from the ISO string), the day arithmetic's one owner, and
 * that the module stays import-free.
 */

import * as fs from "fs";
import * as path from "path";

import {
  CANCELLED_NATIVE,
  CANCELLED_SENTENCE,
  DAY_MS,
  ORDER_LINKING_FROM,
  PAID_CUSTOM_STATUSES,
  PAID_NATIVE,
  QUEUE_STARTS_AT,
  QUEUE_STARTS_LABEL,
  RECENT_DAYS,
  UNPAID_ACK,
  UNPAID_NATIVE,
  WINDOW_DAYS,
  isEligibleStatus,
  orderGate,
  statusWord,
  unknownStatusAck,
} from "@/lib/workbench/order-status";

const pair = (internalStatus: string, nativeStatus: string) => ({ internalStatus, nativeStatus });

describe("the constants", () => {
  it("are the plan's exact lists and strings", () => {
    expect(PAID_CUSTOM_STATUSES).toEqual(["ready-pickup", "out-delivery"]);
    expect(PAID_NATIVE).toEqual(["processing", "completed", "ready-pickup", "out-delivery"]);
    expect(CANCELLED_NATIVE).toEqual(["cancelled", "refunded", "failed", "trash", "trashed"]);
    expect(UNPAID_NATIVE).toEqual(["pending", "on-hold", "checkout-draft", "awaiting-payment", "ldsp-queued"]);
    expect(ORDER_LINKING_FROM).toBe("2026-08-14");
    // F3 S1R-a: spec §15.2 "Cancelled refusal", verbatim.
    expect(CANCELLED_SENTENCE).toBe("This order was cancelled. There's nothing to take out.");
    expect(UNPAID_ACK).toBe("This order isn't paid yet.");
    // FR4 (QA-3); F3 S1R-a: spec §15.2 "Unknown status acknowledgement", verbatim.
    expect(unknownStatusAck("Shipped")).toBe('Woo shows this order as "Shipped". Check it in Woo before packing.');
  });
});

describe("statusWord — every row of the table", () => {
  it.each([
    ["processing", "Processing"],
    ["completed", "Completed in Woo"],
    ["on-hold", "On hold"],
    ["pending", "Pending payment"],
    ["checkout-draft", "Checkout draft"],
    ["ldsp-queued", "Queued"],
    ["ready-pickup", "Ready for pickup"],
    ["out-delivery", "Out for delivery"],
    ["cancelled", "Cancelled"],
    ["refunded", "Refunded"],
    ["failed", "Failed"],
    ["trash", "Deleted in Woo"],
    ["trashed", "Deleted in Woo"],
  ])("native %s reads %s", (native, word) => {
    expect(statusWord(pair("pending", native))).toBe(word);
  });

  it("is lowercased before the lookup", () => {
    expect(statusWord(pair("processing", "Out-Delivery"))).toBe("Out for delivery");
    expect(statusWord(pair("processing", "PROCESSING"))).toBe("Processing");
  });

  it("anything else: the native word, hyphens as spaces, first letter capitalised (R2-9)", () => {
    expect(statusWord(pair("pending", "awaiting-payment"))).toBe("Awaiting payment");
    expect(statusWord(pair("pending", "partially-shipped-now"))).toBe("Partially shipped now");
    expect(statusWord(pair("pending", "draft"))).toBe("Draft");
  });

  it("an Object.prototype spelling falls through to the generic rule, never a function", () => {
    expect(statusWord(pair("pending", "constructor"))).toBe("Constructor");
    expect(statusWord(pair("pending", "__proto__"))).toBe("__proto__");
  });

  it("an empty native status reads as an empty word (the schema makes it non-null)", () => {
    expect(statusWord(pair("pending", ""))).toBe("");
  });
});

describe("isEligibleStatus — native wins, then the internal fallback (R2-9)", () => {
  it.each(["processing", "completed", "ready-pickup", "out-delivery"])(
    "native %s is paid whatever the internal status says",
    (native) => {
      for (const internal of ["pending", "processing", "fulfilled", "cancelled"]) {
        expect(isEligibleStatus(pair(internal, native))).toBe(true);
      }
    },
  );

  it("the copy's internal 'pending' with native 'processing' reads as paid", () => {
    expect(isEligibleStatus(pair("pending", "processing"))).toBe(true);
  });

  it.each(["cancelled", "refunded", "failed", "trash", "trashed"])(
    "native %s is not paid even when the internal status says processing or fulfilled",
    (native) => {
      expect(isEligibleStatus(pair("processing", native))).toBe(false);
      expect(isEligibleStatus(pair("fulfilled", native))).toBe(false);
    },
  );

  it("an unruled native status falls back to the internal one: processing and fulfilled are paid", () => {
    expect(isEligibleStatus(pair("processing", "some-gateway-state"))).toBe(true);
    expect(isEligibleStatus(pair("fulfilled", "some-gateway-state"))).toBe(true);
    expect(isEligibleStatus(pair("pending", "some-gateway-state"))).toBe(false);
    expect(isEligibleStatus(pair("cancelled", "some-gateway-state"))).toBe(false);
  });

  it.each(["pending", "on-hold", "checkout-draft", "awaiting-payment", "ldsp-queued"])(
    "native %s is not paid whatever the internal status says (FR1, CR1-3)",
    (native) => {
      for (const internal of ["pending", "processing", "fulfilled", "cancelled"]) {
        expect(isEligibleStatus(pair(internal, native))).toBe(false);
      }
    },
  );

  it("every comparison is lowercased, on both statuses", () => {
    expect(isEligibleStatus(pair("pending", "Out-Delivery"))).toBe(true);
    expect(isEligibleStatus(pair("PROCESSING", "Some-State"))).toBe(true);
    expect(isEligibleStatus(pair("processing", "REFUNDED"))).toBe(false);
  });

  it("a missing native status at runtime reads as 'no rule', never throws", () => {
    const loose = { internalStatus: "processing", nativeStatus: undefined as unknown as string };
    expect(isEligibleStatus(loose)).toBe(true);
    expect(orderGate(loose)).toBe("ok");
    expect(statusWord(loose)).toBe("");
  });
});

describe("FR1 (CR1-3) — the two drift shapes: the native status wins in BOTH rules", () => {
  it("native processing over internal cancelled: eligible, and the gate is ok", () => {
    expect(isEligibleStatus(pair("cancelled", "processing"))).toBe(true);
    expect(orderGate(pair("cancelled", "processing"))).toBe("ok");
  });

  it("native on-hold over internal processing: not eligible, and the gate is unpaid", () => {
    expect(isEligibleStatus(pair("processing", "on-hold"))).toBe(false);
    expect(orderGate(pair("processing", "on-hold"))).toBe("unpaid");
  });

  it("the two rules never disagree on a paid, cancelled or unpaid native status", () => {
    for (const internal of ["pending", "processing", "fulfilled", "cancelled"]) {
      for (const native of PAID_NATIVE) expect([isEligibleStatus(pair(internal, native)), orderGate(pair(internal, native))]).toEqual([true, "ok"]);
      for (const native of CANCELLED_NATIVE) expect([isEligibleStatus(pair(internal, native)), orderGate(pair(internal, native))]).toEqual([false, "cancelled"]);
      for (const native of UNPAID_NATIVE) expect([isEligibleStatus(pair(internal, native)), orderGate(pair(internal, native))]).toEqual([false, "unpaid"]);
    }
  });
});

describe("orderGate — for each internal status", () => {
  it("internal pending: unpaid under an unpaid native, ok under a paid one, cancelled under a cancel one", () => {
    expect(orderGate(pair("pending", "pending"))).toBe("unpaid");
    expect(orderGate(pair("pending", "on-hold"))).toBe("unpaid");
    expect(orderGate(pair("pending", "checkout-draft"))).toBe("unpaid");
    expect(orderGate(pair("pending", "awaiting-payment"))).toBe("unpaid");
    expect(orderGate(pair("pending", "ldsp-queued"))).toBe("unpaid");
    expect(orderGate(pair("pending", "out-delivery"))).toBe("ok");
    expect(orderGate(pair("pending", "ready-pickup"))).toBe("ok");
    expect(orderGate(pair("pending", "processing"))).toBe("ok");
    expect(orderGate(pair("pending", "cancelled"))).toBe("cancelled");
  });

  it("internal processing: ok, unless the native status says unpaid or cancelled", () => {
    expect(orderGate(pair("processing", "processing"))).toBe("ok");
    expect(orderGate(pair("processing", "some-gateway-state"))).toBe("ok");
    expect(orderGate(pair("processing", "pending"))).toBe("unpaid");
  });

  it("internal fulfilled: ok", () => {
    expect(orderGate(pair("fulfilled", "completed"))).toBe("ok");
    expect(orderGate(pair("fulfilled", "some-gateway-state"))).toBe("ok");
  });

  it("internal cancelled: cancelled under a cancel native or one with no rule; a ruled native status wins (FR1)", () => {
    expect(orderGate(pair("cancelled", "cancelled"))).toBe("cancelled");
    expect(orderGate(pair("cancelled", "some-gateway-state"))).toBe("cancelled");
    expect(orderGate(pair("cancelled", "processing"))).toBe("ok");
    expect(orderGate(pair("cancelled", "on-hold"))).toBe("unpaid");
  });

  it("an unruled native status falls back to the internal one: pending is unknown-status (FR4, QA-3), anything else ok", () => {
    expect(orderGate(pair("pending", "some-gateway-state"))).toBe("unknown-status");
    expect(orderGate(pair("fulfilled", "some-gateway-state"))).toBe("ok");
    expect(orderGate(pair("processing", ""))).toBe("ok");
    // An EMPTY native status is no word Woo showed, so there is none to name:
    // internal pending keeps the unpaid gate (the orderGate doc comment).
    expect(orderGate(pair("pending", ""))).toBe("unpaid");
  });

  it("refunded and failed map to cancelled (OC-12), as do trash and trashed", () => {
    for (const native of ["refunded", "failed", "trash", "trashed"]) {
      expect(orderGate(pair("cancelled", native))).toBe("cancelled");
      expect(orderGate(pair("processing", native))).toBe("cancelled");
      expect(orderGate(pair("pending", native))).toBe("cancelled");
    }
  });

  it("is lowercased", () => {
    expect(orderGate(pair("CANCELLED", "some-gateway-state"))).toBe("cancelled");
    expect(orderGate(pair("PENDING", "Some-State"))).toBe("unknown-status");
    expect(orderGate(pair("pending", "On-Hold"))).toBe("unpaid");
    expect(orderGate(pair("pending", "Refunded"))).toBe("cancelled");
  });
});

describe("FR4 (QA-3) — a native status with no rule is not called unpaid", () => {
  // `deriveInternalStatus` maps every Woo status it does not know to internal
  // pending, so that pair is what the sync writes for these.
  it.each<[string, string]>([
    ["shipped", "Shipped"],
    ["draft", "Draft"],
    ["partially-refunded", "Partially refunded"],
  ])("native %s over internal pending: unknown-status, named %s; still not eligible", (native, word) => {
    expect(orderGate(pair("pending", native))).toBe("unknown-status");
    expect(statusWord(pair("pending", native))).toBe(word);
    expect(unknownStatusAck(statusWord(pair("pending", native)))).toBe(
      `Woo shows this order as "${word}". Check it in Woo before packing.`,
    );
    // isEligibleStatus is unchanged: never in To pack, only in Show all.
    expect(isEligibleStatus(pair("pending", native))).toBe(false);
  });

  it("on-hold (a ruled unpaid status) over internal pending is still unpaid, as is every UNPAID_NATIVE status", () => {
    expect(orderGate(pair("pending", "on-hold"))).toBe("unpaid");
    for (const native of UNPAID_NATIVE) expect(orderGate(pair("pending", native))).toBe("unpaid");
  });

  it("the same unruled statuses under a paid or cancelled internal status keep their fallback", () => {
    for (const native of ["shipped", "draft", "partially-refunded"]) {
      expect(orderGate(pair("processing", native))).toBe("ok");
      expect(orderGate(pair("fulfilled", native))).toBe("ok");
      expect(orderGate(pair("cancelled", native))).toBe("cancelled");
    }
  });
});

describe("[F3 S1R-a1] the queue starts at deploy (A1-1; spec §15.9)", () => {
  const MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];

  it("the floor is the plan's instant: midnight UTC on 2 December 2026", () => {
    expect(QUEUE_STARTS_AT).toBe("2026-12-02T00:00:00.000Z");
    // A real instant, and its ISO form round-trips (no local-time reading).
    expect(new Date(QUEUE_STARTS_AT).toISOString()).toBe(QUEUE_STARTS_AT);
  });

  it("the label names the floor's UTC day, derived from the ISO string", () => {
    const match = /^(\d{4})-(\d{2})-(\d{2})T00:00:00\.000Z$/.exec(QUEUE_STARTS_AT);
    // Midnight UTC, so the whole labelled day is on or after the floor's instant.
    expect(match).not.toBeNull();
    const [, year, month, day] = match!;
    expect(QUEUE_STARTS_LABEL).toBe(`${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`);
    expect(QUEUE_STARTS_LABEL).toBe("2 December 2026");
  });

  it("the day arithmetic's one owner: a day, To pack's 7 and the population's 90", () => {
    expect(DAY_MS).toBe(86_400_000);
    expect(RECENT_DAYS).toBe(7);
    expect(WINDOW_DAYS).toBe(90);
  });

  it("the module stays import-free (to-pack-copy.ts, a client module, imports it)", () => {
    const text = fs.readFileSync(path.join(__dirname, "../../../../lib/workbench/order-status.ts"), "utf8");
    expect(text.length).toBeGreaterThan(500);
    expect(text).not.toMatch(/^\s*import\s/m);
    expect(text).not.toMatch(/require\(/);
  });
});
