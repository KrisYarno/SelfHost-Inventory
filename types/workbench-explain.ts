/**
 * THE EXPLAIN READ'S WIRE SHAPE (facelift F3 S1R-b, plan B-8, REV 2 R2-13;
 * spec §15.6 as amended by §15.6.1): the seam between the server half (M1:
 * `lib/workbench/explain.ts` and `GET /api/workbench/explain`) and the Order
 * details panel (M2). What was taken out for one order, as movements: who,
 * when, how, and what.
 *
 * Every reply is built field by field from these types, never by spreading a
 * database row, so no column the read does not name (an email, a SKU, a
 * price, a total, a store URL, a payload, audit or attempt details, customer
 * data, a company id) can reach a response. The route suite proves it against
 * PII-laden fixtures.
 *
 * `truncated` is ADDITIVE to §15.6's shape (§15.6.1, R2-9): more than the
 * row limit answers `truncated: true` and NO movements, never a partial list.
 *
 * Next-free and Prisma-free: the client imports this module. Besides the
 * error codes, the runtime exports are the shape guard and the path reader M2
 * stands on.
 */

/** How the stock left, per the spec §15.6 path table (first match wins). */
export type ExplainPath = 'fulfil' | 'admin-linked' | 'cart' | 'adjust' | 'put-back' | 'unknown';

/** `recorded`: an audit event or an attributed attempt says so; `derived`: worked out from the log. */
export type ExplainPathSource = 'recorded' | 'derived';

export type ExplainProduct = {
  productId: number;
  name: string;
  /** Σ −delta over the movement's SALE/ADJUSTMENT population rows for this product. */
  out: number;
  /** Σ delta over the movement's positive CORRECTION rows for this product. */
  back: number;
};

export type ExplainMovement = {
  /** null for the one group of batchless rows (only put-backs can be; R2-8). */
  batchId: string | null;
  /** ISO of the movement's earliest row. */
  at: string;
  path: ExplainPath;
  pathSource: ExplainPathSource;
  /** In `productId` order. */
  products: ExplainProduct[];
  /** The username only, for every member (D-S1R-1); never an email. */
  movedBy: { username: string } | null;
  /** 'not-recorded' exactly when `movedBy` is null. */
  movedByUnavailable: 'not-recorded' | null;
};

export type ExplainReply = {
  scope: 'ok';
  generatedAt: string;
  /** The server's canonical order id (never the id as typed in the request). */
  orderId: string;
  /** More rows than the limit: `movements` is then empty (R2-9). */
  truncated: boolean;
  /** Sorted by `at`, then `batchId` (null last). */
  movements: ExplainMovement[];
};

export const EXPLAIN_ERROR_CODES = {
  unavailable: 'EXPLAIN_UNAVAILABLE',
  notFound: 'NOT_FOUND',
  validation: 'VALIDATION_ERROR',
} as const;

// ---------------------------------------------------------------------------
// The shape guard (R2-13)
// ---------------------------------------------------------------------------

/** Records, not arrays: `Record<Union, true>` makes a missing or extra member a compile error. */
const PATHS: Readonly<Record<ExplainPath, true>> = {
  fulfil: true,
  'admin-linked': true,
  cart: true,
  adjust: true,
  'put-back': true,
  unknown: true,
};
const PATH_SOURCES: Readonly<Record<ExplainPathSource, true>> = {
  recorded: true,
  derived: true,
};

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function isCount(x: unknown): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * THE PATH AS READ (R2-13): a path this client does not know (a newer
 * server's) reads as `'unknown'`, never as a guess. The guard accepts any
 * string there; a reader passes it through this.
 */
export function explainPathOf(path: string): ExplainPath {
  return hasOwn(PATHS, path) ? (path as ExplainPath) : 'unknown';
}

function isProduct(x: unknown): boolean {
  if (!isObject(x)) return false;
  return isCount(x.productId) && typeof x.name === 'string' && isCount(x.out) && isCount(x.back);
}

function isMovement(x: unknown): boolean {
  if (!isObject(x)) return false;
  const movedBy = x.movedBy;
  return (
    (x.batchId === null || typeof x.batchId === 'string') &&
    typeof x.at === 'string' &&
    typeof x.path === 'string' &&
    typeof x.pathSource === 'string' &&
    hasOwn(PATH_SOURCES, x.pathSource) &&
    Array.isArray(x.products) &&
    x.products.every(isProduct) &&
    (movedBy === null || (isObject(movedBy) && typeof movedBy.username === 'string')) &&
    (x.movedByUnavailable === null || x.movedByUnavailable === 'not-recorded')
  );
}

/**
 * True when `x` is a usable explain reply. Unknown keys are ignored; an
 * unknown `path` is accepted (`explainPathOf` reads it as `'unknown'`);
 * `out` and `back` must be non-negative safe integers; a MISSING `truncated`
 * is accepted and reads as false (`reply.truncated === true` is the only
 * true). Anything else that parsed as JSON but is not this shape (an error
 * envelope, a proxy's page, a truncated body) fails here and is never read.
 */
export function isExplainReply(x: unknown): x is ExplainReply {
  if (!isObject(x) || x.scope !== 'ok') return false;
  return (
    typeof x.generatedAt === 'string' &&
    typeof x.orderId === 'string' &&
    (x.truncated === undefined || typeof x.truncated === 'boolean') &&
    Array.isArray(x.movements) &&
    x.movements.every(isMovement)
  );
}
