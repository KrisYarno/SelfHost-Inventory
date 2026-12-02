/**
 * THE TO PACK QUEUE (facelift F3 S1, plan M1-5; spec REV 2.2 §3.3-§3.4).
 *
 * Which paid store orders still need packing here, read and classified in one
 * place for `GET /api/workbench/queue`. Server-only by convention (OC-17): it
 * holds order rows and customer names, and only the route imports it.
 *
 * THE CLIENT IS INJECTED (plan REV 3, R2-1). Every read here goes through the
 * `client` argument (or the transaction it opens), including the memberships
 * read (`resolveCallerCompanyIds(user, null, client)`). The route passes the
 * singleton; the concurrency gate passes a client bound to its throwaway
 * database. This module never imports the singleton, and a parser-based scan
 * in its suite holds that line.
 *
 * READ-ONLY (spec I4): no statement here writes, and a second scan holds that.
 *
 * FOUR MODES:
 *   - `order`: one order by id, whatever its status or age. It is read inside
 *     the classification transaction; a missing order and an order outside the
 *     caller's memberships are the SAME 404, decided before any classification
 *     (G1-25). Admins skip the membership check. The floor (`startsAt`) is
 *     never read here.
 *   - `to-pack` and `older`: ONE 90-day classification of the paid population
 *     serves both lists and all three counts. F3 S1R-a1 (spec §15.9): when
 *     the caller passes a floor (`startsAt`; the route passes
 *     `QUEUE_STARTS_AT`), the population starts at the LATER of now - 90 days
 *     and the floor, on both arms of the date shape, so an order dated at or
 *     before the floor is in no list and no count; the 7-day split and the
 *     buckets are unchanged, and the definitions say so while the floor cuts
 *     a fold's window (`queueDefinitions`). The database reads a superset
 *     (internal processing/fulfilled OR a paid native status; plan REV 4, ruling
 *     B) and `isEligibleStatus` then decides in memory, so a cancelled native
 *     status wins over a paid internal one, and internal `pending` with native
 *     `processing` still reaches To pack. `to-pack` returns the last 7 days'
 *     to-pack rows plus every partly/unknown row; `older` returns the
 *     8-to-90-day to-pack rows. `done` and not-eligible rows are dropped. The
 *     counts are taken before the search, and the search filters in memory.
 *     F3 S1R-a (spec §15.1): an unknown row is Couldn't check, never Partly
 *     done. `counts.partly` counts the partly bucket only and `counts.unknown`
 *     the unknown one; the to-pack listing still carries both, in one date
 *     sort, as before.
 *     F3 S1R-a2 (spec §15.10; plan A2-2, A2-3): THE COMPANY FILTER. With a
 *     `companyFilter`, the population (and so every list and count) reads
 *     only the caller's memberships that exactly equal a requested id
 *     (`appliedCompanies`, in memory, on the server's own strings). It never
 *     widens: nothing is read by a requested id, and the memberships read is
 *     the same `resolveCallerCompanyIds(user, null, client)` as without one.
 *     When nothing matches, the reply covers every membership. The reply's
 *     `companyFilter` echoes the applied set and the membership count, or
 *     null.
 *   - `all`: every status, newest first, 20 a page, each row classified and
 *     given a deduction word. A cursor is checked first: it must name an order
 *     of the caller's own companies, or the page is a 400 (SEC-4). The floor
 *     is never read here either: Find any order reaches every order, whatever
 *     its date.
 *
 * ONE ORDER, EVERYWHERE (F3 S1 FR1, SEC-9): every read sorts by
 * `QUEUE_ORDER_BY`, the date, then the row's own creation time, then the id,
 * so the 1,000-row cut and Show all's pages are deterministic on ties.
 *
 * ONE SNAPSHOT PER CHUNK (G1-14, G2s-15): each chunk of at most 200 orders is
 * ONE REPEATABLE READ transaction that reads the rows, their items
 * (`readOrderItems`) and their matches (`getOrderMatches`) in that order. The
 * producer reads the items again inside; that duplicate statement is accepted.
 *
 * THE BUDGET (G1-18): 3 s from entry. The deadline is checked between chunks,
 * each transaction's timeout is the budget left (at least 500 ms), and a timer
 * race bounds a statement that hangs. Anything that is not an `AppError` inside
 * the budget (a Prisma error, a `RangeError`, the producer's unit-conversion
 * error, the budget itself) becomes 503 `QUEUE_UNAVAILABLE`, never an empty
 * list, and the log line names only its code or error name.
 *
 * The producer's own log line for an order the matcher refused fires on every
 * poll; that file is not touched here, and the noise is registered (OC-18).
 */

import { Prisma, type PrismaClient } from '@prisma/client';

import { resolveCallerCompanyIds } from '@/lib/analytics/company-scope';
import { AppError } from '@/lib/error-handling';
import { readOrderItems } from '@/lib/reconciliation/items';
import type { OrderItems, OrderMatch } from '@/lib/reconciliation/match';
import { MAX_MATCH_ORDERS, getOrderMatches } from '@/lib/reconciliation/match-producer';
import { orderDeductionState, type OrderDeduction } from '@/lib/reconciliation/order-deduction-state';
import { deepFreeze } from '@/lib/reconciliation/pii';
import {
  DAY_MS,
  ORDER_LINKING_FROM,
  PAID_NATIVE,
  RECENT_DAYS,
  WINDOW_DAYS,
  isEligibleStatus,
} from '@/lib/workbench/order-status';
import { queueDefinitions } from '@/lib/workbench/to-pack-copy';
import type {
  DeductionWord,
  QueueAllReply,
  QueueBucket,
  QueueListReply,
  QueueOrderReply,
  QueueRow,
} from '@/types/workbench-queue';

// ---------------------------------------------------------------------------
// The contract's numbers and words
// ---------------------------------------------------------------------------

/** The whole read, from entry (G1-18). */
export const QUEUE_BUDGET_MS = 3000;
/** One transaction's floor, however little budget is left. */
const MIN_TRANSACTION_MS = 500;
const TRANSACTION_MAX_WAIT_MS = 1000;
/** Orders per classification transaction: the producer's own bound. */
export const QUEUE_CHUNK_SIZE = MAX_MATCH_ORDERS;
/** The newest this many eligible orders are classified; more is `truncated` (G1-20). */
export const QUEUE_ROW_CEILING = 1000;
/** Rows per `all` page. */
export const QUEUE_ALL_PAGE_SIZE = 20;
/** The longest search the queue accepts (OC-8). */
export const QUEUE_SEARCH_MAX = 100;

// The day arithmetic (`DAY_MS`, `RECENT_DAYS`, `WINDOW_DAYS`) is
// `order-status.ts`'s, shared with the fold definitions (F3 S1R-a1).

/** The internal statuses the population reads as paid; `PAID_NATIVE` is the other arm. */
const POPULATION_INTERNAL_STATUSES = ['processing', 'fulfilled'];

/** Newest first, with a total tie-break (SEC-9): the ids read, the cut and every Show all page. */
const QUEUE_ORDER_BY: Prisma.ExternalOrderOrderByWithRelationInput[] = [
  { externalCreatedAt: 'desc' },
  { createdAt: 'desc' },
  { id: 'desc' },
];

/**
 * THE projection, an allowlist frozen at module load (the house idiom,
 * `lib/reports/order-pipeline.ts`). Never the payload, the customer's email,
 * a total or price, an item's name, SKU or variant, the store URL, or who
 * fulfilled it. The rows built from it are assembled field by field below.
 */
export const WORKBENCH_QUEUE_SELECT = deepFreeze({
  id: true,
  companyId: true,
  orderNumber: true,
  internalStatus: true,
  nativeStatus: true,
  customerName: true,
  externalCreatedAt: true,
  createdAt: true,
  integrationId: true,
  integration: { select: { name: true } },
  items: {
    select: {
      quantity: true,
      fulfilledQty: true,
      isMapped: true,
      productLinkId: true,
      productLink: { select: { isBundle: true, internalProductId: true } },
    },
  },
} as const);

type QueueOrderRecord = Prisma.ExternalOrderGetPayload<{ select: typeof WORKBENCH_QUEUE_SELECT }>;

export type ReadWorkbenchQueueArgs = {
  user: { id: number; isAdmin: boolean };
  mode: 'to-pack' | 'older' | 'all' | 'order';
  search?: string;
  cursor?: string;
  orderId?: string;
  now: Date;
  /**
   * F3 S1R-a1 (spec §15.9): the list population's floor. The `to-pack` and
   * `older` lists and their counts read only orders dated after the later of
   * it and now - 90 days. Absent means no floor. Order mode and `all` never
   * read it.
   */
  startsAt?: Date;
  /**
   * F3 S1R-a2 (spec §15.10; plan A2-2): the company ids the caller asked the
   * `to-pack` and `older` lists to show, parsed by the route. Only the
   * caller's own memberships that exactly equal one of them are applied; it
   * never widens, and no read is keyed by it. Absent means every membership.
   * In `all` or `order` mode, or empty, it is a 400 before any read.
   */
  companyFilter?: readonly string[];
};

// ---------------------------------------------------------------------------
// The entry point and its budget
// ---------------------------------------------------------------------------

/** The budget ran out (between chunks, or a statement hung past it). */
class QueueBudgetExceeded extends Error {
  constructor() {
    super('workbench queue budget exceeded');
    this.name = 'QueueBudgetExceeded';
  }
}

/** A code or name is logged only when it looks like one; anything else is `unknown`. */
const LOGGABLE_TAG = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function errorTag(err: unknown): string {
  if (typeof err === 'object' && err !== null) {
    const { code, name } = err as { code?: unknown; name?: unknown };
    if (typeof code === 'string' && LOGGABLE_TAG.test(code)) return code;
    if (typeof name === 'string' && LOGGABLE_TAG.test(name)) return name;
  }
  return 'unknown';
}

function checkDeadline(deadline: number): void {
  if (Date.now() > deadline) throw new QueueBudgetExceeded();
}

function transactionOptions(deadline: number) {
  return {
    maxWait: TRANSACTION_MAX_WAIT_MS,
    timeout: Math.max(MIN_TRANSACTION_MS, deadline - Date.now()),
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
  };
}

export async function readWorkbenchQueue(
  client: PrismaClient,
  args: ReadWorkbenchQueueArgs,
): Promise<QueueListReply | QueueAllReply | QueueOrderReply> {
  const deadline = Date.now() + QUEUE_BUDGET_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new QueueBudgetExceeded()), QUEUE_BUDGET_MS);
  });
  const work = runQueue(client, args, deadline);
  // The race may settle on the timer first; the work's own rejection then has
  // nobody left to hear it, and must not surface as an unhandled rejection.
  work.catch(() => undefined);

  try {
    return await Promise.race([work, budget]);
  } catch (err) {
    if (err instanceof AppError) throw err;
    console.error(`[workbench-queue] unavailable (${errorTag(err)})`);
    throw new AppError('The queue is unavailable right now.', 'QUEUE_UNAVAILABLE', 503);
  } finally {
    clearTimeout(timer);
  }
}

function normalizedSearch(search: string | undefined): string {
  const trimmed = (search ?? '').trim();
  if (trimmed.length > QUEUE_SEARCH_MAX) {
    throw new AppError(`search must be at most ${QUEUE_SEARCH_MAX} characters`, 'VALIDATION_ERROR', 400);
  }
  return trimmed;
}

/**
 * F3 S1R-a2 (plan A2-1): the route's two 400s for a company filter that is
 * not a list filter, verbatim, so the core's belt and the route say the same.
 * Neither reflects the input.
 */
export const COMPANIES_LIST_ONLY_MESSAGE = 'companies is only valid with view=to-pack or view=older';
export const COMPANIES_EMPTY_MESSAGE = 'companies must name at least one company';

/**
 * F3 S1R-a2 (plan A2-2, OC-3): THE APPLIED SET. The caller's own memberships
 * that EXACTLY equal (`===`, in memory) a requested id, as the server's own
 * strings, sorted ascending; null when none does. A non-member, a company
 * that does not exist and a case variant of a member's id all match nothing,
 * the same way, so the reply is no oracle. Nothing here reads the database.
 */
function appliedCompanies(memberships: readonly string[], requested: readonly string[]): string[] | null {
  const applied = memberships.filter((id) => requested.some((wanted) => wanted === id));
  return applied.length === 0 ? null : Array.from(new Set(applied)).sort();
}

async function runQueue(
  client: PrismaClient,
  args: ReadWorkbenchQueueArgs,
  deadline: number,
): Promise<QueueListReply | QueueAllReply | QueueOrderReply> {
  const generatedAt = args.now.toISOString();

  // F3 S1R-a2 THE CORE BELT (plan A2-2, REV 2.1 FV-8): a company filter is a
  // list filter only, and never empty. Checked ABOVE the order-mode return, so
  // it throws before any read, with the route's own 400s.
  if (args.companyFilter !== undefined) {
    if (args.mode === 'order' || args.mode === 'all') {
      throw new AppError(COMPANIES_LIST_ONLY_MESSAGE, 'VALIDATION_ERROR', 400);
    }
    if (args.companyFilter.length === 0) {
      throw new AppError(COMPANIES_EMPTY_MESSAGE, 'VALIDATION_ERROR', 400);
    }
  }

  // Order mode is checked first (G1-25).
  if (args.mode === 'order') {
    if (args.orderId === undefined || args.orderId === '') {
      throw new AppError('orderId is required', 'VALIDATION_ERROR', 400);
    }
    return readOneOrder(client, args.user, args.orderId, generatedAt, deadline);
  }

  const search = normalizedSearch(args.search);
  const companyIds = await resolveCallerCompanyIds(args.user, null, client);

  if (args.mode === 'all') {
    if (companyIds.length === 0) {
      return { scope: 'no-memberships', generatedAt, orders: [], hasMore: false, nextCursor: null };
    }
    return readAllPage(client, companyIds, search, args.cursor, generatedAt, deadline);
  }

  if (companyIds.length === 0) {
    return {
      scope: 'no-memberships',
      generatedAt,
      counts: null,
      countsAreLowerBounds: false,
      definitions: queueDefinitions(args.now, args.startsAt),
      truncated: false,
      orders: [],
      companyFilter: null,
    };
  }
  // F3 S1R-a2 (plan A2-2): a filter narrows the population to the applied
  // set; one that matches no membership reads them all, and the echo says so
  // (null). Admins are bound the same way: these are their memberships too.
  const applied = args.companyFilter === undefined ? null : appliedCompanies(companyIds, args.companyFilter);
  // Only the lists read the floor (F3 S1R-a1): order mode and `all` returned above.
  return readList(
    client,
    args.mode,
    applied ?? companyIds,
    search,
    args.now,
    args.startsAt,
    generatedAt,
    deadline,
    applied,
    companyIds.length,
  );
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

type Classified = {
  row: QueueRow;
  elsewhereByProduct: Record<number, number> | null;
  /** COALESCE(externalCreatedAt, createdAt), in ms. */
  at: number;
};

function bucketOf(record: QueueOrderRecord, deduction: OrderDeduction): QueueBucket | 'not-eligible' {
  if (!isEligibleStatus({ internalStatus: record.internalStatus, nativeStatus: record.nativeStatus })) {
    return 'not-eligible';
  }
  switch (deduction.state) {
    case 'none':
      return 'to-pack';
    case 'partly':
      return 'partly';
    case 'unknown':
      return 'unknown';
    case 'full':
      return 'done';
  }
}

/** After the gate: a cancelled or unpaid row reads its status word, never "not deducted" (G2s-16). */
function deductionWordOf(bucket: QueueBucket | 'not-eligible'): DeductionWord {
  switch (bucket) {
    case 'not-eligible':
      return 'not-eligible';
    case 'to-pack':
      return 'not-deducted';
    case 'partly':
      return 'partly';
    case 'unknown':
      return 'unknown';
    case 'done':
      return 'deducted';
  }
}

const LINKING_FROM_MS = Date.parse(ORDER_LINKING_FROM);

/** Built field by field: a row never carries a column this module did not name. */
function classify(record: QueueOrderRecord, match: OrderMatch | undefined, items: OrderItems): Classified {
  // Every stored line's fulfilled units, unmapped lines included: fulfil can
  // serve an unmapped line with an override product, and `items.lines` never
  // carries an unmapped line (plan REV 4, ruling A).
  let rawFulfilledUnits = 0;
  for (const item of record.items) rawFulfilledUnits += item.fulfilledQty;
  const deduction = orderDeductionState(match, items, { rawFulfilledUnits });

  let lineCount = 0;
  let unitCount = 0;
  // THE WORKBENCH CART'S LIMITATION (CR1-2): the lines still to fulfil that
  // this cart cannot deduct (unmapped, a link with no product, a bundle). It
  // is not the tracking fact `deduction.untrackedLines`, which counts every
  // such line whether or not it is already fulfilled; a line already done
  // needs nothing from the cart, so it is not counted here.
  let undeductibleLineCount = 0;
  for (const item of record.items) {
    const remaining = item.quantity - item.fulfilledQty;
    if (remaining <= 0) continue;
    lineCount += 1;
    unitCount += remaining;
    const link = item.productLinkId === null ? null : item.productLink;
    if (item.isMapped === false || link === null || link.isBundle || link.internalProductId === null) {
      undeductibleLineCount += 1;
    }
  }

  const date = record.externalCreatedAt ?? record.createdAt;
  const at = date.getTime();

  const row: QueueRow = {
    id: record.id,
    orderNumber: record.orderNumber,
    store: { integrationId: record.integrationId, name: record.integration.name },
    internalStatus: record.internalStatus,
    nativeStatus: record.nativeStatus,
    customerName: record.customerName,
    createdAt: date.toISOString(),
    lineCount,
    unitCount,
    undeductibleLineCount,
    bucket: bucketOf(record, deduction),
    deduction: {
      state: deduction.state,
      reasons: [...deduction.reasons],
      orderedUnits: deduction.orderedUnits,
      takenUnits: deduction.takenUnits,
      // F3 S1R-a (A1/A2): carried, never computed; `orderDeductionState` owns it.
      owedUnits: deduction.owedUnits,
      elsewhereUnits: deduction.elsewhereUnits,
      untrackedLines: deduction.untrackedLines,
    },
    beforeLinking: at < LINKING_FROM_MS,
  };
  return {
    row,
    elsewhereByProduct: deduction.elsewhereByProduct === null ? null : { ...deduction.elsewhereByProduct },
    at,
  };
}

type Tx = Prisma.TransactionClient;

/** Items, then matches, for records already read inside `tx`. */
async function classifyRecords(tx: Tx, records: readonly QueueOrderRecord[]): Promise<Classified[]> {
  const ids = records.map((record) => record.id);
  const items = await readOrderItems(tx, ids);
  const matches = await getOrderMatches(tx, ids);
  return records.map((record) => {
    // `readOrderItems` answers for every asked id; the fallback is the type's totality.
    const orderItems: OrderItems = items.get(record.id) ?? {
      lines: [],
      unmappedLines: 0,
      unmappedUnits: 0,
      bundleLines: 0,
      unresolvableBundleLines: 0,
    };
    return classify(record, matches.get(record.id), orderItems);
  });
}

/** One chunk, one snapshot: the rows, then `classifyRecords` (G1-14). */
function classifyChunk(client: PrismaClient, ids: readonly string[], deadline: number): Promise<Classified[]> {
  return client.$transaction(async (tx) => {
    const records = (await tx.externalOrder.findMany({
      where: { id: { in: [...ids] } },
      select: WORKBENCH_QUEUE_SELECT,
    })) as unknown as QueueOrderRecord[];
    return classifyRecords(tx, records);
  }, transactionOptions(deadline));
}

// ---------------------------------------------------------------------------
// Order mode
// ---------------------------------------------------------------------------

function orderNotFound(): AppError {
  return new AppError('Order not found', 'NOT_FOUND', 404);
}

async function readOneOrder(
  client: PrismaClient,
  user: { id: number; isAdmin: boolean },
  orderId: string,
  generatedAt: string,
  deadline: number,
): Promise<QueueOrderReply> {
  const classified = await client.$transaction(async (tx) => {
    const record = (await tx.externalOrder.findUnique({
      where: { id: orderId },
      select: WORKBENCH_QUEUE_SELECT,
    })) as unknown as QueueOrderRecord | null;
    if (record === null) throw orderNotFound();
    if (!user.isAdmin) {
      // On the injected client's transaction, never the singleton (R2-1). The
      // same 404 as a missing order, and before any classification read.
      const membership = await tx.userCompany.findFirst({
        where: { userId: user.id, companyId: record.companyId },
        select: { userId: true },
      });
      if (membership === null) throw orderNotFound();
    }
    const [one] = await classifyRecords(tx, [record]);
    return one;
  }, transactionOptions(deadline));

  return {
    scope: 'ok',
    generatedAt,
    order: { ...classified.row, elsewhereByProduct: classified.elsewhereByProduct },
  };
}

// ---------------------------------------------------------------------------
// The to-pack and older lists
// ---------------------------------------------------------------------------

/**
 * The paid population over 90 days, as a SUPERSET: the caller's companies, a
 * paid status by either arm (internal processing/fulfilled, or a native status
 * in `PAID_NATIVE`), and COALESCE(externalCreatedAt, createdAt) after
 * now - 90 days. `isEligibleStatus` is the final word, in memory (ruling B).
 *
 * F3 S1R-a1 (spec §15.9): with a floor, the lower bound is the LATER of
 * now - 90 days and `startsAt`, on both arms of the date shape. A floor older
 * than 90 days changes nothing.
 */
function populationWhere(
  companyIds: readonly string[],
  now: Date,
  startsAt: Date | undefined,
): Prisma.ExternalOrderWhereInput {
  const windowStartMs = now.getTime() - WINDOW_DAYS * DAY_MS;
  const windowStart = new Date(startsAt === undefined ? windowStartMs : Math.max(windowStartMs, startsAt.getTime()));
  return {
    companyId: { in: [...companyIds] },
    AND: [
      {
        OR: [
          { internalStatus: { in: [...POPULATION_INTERNAL_STATUSES] } },
          { nativeStatus: { in: [...PAID_NATIVE] } },
        ],
      },
      {
        OR: [
          { externalCreatedAt: { gt: windowStart } },
          { externalCreatedAt: null, createdAt: { gt: windowStart } },
        ],
      },
    ],
  };
}

function byDateThenId(a: Classified, b: Classified): number {
  if (a.at !== b.at) return a.at - b.at;
  return a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0;
}

/**
 * `companyIds` is the population's scope: the applied set when a filter
 * matched, else every membership. F3 S1R-a2 (plan REV 2.1 FV-3): `applied`
 * (null for no filter, or none matched) and the caller's `membershipCount`
 * make the echo, `companyFilter`, which is never normalised (FV-4).
 */
async function readList(
  client: PrismaClient,
  mode: 'to-pack' | 'older',
  companyIds: readonly string[],
  search: string,
  now: Date,
  startsAt: Date | undefined,
  generatedAt: string,
  deadline: number,
  applied: string[] | null,
  membershipCount: number,
): Promise<QueueListReply> {
  const idRows = await client.externalOrder.findMany({
    where: populationWhere(companyIds, now, startsAt),
    select: { id: true },
    orderBy: QUEUE_ORDER_BY,
    take: QUEUE_ROW_CEILING + 1,
  });
  // The NEWEST 1,000 are kept: the stale rows are the ones that drop (G1-20).
  const truncated = idRows.length > QUEUE_ROW_CEILING;
  const ids = idRows.slice(0, QUEUE_ROW_CEILING).map((row) => row.id);

  const classified: Classified[] = [];
  for (let start = 0; start < ids.length; start += QUEUE_CHUNK_SIZE) {
    checkDeadline(deadline);
    classified.push(...(await classifyChunk(client, ids.slice(start, start + QUEUE_CHUNK_SIZE), deadline)));
  }

  const recentFrom = now.getTime() - RECENT_DAYS * DAY_MS;
  const recentToPack: Classified[] = [];
  const olderToPack: Classified[] = [];
  const partly: Classified[] = [];
  const unknown: Classified[] = [];
  for (const entry of classified) {
    const { bucket } = entry.row;
    if (bucket === 'to-pack') {
      if (entry.at > recentFrom) recentToPack.push(entry);
      else olderToPack.push(entry);
    } else if (bucket === 'partly') {
      partly.push(entry);
    } else if (bucket === 'unknown') {
      // F3 S1R-a (spec §15.1): Couldn't check, counted on its own, never as partly.
      unknown.push(entry);
    }
    // `done` rows, and `not-eligible` ones (the in-memory `isEligibleStatus`
    // filter over the database's superset, ruling B), are in no list and no count.
  }

  // The counts come BEFORE the search: they describe the queue, not the screen.
  const counts = {
    toPack: recentToPack.length,
    partly: partly.length,
    older: olderToPack.length,
    unknown: unknown.length,
  };

  // One listing, one date sort below (plan F8): the unknown rows stay in it.
  const listed = mode === 'to-pack' ? [...recentToPack, ...partly, ...unknown] : olderToPack;
  const needle = search.toLowerCase();
  const shown = needle === '' ? listed : listed.filter((entry) => entry.row.orderNumber.toLowerCase().includes(needle));
  shown.sort(byDateThenId);

  return {
    scope: 'ok',
    generatedAt,
    counts,
    countsAreLowerBounds: truncated,
    definitions: queueDefinitions(now, startsAt),
    truncated,
    orders: shown.map((entry) => entry.row),
    companyFilter: applied === null ? null : { ids: [...applied], of: membershipCount },
  };
}

// ---------------------------------------------------------------------------
// Show all
// ---------------------------------------------------------------------------

async function readAllPage(
  client: PrismaClient,
  companyIds: readonly string[],
  search: string,
  cursor: string | undefined,
  generatedAt: string,
  deadline: number,
): Promise<QueueAllReply> {
  checkDeadline(deadline);
  const page = await client.$transaction(async (tx) => {
    // SEC-4: a cursor names an order of the caller's OWN companies, checked
    // before the page is read. Prisma pages from the cursor row's position
    // whoever owns it, so a foreign id would page this caller's orders from a
    // stranger's order's date. Missing and foreign are the same 400.
    if (cursor !== undefined) {
      const at = await tx.externalOrder.findFirst({
        where: { id: cursor, companyId: { in: [...companyIds] } },
        select: { id: true },
      });
      if (at === null) throw new AppError('Invalid cursor', 'VALIDATION_ERROR', 400);
    }
    const records = (await tx.externalOrder.findMany({
      where: {
        companyId: { in: [...companyIds] },
        ...(search === '' ? {} : { orderNumber: { contains: search } }),
      },
      select: WORKBENCH_QUEUE_SELECT,
      orderBy: QUEUE_ORDER_BY,
      take: QUEUE_ALL_PAGE_SIZE + 1,
      ...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
    })) as unknown as QueueOrderRecord[];
    const hasMore = records.length > QUEUE_ALL_PAGE_SIZE;
    const rows = await classifyRecords(tx, records.slice(0, QUEUE_ALL_PAGE_SIZE));
    return { rows, hasMore };
  }, transactionOptions(deadline));

  const orders = page.rows.map((entry) => ({ ...entry.row, deductionWord: deductionWordOf(entry.row.bucket) }));
  return {
    scope: 'ok',
    generatedAt,
    orders,
    hasMore: page.hasMore,
    nextCursor: page.hasMore ? orders[orders.length - 1].id : null,
  };
}
