/**
 * THE ORDER EXPLAIN READ (facelift F3 S1R-b, plan B-2..B-9 as amended by REV 2
 * R2-7..R2-9 and REV 2.1 FV-4, FV-9; spec §15.6 and §15.6.1).
 *
 * What was taken out for ONE order, as movements, for the Order details
 * panel: per batch, when, who (a username only), how (the §15.6 path table)
 * and what (per product, out and back). Server-only by convention: only the
 * route imports it.
 *
 * THE CLIENT IS INJECTED (the queue's rule, R2-1). Every read goes through the
 * `client` argument's ONE transaction; this module never imports the
 * singleton, and the parser scan in `queue-source-scans.test.ts` holds that.
 *
 * READ-ONLY AND SIDE-EFFECT-FREE (B-9): no statement here writes, no store,
 * attempt or audit row; the same scan holds it.
 *
 * ONE SNAPSHOT (B-2): every read is inside ONE REPEATABLE READ transaction under
 * the workbench reads' 3 s budget (`read-budget.ts`). Over budget, or any
 * failure that is not an `AppError`, answers 503 `EXPLAIN_UNAVAILABLE`
 * ("Details are unavailable right now."), logged as
 * `[workbench-explain] unavailable (<code or name>)`.
 *
 * THE SCOPE FIRST (B-3): the order by id, then, for a non-admin, a membership
 * of its company. A missing order and a foreign one are the SAME 404 as the
 * queue's order mode (`'Order not found'`, `NOT_FOUND`), before any other read,
 * and no message reflects the input. After it, every read and the reply use
 * the server's own `record.id`, never the id as typed (R2-7).
 *
 * THE ROWS (B-4): ONE raw read with the deducted side's own spelling,
 * `rowWhereSql('l')` (the population) OR a positive CORRECTION, stamped to this
 * order: `deductedSideSql`'s WHERE for one order, so per product the movements
 * sum to its `outUnits` and `correctedUnits` (the real-MySQL parity pin and the
 * unit SQL pin hold it). TRANSFER legs enter neither side. More than the row
 * limit answers `truncated: true` and NO movements, never a partial list (R2-9).
 *
 * THE MOVEMENTS (B-5, R2-8): one per batch; the batchless rows (only positive
 * CORRECTION rows can be: the population requires a batch) form ONE movement,
 * `batchId: null`, read as a put-back worked out from the log.
 *
 * THE PATH (B-6, R2-7, FV-4; spec §15.6 table, first match), per batch:
 *   1. `fulfillmentFact(batchEvidence(audit, rows), latest)` -> fulfil, recorded
 *   2-4. the latest attempt COUNTS only when `outcome === 'attributed'` AND it
 *      names this order; then `manual` -> admin-linked, `live-deduct` -> cart,
 *      `live-adjust` / `live-batch-adjust` -> adjust, all recorded
 *   5. the batch's back > its out -> put-back, recorded
 *   6. no counted attempt and SALE rows -> cart, derived
 *   7. no counted attempt and ADJUSTMENT rows -> adjust, derived
 *   8. anything else (a counted attempt of a source rules 2-4 do not name
 *      included) -> unknown, derived
 * Any other latest attempt (declined, none, another order's) counts as NO
 * attempt. Rule 1 reads the batch's LATEST attempt as `fulfillmentFact`'s one
 * spelling does (a fulfilment moved this stock, whoever it named).
 *
 * WHO (B-7, R2-7): the batch's FIRST row's (lowest id) user, by username only;
 * null, a user row that is gone, or a blank username (FR1 CR-7: whitespace is
 * not a name) is `not-recorded`. The batchless group names a user only when
 * its rows share ONE non-null user.
 *
 * THE PROJECTION (B-8): every select is a deep-frozen module constant, the
 * audit read carries no `details` and no `entityId`, the attempt read no
 * `details`, and the reply is built field by field. Nothing here returns an
 * email, SKU, price, total, store URL, payload, audit or attempt detail,
 * customer data or company id.
 */

import { Prisma, type PrismaClient } from '@prisma/client';

import { AppError } from '@/lib/error-handling';
import { deepFreeze } from '@/lib/reconciliation/pii';
import {
  FULFILLMENT_ACTION_TYPE_LIST,
  batchEvidence,
  fulfillmentFact,
  rowWhereSql,
} from '@/lib/reconciliation/population';
import { runWithinBudget, transactionOptions } from '@/lib/workbench/read-budget';
import {
  EXPLAIN_ERROR_CODES,
  type ExplainMovement,
  type ExplainPath,
  type ExplainPathSource,
  type ExplainProduct,
  type ExplainReply,
} from '@/types/workbench-explain';

// ---------------------------------------------------------------------------
// The contract's numbers and projections
// ---------------------------------------------------------------------------

/** More rows than this answers `truncated: true` and no movements (R2-9). */
export const EXPLAIN_ROW_LIMIT = 1000;

/** The scope read (B-3): the id and the company, nothing else. */
export const EXPLAIN_ORDER_SELECT = deepFreeze({ id: true, companyId: true } as const);

/** The membership check's projection (B-3). */
export const EXPLAIN_MEMBERSHIP_SELECT = deepFreeze({ userId: true } as const);

/**
 * The batches' fulfilment events (R2-7): the batch and the type only, never
 * `details` or `entityId`; the read is filtered to `FULFILLMENT_ACTION_TYPE_LIST`.
 */
export const EXPLAIN_AUDIT_SELECT = deepFreeze({ batchId: true, actionType: true } as const);

/**
 * The batches' attempts (R2-7, FV-4): what the path table reads. `orderRecordId`
 * is read for the same-order check and never returned; never `details`.
 */
export const EXPLAIN_ATTEMPT_SELECT = deepFreeze({
  batchId: true,
  source: true,
  evidence: true,
  outcome: true,
  orderRecordId: true,
} as const);

/**
 * THE USER PROJECTION FOR THIS READ (R2-7). D-S1R-1 (Kris, "Everyone"): every
 * member sees who moved the stock, by USERNAME, never an email. Deliberately
 * NOT `RECONCILIATION_USER_SELECT`, whose rule is the opposite (no actor
 * identity on a member-viewer read).
 */
export const EXPLAIN_USER_SELECT = deepFreeze({ id: true, username: true } as const);

/** The product names (B-7). */
export const EXPLAIN_PRODUCT_SELECT = deepFreeze({ id: true, name: true } as const);

export type ReadOrderExplainArgs = {
  user: { id: number; isAdmin: boolean };
  orderId: string;
  now: Date;
};

// ---------------------------------------------------------------------------
// The rows
// ---------------------------------------------------------------------------

/**
 * THE ROW READ (B-4, FV-9): this order's population rows plus its positive
 * CORRECTION rows, in `deductedSideSql`'s own spelling, oldest first with a
 * total tie-break. `limit` is the caller's (the row limit + 1, so an overflow
 * is seen). Every value is BOUND. Exported for the unit SQL pin.
 */
export function explainRowsSql(orderId: string, limit: number): Prisma.Sql {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError('explainRowsSql: limit must be a positive integer');
  }
  return Prisma.sql`
    SELECT l.id, l.batchId, l.productId, l.delta, l.logType, l.userId, l.changeTime
    FROM inventory_logs l
    WHERE l.orderRecordId = ${orderId}
      AND ((${rowWhereSql('l')}) OR (l.logType = 'CORRECTION' AND l.delta > 0))
    ORDER BY l.changeTime, l.id
    LIMIT ${limit}
  `;
}

/** A row exactly as the driver returns it; checked and converted below. */
type RawExplainRow = {
  id: unknown;
  batchId: unknown;
  productId: unknown;
  delta: unknown;
  logType: unknown;
  userId: unknown;
  changeTime: unknown;
};

type LedgerRow = {
  id: number;
  batchId: string | null;
  productId: number;
  delta: number;
  logType: string;
  userId: number | null;
  changeTime: Date;
};

/** An INT column: a safe integer (or a bigint inside that range), else the read failed. */
function toInt(value: unknown): number {
  const n = typeof value === 'bigint' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n)) {
    throw new RangeError('explain: a ledger column is not an integer');
  }
  return n;
}

function toLedgerRow(raw: RawExplainRow): LedgerRow {
  if (!(raw.changeTime instanceof Date) || Number.isNaN(raw.changeTime.getTime())) {
    throw new RangeError('explain: a ledger row has no valid time');
  }
  if (raw.batchId !== null && typeof raw.batchId !== 'string') {
    throw new RangeError('explain: a ledger row has a malformed batch id');
  }
  if (typeof raw.logType !== 'string') {
    throw new RangeError('explain: a ledger row has no log type');
  }
  return {
    id: toInt(raw.id),
    batchId: raw.batchId,
    productId: toInt(raw.productId),
    delta: toInt(raw.delta),
    logType: raw.logType,
    userId: raw.userId === null ? null : toInt(raw.userId),
    changeTime: raw.changeTime,
  };
}

/**
 * The row read returns only two kinds of row (B-4): a positive CORRECTION (the
 * back side) or a population row (the out side). The population's three
 * conjuncts are NOT re-spelled here: whatever the SQL returned that is not
 * the CORRECTION arm is the population arm.
 */
function isBackRow(row: LedgerRow): boolean {
  return row.logType === 'CORRECTION';
}

// ---------------------------------------------------------------------------
// The movements
// ---------------------------------------------------------------------------

type Group = {
  batchId: string | null;
  /** This order's rows of the batch, in the read's order (time, then id). */
  rows: LedgerRow[];
};

/** Groups by batch id (null is one group), in first-seen order. */
function groupByBatch(rows: readonly LedgerRow[]): Group[] {
  const groups = new Map<string | null, Group>();
  for (const row of rows) {
    const group = groups.get(row.batchId);
    if (group === undefined) groups.set(row.batchId, { batchId: row.batchId, rows: [row] });
    else group.rows.push(row);
  }
  return Array.from(groups.values());
}

type Totals = { out: number; back: number };

/** Per product (in `productId` order) and in all: Σ −delta out, Σ delta back. */
function totalsOf(rows: readonly LedgerRow[]): { byProduct: Array<[number, Totals]>; all: Totals } {
  const byProduct = new Map<number, Totals>();
  const all: Totals = { out: 0, back: 0 };
  for (const row of rows) {
    let totals = byProduct.get(row.productId);
    if (totals === undefined) {
      totals = { out: 0, back: 0 };
      byProduct.set(row.productId, totals);
    }
    if (isBackRow(row)) {
      totals.back += row.delta;
      all.back += row.delta;
    } else {
      totals.out -= row.delta;
      all.out -= row.delta;
    }
  }
  return { byProduct: Array.from(byProduct.entries()).sort(([a], [b]) => a - b), all };
}

/** The user who moved a batch (B-7): its FIRST row's, by lowest id, never by time. */
function firstRowUser(rows: readonly LedgerRow[]): number | null {
  let first = rows[0];
  for (const row of rows) if (row.id < first.id) first = row;
  return first.userId;
}

/** The batchless group's user (R2-8): only when every row names the SAME non-null user. */
function sharedUser(rows: readonly LedgerRow[]): number | null {
  const users = new Set(rows.map((row) => row.userId));
  if (users.size !== 1) return null;
  const [only] = Array.from(users);
  return only;
}

type AttemptRow = {
  batchId: string;
  source: string;
  evidence: string | null;
  outcome: string;
  orderRecordId: string | null;
};

type PathVerdict = { path: ExplainPath; pathSource: ExplainPathSource };

const recorded = (path: ExplainPath): PathVerdict => ({ path, pathSource: 'recorded' });
const derived = (path: ExplainPath): PathVerdict => ({ path, pathSource: 'derived' });

/** The spec §15.6 path table for one batch, first match (see the header). */
function pathOf(
  group: Group,
  totals: Totals,
  auditRows: ReadonlyArray<{ actionType: string }>,
  latest: AttemptRow | undefined,
  orderId: string,
): PathVerdict {
  const populationRows = group.rows.filter((row) => !isBackRow(row));
  // 1. The fulfilment fact: the batch's own event, or its latest attempt's evidence.
  // Batch-level, never gated to this order (M1 deviation 2, CR-1): another order's fulfilment reads fulfil too.
  if (fulfillmentFact(batchEvidence(auditRows, populationRows), latest)) return recorded('fulfil');

  // FV-4: an attempt counts only when it attributed THIS order; any other is no attempt.
  const counted = latest !== undefined && latest.outcome === 'attributed' && latest.orderRecordId === orderId;
  if (counted) {
    // 2-4. The writers' sources (`lib/attribution/contracts.ts` AttemptSource).
    if (latest.source === 'manual') return recorded('admin-linked');
    if (latest.source === 'live-deduct') return recorded('cart');
    if (latest.source === 'live-adjust' || latest.source === 'live-batch-adjust') return recorded('adjust');
  }
  // 5. Net-positive: more put back than taken out.
  if (totals.back > totals.out) return recorded('put-back');
  if (!counted) {
    // 6-7. No attempt: what the log says.
    if (populationRows.some((row) => row.logType === 'SALE')) return derived('cart');
    if (populationRows.some((row) => row.logType === 'ADJUSTMENT')) return derived('adjust');
  }
  // 8. Anything else, an unrecognised source included.
  return derived('unknown');
}

/** Oldest first; on a tie, by batch id, the batchless group last. */
function byAtThenBatch(a: { atMs: number; batchId: string | null }, b: { atMs: number; batchId: string | null }): number {
  if (a.atMs !== b.atMs) return a.atMs - b.atMs;
  if (a.batchId === b.batchId) return 0;
  if (a.batchId === null) return 1;
  if (b.batchId === null) return -1;
  return a.batchId < b.batchId ? -1 : 1;
}

// ---------------------------------------------------------------------------
// The entry point
// ---------------------------------------------------------------------------

function orderNotFound(): AppError {
  return new AppError('Order not found', EXPLAIN_ERROR_CODES.notFound, 404);
}

/**
 * GET /api/workbench/explain's core. `opts.rowLimit` (FV-9) is for the suites
 * only: the route never passes it, so the limit is `EXPLAIN_ROW_LIMIT`.
 */
export async function readOrderExplain(
  client: PrismaClient,
  args: ReadOrderExplainArgs,
  opts: { rowLimit?: number } = {},
): Promise<ExplainReply> {
  return runWithinBudget((deadline) => runExplain(client, args, opts.rowLimit ?? EXPLAIN_ROW_LIMIT, deadline), {
    logPrefix: '[workbench-explain]',
    error: () => new AppError('Details are unavailable right now.', EXPLAIN_ERROR_CODES.unavailable, 503),
  });
}

async function runExplain(
  client: PrismaClient,
  args: ReadOrderExplainArgs,
  rowLimit: number,
  deadline: number,
): Promise<ExplainReply> {
  if (!Number.isSafeInteger(rowLimit) || rowLimit < 1) {
    throw new RangeError('explain: the row limit must be a positive integer');
  }
  const generatedAt = args.now.toISOString();

  return client.$transaction(async (tx) => {
    // B-3: the scope, before any other read. Missing and foreign are one 404.
    const record = await tx.externalOrder.findUnique({
      where: { id: args.orderId },
      select: EXPLAIN_ORDER_SELECT,
    });
    if (record === null) throw orderNotFound();
    if (!args.user.isAdmin) {
      const membership = await tx.userCompany.findFirst({
        where: { userId: args.user.id, companyId: record.companyId },
        select: EXPLAIN_MEMBERSHIP_SELECT,
      });
      if (membership === null) throw orderNotFound();
    }
    // R2-7: from here on, the server's own id.
    const orderId = record.id;

    // B-4: the rows; one more than the limit, so an overflow is seen.
    const raw = await tx.$queryRaw<RawExplainRow[]>(explainRowsSql(orderId, rowLimit + 1));
    if (raw.length > rowLimit) {
      // R2-9: never a partial list.
      return { scope: 'ok', generatedAt, orderId, truncated: true, movements: [] };
    }
    const groups = groupByBatch(raw.map(toLedgerRow));
    if (groups.length === 0) {
      return { scope: 'ok', generatedAt, orderId, truncated: false, movements: [] };
    }

    // B-6: the batches' fulfilment events and attempts, ONE read each.
    const batchIds = groups.flatMap((group) => (group.batchId === null ? [] : [group.batchId]));
    const auditByBatch = new Map<string, Array<{ actionType: string }>>();
    const latestByBatch = new Map<string, AttemptRow>();
    if (batchIds.length > 0) {
      const auditRows = await tx.auditLog.findMany({
        where: { batchId: { in: batchIds }, actionType: { in: [...FULFILLMENT_ACTION_TYPE_LIST] } },
        orderBy: { id: 'asc' },
        select: EXPLAIN_AUDIT_SELECT,
      });
      for (const row of auditRows) {
        if (row.batchId === null) continue;
        const list = auditByBatch.get(row.batchId);
        if (list === undefined) auditByBatch.set(row.batchId, [{ actionType: row.actionType }]);
        else list.push({ actionType: row.actionType });
      }
      const attempts = await tx.orderAttributionAttempt.findMany({
        where: { batchId: { in: batchIds } },
        orderBy: [{ attemptedAt: 'desc' }, { id: 'desc' }],
        select: EXPLAIN_ATTEMPT_SELECT,
      });
      // Newest first: the first row seen per batch is its latest.
      for (const attempt of attempts) {
        if (!latestByBatch.has(attempt.batchId)) {
          latestByBatch.set(attempt.batchId, {
            batchId: attempt.batchId,
            source: attempt.source,
            evidence: attempt.evidence,
            outcome: attempt.outcome,
            orderRecordId: attempt.orderRecordId,
          });
        }
      }
    }

    // The movements, before the names: their figures, path and user id.
    const drafts = groups.map((group) => {
      const totals = totalsOf(group.rows);
      let atMs = group.rows[0].changeTime.getTime();
      for (const row of group.rows) atMs = Math.min(atMs, row.changeTime.getTime());
      const verdict =
        group.batchId === null
          ? derived('put-back') // R2-8: only positive CORRECTION rows can be batchless.
          : pathOf(
              group,
              totals.all,
              auditByBatch.get(group.batchId) ?? [],
              latestByBatch.get(group.batchId),
              orderId,
            );
      const userId = group.batchId === null ? sharedUser(group.rows) : firstRowUser(group.rows);
      return { batchId: group.batchId, atMs, verdict, totals: totals.byProduct, userId };
    });

    // B-7: usernames (D-S1R-1) and product names, ONE read each.
    const userIds = Array.from(
      new Set(drafts.flatMap((draft) => (draft.userId === null ? [] : [draft.userId]))),
    ).sort((a, b) => a - b);
    const usernames = new Map<number, string>();
    if (userIds.length > 0) {
      const users = await tx.user.findMany({ where: { id: { in: userIds } }, select: EXPLAIN_USER_SELECT });
      for (const user of users) {
        // FR1 CR-7: a blank username is not a name; the user reads as not recorded.
        if (user.username.trim() !== '') usernames.set(user.id, user.username);
      }
    }
    const productIds = Array.from(
      new Set(drafts.flatMap((draft) => draft.totals.map(([productId]) => productId))),
    ).sort((a, b) => a - b);
    const products = await tx.product.findMany({
      where: { id: { in: productIds } },
      select: EXPLAIN_PRODUCT_SELECT,
    });
    const names = new Map<number, string>();
    for (const product of products) names.set(product.id, product.name);

    drafts.sort(byAtThenBatch);
    const movements = drafts.map((draft): ExplainMovement => {
      const productsOut = draft.totals.map(([productId, totals]): ExplainProduct => {
        const name = names.get(productId);
        // inventory_logs.productId has a foreign key: a missing product is a failed read, not a blank.
        if (name === undefined) throw new RangeError('explain: a moved product has no row');
        return { productId, name, out: totals.out, back: totals.back };
      });
      // A null user, a user row that is gone, or a blank username is not recorded (R2-7, FR1 CR-7).
      const username = draft.userId === null ? undefined : usernames.get(draft.userId);
      return {
        batchId: draft.batchId,
        at: new Date(draft.atMs).toISOString(),
        path: draft.verdict.path,
        pathSource: draft.verdict.pathSource,
        products: productsOut,
        movedBy: username === undefined ? null : { username },
        movedByUnavailable: username === undefined ? 'not-recorded' : null,
      };
    });

    return { scope: 'ok', generatedAt, orderId, truncated: false, movements };
  }, transactionOptions(deadline));
}
