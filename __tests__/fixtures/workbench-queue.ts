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
 * F3 S1R-a (plan F6, REV 2.1 FV-1): the seam gains `deduction.owedUnits`,
 * `counts.unknown` and `definitions.unknown`, required on the types. The S1
 * shape an old server sends (rollback skew) is built by `makeS1ListReply`
 * alone, through one documented cast.
 *
 * F3 S1R-a2 (plan A2-3, REV 2.1 FV-3): the list reply gains `companyFilter`,
 * required on the type; `makeQueueListReply` defaults it to null (no filter
 * sent), `makeS1ListReply` drops it with the S1 shape, and `makeA1ListReply`
 * builds what an S1R-a1 server sends: today's reply without it.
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

/** The spec's exact definition strings (F3 S1R-a: §15.2, approved), typed out again, not imported. */
export const FIXTURE_DEFINITIONS: QueueListReply["definitions"] = {
  toPack: "Paid orders from the last 7 days. No stock taken out in this app is linked to them yet.",
  partly:
    "Paid orders from the last 90 days with some stock taken out and linked to them, but not all, or with an item that isn't set up, so the app can't tell if they're finished.",
  older: "Paid orders from 8 to 90 days ago. No stock taken out in this app is linked to them yet.",
  unknown:
    "The app couldn't work out what was taken out for these orders. Check each one before packing, and tell an admin.",
};

/** What an S1 server (`828b2fa`) sends as `definitions`: three keys, its own words. */
const S1_DEFINITIONS = {
  toPack: "Paid orders from the last 7 days with no deduction linked to them in this app.",
  partly:
    "Orders from the last 90 days where some lines have a deduction linked here and some do not, or a line can't be tracked here.",
  older: "Paid orders from 8 to 90 days ago with no deduction linked to them in this app.",
} as const;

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
  "owedUnits",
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
  "companyFilter",
] as const);

/** F3 S1R-a2 (A2-3): the echo's keys, when it is not null. */
export const QUEUE_COMPANY_FILTER_KEYS = exactKeys<NonNullable<QueueListReply["companyFilter"]>>()([
  "ids",
  "of",
] as const);

export const QUEUE_COUNTS_KEYS = exactKeys<NonNullable<QueueListReply["counts"]>>()([
  "toPack",
  "partly",
  "older",
  "unknown",
] as const);

export const QUEUE_DEFINITIONS_KEYS = exactKeys<QueueListReply["definitions"]>()([
  "toPack",
  "partly",
  "older",
  "unknown",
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

/**
 * F3 S1R-a: unless a case names it, `owedUnits` follows the state by the
 * owner's rule (plan F1): null for unknown, 0 for full, every ordered unit for
 * none, and for partly what is left after `takenUnits` (at least 1 while
 * `owed` is a reason, 0 when it is not). A case that cares names its figure.
 */
function defaultOwed(d: Omit<OrderDeduction, "elsewhereByProduct" | "owedUnits">): number | null {
  switch (d.state) {
    case "unknown":
      return null;
    case "full":
      return 0;
    case "none":
      return d.orderedUnits;
    case "partly":
      return d.reasons.includes("owed") ? Math.max(1, d.orderedUnits - (d.takenUnits ?? 0)) : 0;
  }
}

export function makeQueueDeduction(
  overrides: Partial<Omit<OrderDeduction, "elsewhereByProduct">> = {},
): Omit<OrderDeduction, "elsewhereByProduct"> {
  const { owedUnits, ...rest } = overrides;
  const base = {
    state: "none" as const,
    reasons: [],
    orderedUnits: 2,
    takenUnits: 0,
    elsewhereUnits: 0,
    untrackedLines: 0,
    ...rest,
  };
  return { ...base, owedUnits: owedUnits !== undefined ? owedUnits : defaultOwed(base) };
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
    counts: {
      toPack: orders.filter((o) => o.bucket === "to-pack").length,
      partly: 0,
      older: 0,
      unknown: orders.filter((o) => o.bucket === "unknown").length,
    },
    countsAreLowerBounds: false,
    definitions: { ...FIXTURE_DEFINITIONS },
    truncated: false,
    orders,
    companyFilter: null,
    ...overrides,
  };
}

/** The `no-memberships` list reply: counts null, no orders (G1-4). */
export function makeNoMembershipsListReply(): QueueListReply {
  return makeQueueListReply({ scope: "no-memberships", counts: null, orders: [] });
}

/**
 * F3 S1R-a (plan F6, skew (b)): the list reply an S1 server (`828b2fa`) sends,
 * for the client's rollback pins. Built from `makeQueueListReply(overrides)`,
 * then made S1-shaped: no `counts.unknown` (S1 counted those rows in
 * `partly`, so `counts.partly` gains them), no `definitions.unknown` (and
 * S1's own three definitions), and no `deduction.owedUnits` on any row.
 *
 * THE ONE DOCUMENTED CAST (FV-1): the seam types require all three keys,
 * because this server always sends them; the S1 shape lacks them, so it is
 * typed as the reply it stands in for, and a reader must narrow at runtime.
 */
export function makeS1ListReply(overrides: Partial<QueueListReply> = {}): QueueListReply {
  const reply = makeQueueListReply(overrides);
  const orders = reply.orders.map((row) => {
    const deduction: Partial<QueueRow["deduction"]> = { ...row.deduction };
    delete deduction.owedUnits;
    return { ...row, deduction };
  });
  const counts =
    reply.counts === null
      ? null
      : { toPack: reply.counts.toPack, partly: reply.counts.partly + reply.counts.unknown, older: reply.counts.older };
  // F3 S1R-a2: an S1 server sends no echo either.
  const s1: Record<string, unknown> = { ...reply, counts, definitions: { ...S1_DEFINITIONS }, orders };
  delete s1.companyFilter;
  return s1 as unknown as QueueListReply;
}

/**
 * F3 S1R-a2 (plan Skew pins, OC-7): the list reply an S1R-a1 server (`59bcac4`)
 * sends: today's reply WITHOUT `companyFilter`, which it never sent. The same
 * documented cast as `makeS1ListReply`: the type requires the key, the a1
 * shape lacks it, and a reader must narrow at runtime.
 */
export function makeA1ListReply(overrides: Partial<QueueListReply> = {}): QueueListReply {
  const reply: Partial<QueueListReply> = makeQueueListReply(overrides);
  delete reply.companyFilter;
  return reply as QueueListReply;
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
