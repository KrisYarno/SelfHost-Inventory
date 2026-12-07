import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { apiHandler, requireApproved } from '@/lib/api-utils';
import prisma from '@/lib/prisma';
import { readOrderExplain } from '@/lib/workbench/explain';

export const dynamic = 'force-dynamic';

/**
 * The query string (B-1). Unknown params are stripped (z.object's default), a
 * repeated `orderId` is last-wins (`Object.fromEntries`), and a missing, empty
 * or over-191-character id is a 400 `VALIDATION_ERROR` through apiHandler's
 * ZodError map, before any read. No message repeats the input.
 */
const ExplainQuerySchema = z.object({
  orderId: z.string().min(1).max(191),
});

/**
 * GET /api/workbench/explain?orderId=<id> — what was taken out for one order,
 * for the workbench's Order details panel (facelift F3 S1R-b, plan B-1; spec
 * §15.6 as amended by §15.6.1).
 *
 * An approved user reads an order of their OWN companies (admins any order);
 * a missing order and a foreign one are the same 404 `NOT_FOUND`. The reply
 * is the order's movements: per batch, when, who (a username only, D-S1R-1),
 * how (the §15.6 path table) and what (per product, out and back); more than
 * 1,000 rows answers `truncated: true` and no movements. A read failure or
 * the 3 s budget answers 503 `EXPLAIN_UNAVAILABLE`, never an empty list.
 *
 * READ-ONLY: no statement it reaches writes. The per-IP limit is the
 * middleware's (`PER_IP_LIMIT_OVERRIDES`, 60/min).
 */
export const GET = apiHandler(async (request: NextRequest) => {
  const { user } = await requireApproved();

  const query = ExplainQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams));

  const reply = await readOrderExplain(prisma, {
    user: { id: user.id, isAdmin: user.isAdmin },
    orderId: query.orderId,
    now: new Date(),
  });

  return NextResponse.json(reply);
});
