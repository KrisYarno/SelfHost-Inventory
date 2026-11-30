/**
 * THE SHARED BUILDER for `GET /api/workbench/queue` replies (facelift F3 S1,
 * plan M1-4; OC-5). The route suite and every client suite (M2's open path,
 * M3's list) build their replies HERE, never by hand, so a seam change breaks
 * one file at compile time instead of a dozen hand-rolled shapes at run time.
 *
 * Every builder is typed by `types/workbench-queue.ts`, and the KEY ALLOWLISTS
 * below are checked against those types at compile time (`exactKeys`): a key
 * the type gains or loses fails `tsc` here until the allowlist says so. The
 * route suite compares each reply's key set to them in all four modes.
 *
 * Not a test suite (the root jest config ignores `__tests__/fixtures/`).
 */

import type { OrderDeduction } from "@/lib/reconciliation/order-deduction-state";
import type {
  DeductionWord,
  QueueAllReply,
  QueueListReply,
  QueueOrderReply,
  QueueRow,
} from "@/types/workbench-queue";

export const FIXTURE_GENERATED_AT = "2026-11-24T12:00:00.000Z";

/** The plan's exact definition strings (M1-5). */
export const FIXTURE_DEFINITIONS: QueueListReply["definitions"] = {
  toPack: "Paid orders from the last 7 days with no deduction linked to them in this app.",
  partly:
    "Orders from the last 90 days where some lines have a deduction linked here and some do not, or a line can't be tracked here.",
  older: "Paid orders from 8 to 90 days ago with no deduction linked to them in this app.",
};

// ---------------------------------------------------------------------------
// Key allowlists, exhaustive against the seam types at compile time
// ---------------------------------------------------------------------------

/**
 * `exactKeys<T>()([...])` compiles only when the list names EVERY key of `T`
 * (a missing one is a type error naming it) and nothing else (`keyof T`).
 */
function exactKeys<T>() {
  return <const K extends readonly (keyof T & string)[]>(
    keys: K & ([Exclude<keyof T, K[number]>] extends [never] ? unknown : { readonly missingKeys: Exclude<keyof T, K[number]> }),
  ): readonly string[] => Object.freeze([...keys]);
}

/** Every key of a `QueueRow`, in the type's order. */
const ROW_KEYS = [
  "id",
  "orderNumber",
  "store",
  "internalStatus",
  "nativeStatus",
  "customerName",
  "createdAt",
  "lineCount",
  "unitCount",
  "undeductibleLineCount",
  "bucket",
  "deduction",
  "beforeLinking",
] as const;

export const QUEUE_ROW_KEYS = exactKeys<QueueRow>()(ROW_KEYS);

export const QUEUE_STORE_KEYS = exactKeys<QueueRow["store"]>()(["integrationId", "name"] as const);

export const QUEUE_DEDUCTION_KEYS = exactKeys<QueueRow["deduction"]>()([
  "state",
  "reasons",
  "orderedUnits",
  "takenUnits",
  "elsewhereUnits",
  "untrackedLines",
] as const);

export const QUEUE_LIST_REPLY_KEYS = exactKeys<QueueListReply>()([
  "scope",
  "generatedAt",
  "counts",
  "countsAreLowerBounds",
  "definitions",
  "truncated",
  "orders",
] as const);

export const QUEUE_COUNTS_KEYS = exactKeys<NonNullable<QueueListReply["counts"]>>()([
  "toPack",
  "partly",
  "older",
] as const);

export const QUEUE_DEFINITIONS_KEYS = exactKeys<QueueListReply["definitions"]>()([
  "toPack",
  "partly",
  "older",
] as const);

export const QUEUE_ALL_REPLY_KEYS = exactKeys<QueueAllReply>()([
  "scope",
  "generatedAt",
  "orders",
  "hasMore",
  "nextCursor",
] as const);

export const QUEUE_ALL_ROW_KEYS = exactKeys<QueueAllReply["orders"][number]>()([
  ...ROW_KEYS,
  "deductionWord",
] as const);

export const QUEUE_ORDER_REPLY_KEYS = exactKeys<QueueOrderReply>()(["scope", "generatedAt", "order"] as const);

export const QUEUE_ORDER_ROW_KEYS = exactKeys<QueueOrderReply["order"]>()([
  ...ROW_KEYS,
  "elsewhereByProduct",
] as const);

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

export function makeQueueDeduction(
  overrides: Partial<Omit<OrderDeduction, "elsewhereByProduct">> = {},
): Omit<OrderDeduction, "elsewhereByProduct"> {
  return {
    state: "none",
    reasons: [],
    orderedUnits: 2,
    takenUnits: 0,
    elsewhereUnits: 0,
    untrackedLines: 0,
    ...overrides,
  };
}

export function makeQueueRow(overrides: Partial<QueueRow> = {}): QueueRow {
  return {
    id: "order-1",
    orderNumber: "9001",
    store: { integrationId: "integration-1", name: "Test Store" },
    internalStatus: "processing",
    nativeStatus: "processing",
    customerName: "Ada L",
    createdAt: "2026-11-23T09:00:00.000Z",
    lineCount: 1,
    unitCount: 2,
    undeductibleLineCount: 0,
    bucket: "to-pack",
    deduction: makeQueueDeduction(),
    beforeLinking: false,
    ...overrides,
  };
}

export function makeQueueListReply(overrides: Partial<QueueListReply> = {}): QueueListReply {
  const orders = overrides.orders ?? [makeQueueRow()];
  return {
    scope: "ok",
    generatedAt: FIXTURE_GENERATED_AT,
    counts: { toPack: orders.filter((o) => o.bucket === "to-pack").length, partly: 0, older: 0 },
    countsAreLowerBounds: false,
    definitions: { ...FIXTURE_DEFINITIONS },
    truncated: false,
    orders,
    ...overrides,
  };
}

/** The `no-memberships` list reply: counts null, no orders (G1-4). */
export function makeNoMembershipsListReply(): QueueListReply {
  return makeQueueListReply({ scope: "no-memberships", counts: null, orders: [] });
}

export function makeQueueAllRow(
  overrides: Partial<QueueRow & { deductionWord: DeductionWord }> = {},
): QueueRow & { deductionWord: DeductionWord } {
  return { ...makeQueueRow(), deductionWord: "not-deducted", ...overrides };
}

export function makeQueueAllReply(overrides: Partial<QueueAllReply> = {}): QueueAllReply {
  return {
    scope: "ok",
    generatedAt: FIXTURE_GENERATED_AT,
    orders: [makeQueueAllRow()],
    hasMore: false,
    nextCursor: null,
    ...overrides,
  };
}

export function makeQueueOrderReply(
  orderOverrides: Partial<QueueOrderReply["order"]> = {},
  replyOverrides: Partial<Omit<QueueOrderReply, "order">> = {},
): QueueOrderReply {
  return {
    scope: "ok",
    generatedAt: FIXTURE_GENERATED_AT,
    order: { ...makeQueueRow(), elsewhereByProduct: {}, ...orderOverrides },
    ...replyOverrides,
  };
}
