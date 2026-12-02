import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { apiHandler, requireApproved } from '@/lib/api-utils';
import { AppError } from '@/lib/error-handling';
import prisma from '@/lib/prisma';
import { QUEUE_STARTS_AT } from '@/lib/workbench/order-status';
import {
  COMPANIES_EMPTY_MESSAGE,
  COMPANIES_LIST_ONLY_MESSAGE,
  QUEUE_SEARCH_MAX,
  readWorkbenchQueue,
} from '@/lib/workbench/queue';
import { QUEUE_ERROR_CODES } from '@/types/workbench-queue';

export const dynamic = 'force-dynamic';

/**
 * The query string. Unknown params are stripped (z.object's default), and a
 * bad value is a 400 `VALIDATION_ERROR` through apiHandler's ZodError map.
 * `view` has NO default here, so the combination rules below can tell "absent"
 * from "to-pack"; the default is applied after them.
 */
const QueueQuerySchema = z.object({
  view: z.enum(['to-pack', 'older', 'all']).optional(),
  orderId: z.string().min(1).max(191).optional(),
  search: z.string().trim().max(QUEUE_SEARCH_MAX).optional(),
  cursor: z.string().min(1).max(191).optional(),
  // F3 S1R-a2 (plan A2-1): the raw company list; `parseCompanies` reads it.
  companies: z.string().max(4000).optional(),
});

type QueueQuery = z.infer<typeof QueueQuerySchema>;

/** The cross-field rules (OC-8), post-parse: an order id names one order and pages nothing. */
function assertQueueQuery(query: QueueQuery): void {
  if (query.orderId !== undefined && (query.view !== undefined || query.cursor !== undefined)) {
    throw new AppError('orderId cannot be combined with view or cursor', QUEUE_ERROR_CODES.validation, 400);
  }
  if (query.cursor !== undefined && query.view !== 'all') {
    throw new AppError('cursor is only valid with view=all', QUEUE_ERROR_CODES.validation, 400);
  }
  // F3 S1R-a2 (plan A2-1): a company filter narrows the To pack and Older lists
  // only; Find any order and one order stay across every membership (A2-8).
  if (query.companies !== undefined && (query.orderId !== undefined || query.view === 'all')) {
    throw new AppError(COMPANIES_LIST_ONLY_MESSAGE, QUEUE_ERROR_CODES.validation, 400);
  }
}

/** F3 S1R-a2 (plan A2-1): the most ids one filter may name, and the longest id (the column's). */
const COMPANIES_MAX = 20;
const COMPANY_ID_MAX = 191;

/**
 * F3 S1R-a2 (plan A2-1, REV 2.1 FV-8): `companies=<id>,<id>` as the ids the
 * core is asked to apply. It splits on commas, trims each part, drops the
 * empty ones and folds duplicates, in that order; then, in this precedence, no
 * id left, more than 20, and an id over 191 characters are each a 400 with a
 * fixed sentence that never repeats the input. Membership is not checked
 * here: the core applies only the caller's own (an intersection, never a
 * refusal), so this read cannot tell "not yours" from "doesn't exist".
 */
function parseCompanies(raw: string): string[] {
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  const ids = Array.from(new Set(parts));
  if (ids.length === 0) {
    throw new AppError(COMPANIES_EMPTY_MESSAGE, QUEUE_ERROR_CODES.validation, 400);
  }
  if (ids.length > COMPANIES_MAX) {
    throw new AppError(`companies must name at most ${COMPANIES_MAX} companies`, QUEUE_ERROR_CODES.validation, 400);
  }
  if (ids.some((id) => id.length > COMPANY_ID_MAX)) {
    throw new AppError(`each company id must be 1 to ${COMPANY_ID_MAX} characters`, QUEUE_ERROR_CODES.validation, 400);
  }
  return ids;
}

/**
 * GET /api/workbench/queue — the workbench's To pack queue (facelift F3 S1,
 * plan M1-6; spec REV 2.2 §3.4).
 *
 *   ?view=to-pack (default)  the last 7 days' to-pack orders plus every partly
 *                            or unknown order from the last 90 days, with the
 *                            three counts and their definitions;
 *   ?view=older              the 8-to-90-day to-pack orders, same counts
 *                            (both lists and their counts read only orders
 *                            dated after `QUEUE_STARTS_AT`: F3 S1R-a1, §15.9);
 *   ?view=all&cursor=        every status, newest first, 20 a page;
 *   ?orderId=<id>            one order, whatever its status or age, with its
 *                            per-product "deducted elsewhere" facts.
 *
 * `companies=<id>,<id>` (F3 S1R-a2, spec §15.10; to-pack and older only, at
 * most 20 ids of at most 191 characters, 4,000 characters in all) narrows
 * both lists and their counts to the caller's memberships among them; the
 * reply's `companyFilter` echoes what was applied, or null when nothing
 * matched and every membership was read. A repeated `companies` param is
 * last-wins, like every param here (`Object.fromEntries`).
 *
 * `search` (at most 100 characters, trimmed) matches the order number. An
 * approved user sees the orders of their OWN companies; zero memberships
 * answers `scope: 'no-memberships'`, and an order outside them is a 404, the
 * same as a missing one. A read failure or the 3 s budget answers 503
 * `QUEUE_UNAVAILABLE`, never an empty list.
 *
 * READ-ONLY: no statement it reaches writes. The per-IP limit is the
 * middleware's (`PER_IP_LIMIT_OVERRIDES`, 240/min).
 */
export const GET = apiHandler(async (request: NextRequest) => {
  const { user } = await requireApproved();

  // `Object.fromEntries` keeps the LAST of a repeated param (pinned for `companies`).
  const query = QueueQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams));
  assertQueueQuery(query);
  const companyFilter = query.companies === undefined ? undefined : parseCompanies(query.companies);

  const now = new Date();
  const reply = await readWorkbenchQueue(prisma, {
    user: { id: user.id, isAdmin: user.isAdmin },
    mode: query.orderId !== undefined ? 'order' : (query.view ?? 'to-pack'),
    search: query.search,
    cursor: query.cursor,
    orderId: query.orderId,
    now,
    // F3 S1R-a1 (spec §15.9; Kris 2026-12-01, "start at deploy"): the lists'
    // floor. Passed in every mode on purpose: only the To pack and Older lists
    // read it (`readList` in queue.ts), so order mode and Show all still reach
    // every order, whatever its date.
    startsAt: new Date(QUEUE_STARTS_AT),
    companyFilter,
  });

  return NextResponse.json(reply);
});
