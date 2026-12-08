import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { apiHandler, requireApproved } from '@/lib/api-utils';
import { readUndoFulfilment } from '@/lib/orders/undo-fulfilment';
import prisma from '@/lib/prisma';
import { applyRateLimitHeaders, enforceRateLimit } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

/**
 * The path parameter. A missing, empty or over-191-character id is a 400
 * `VALIDATION_ERROR` through apiHandler's ZodError map, before any read. No
 * message repeats the input.
 */
const UndoFulfilmentParamsSchema = z.object({
  orderId: z.string().min(1).max(191),
});

/**
 * GET /api/orders/[orderId]/undo-fulfilment — what of one store order's
 * fulfilment can be put back, and where (plan 2026-12-07-undo-fulfilment REV
 * 1.4, U-1; the Undo fulfilment dialog's read).
 *
 * Any approved member of the order's company reads it (K-2; admins any
 * order); a missing order and a foreign one are the same 404 `NOT_FOUND`. The
 * reply lists the fulfilled lines that can be put back, each with its units
 * and its ONE location, the lines that cannot (with a reason class), and the
 * units taken out for the order outside the fulfilment (K-7). A cancelled
 * order answers `cancelled: true` and nothing else (K-5). More than 1,000
 * ledger rows refuses every line `too-large`, never a partial list. A read
 * failure or the 3 s budget answers 503 `UNDO_READ_UNAVAILABLE`.
 *
 * READ-ONLY: no statement it reaches writes. Its own rate-limit bucket,
 * `orders:undo-fulfilment-read`, per user, at the default limit (UF-G1-11).
 */
export const GET = apiHandler(async (
  request: NextRequest,
  { params }: { params: { orderId: string } }
) => {
  const { user } = await requireApproved();

  const rateLimitHeaders = enforceRateLimit(request, 'orders:undo-fulfilment-read', {
    identifier: user.id.toString(),
  });

  const { orderId } = UndoFulfilmentParamsSchema.parse(params);

  const reply = await readUndoFulfilment(prisma, {
    orderId,
    user: { id: user.id, isAdmin: user.isAdmin },
    now: new Date(),
  });

  return applyRateLimitHeaders(NextResponse.json(reply), rateLimitHeaders);
});
