import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { apiHandler, requireApproved } from '@/lib/api-utils';
import { AppError } from '@/lib/error-handling';
import prisma from '@/lib/prisma';
import { QUEUE_STARTS_AT } from '@/lib/workbench/order-status';
import { QUEUE_SEARCH_MAX, readWorkbenchQueue } from '@/lib/workbench/queue';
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

  const query = QueueQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams));
  assertQueueQuery(query);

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
  });

  return NextResponse.json(reply);
});
