/**
 * THE SHARED BUILDER for `GET /api/workbench/explain` replies (facelift F3
 * S1R-b, plan R2-15; the queue fixture's style). The route suite and the
 * client suites (M2's hook and panel) build their replies HERE, never by hand,
 * so a seam change breaks one file at compile time instead of a dozen
 * hand-rolled shapes at run time.
 *
 * Every builder is typed by `types/workbench-explain.ts`, and the KEY
 * ALLOWLISTS below are checked against those types at compile time
 * (`exactKeys`): a key the type gains or loses fails `tsc` here until the
 * allowlist says so. The route suite compares each reply's key set, at every
 * level, to them.
 *
 * Not a test suite (the root jest config ignores `__tests__/fixtures/`).
 */

import type { ExplainMovement, ExplainProduct, ExplainReply } from "@/types/workbench-explain";

export const EXPLAIN_FIXTURE_GENERATED_AT = "2026-12-02T12:00:00.000Z";

// ---------------------------------------------------------------------------
// Key allowlists, exhaustive against the seam types at compile time
// ---------------------------------------------------------------------------

/**
 * `exactKeys<T>()([...])` compiles only when the list names EVERY key of `T`
 * (a missing one is a type error naming it) and nothing else (`keyof T`).
 * This fixture's own copy (R2-15), the queue fixture's helper verbatim.
 */
function exactKeys<T>() {
  return <const K extends readonly (keyof T & string)[]>(
    keys: K & ([Exclude<keyof T, K[number]>] extends [never] ? unknown : { readonly missingKeys: Exclude<keyof T, K[number]> }),
  ): readonly string[] => Object.freeze([...keys]);
}

export const EXPLAIN_REPLY_KEYS = exactKeys<ExplainReply>()([
  "scope",
  "generatedAt",
  "orderId",
  "truncated",
  "movements",
] as const);

export const EXPLAIN_MOVEMENT_KEYS = exactKeys<ExplainMovement>()([
  "batchId",
  "at",
  "path",
  "pathSource",
  "products",
  "movedBy",
  "movedByUnavailable",
] as const);

export const EXPLAIN_PRODUCT_KEYS = exactKeys<ExplainProduct>()(["productId", "name", "out", "back"] as const);

/** The keys of `movedBy` when it is not null: the username, and nothing else (D-S1R-1). */
export const EXPLAIN_MOVED_BY_KEYS = exactKeys<NonNullable<ExplainMovement["movedBy"]>>()(["username"] as const);

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

export function makeExplainProduct(overrides: Partial<ExplainProduct> = {}): ExplainProduct {
  return { productId: 7, name: "Test Product", out: 2, back: 0, ...overrides };
}

/**
 * A movement. `movedBy` and `movedByUnavailable` travel together: naming
 * `movedBy: null` without `movedByUnavailable` gives `'not-recorded'`, as the
 * server does.
 */
export function makeExplainMovement(overrides: Partial<ExplainMovement> = {}): ExplainMovement {
  const movedBy = overrides.movedBy === undefined ? { username: "packer1" } : overrides.movedBy;
  return {
    batchId: "batch-1",
    at: "2026-12-02T09:00:00.000Z",
    path: "cart",
    pathSource: "recorded",
    products: [makeExplainProduct()],
    movedBy,
    movedByUnavailable: movedBy === null ? "not-recorded" : null,
    ...overrides,
  };
}

export function makeExplainReply(overrides: Partial<ExplainReply> = {}): ExplainReply {
  return {
    scope: "ok",
    generatedAt: EXPLAIN_FIXTURE_GENERATED_AT,
    orderId: "order-1",
    truncated: false,
    movements: [makeExplainMovement()],
    ...overrides,
  };
}

/** The overflow reply (R2-9): `truncated: true` and no movements, never a partial list. */
export function makeTruncatedExplainReply(overrides: Partial<Omit<ExplainReply, "truncated" | "movements">> = {}): ExplainReply {
  return makeExplainReply({ ...overrides, truncated: true, movements: [] });
}
