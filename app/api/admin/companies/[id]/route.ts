import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, apiHandler, requireCSRF } from "@/lib/api-utils";
import prisma from "@/lib/prisma";
import { recordChange, diff } from "@/lib/change-tracking";
import { CompanyInputSchema } from "@/lib/validation/companies";

export const dynamic = "force-dynamic";

/**
 * A membership counts toward a company's users only while its user is active.
 * A soft-deleted user's membership can never be removed in the app (the admin
 * users list hides deleted users), so counting it made such a company
 * undeletable (prod fixes 2026-12-07, F-2′). The list route uses the same filter.
 */
const ACTIVE_USER_MEMBERSHIP = { user: { deletedAt: null } } as const;

/**
 * GET /api/admin/companies/[id]
 * Get single company (admin only)
 */
export const GET = apiHandler(async (
  request: NextRequest,
  { params }: { params: { id: string } }
) => {
  await requireAdmin();

  const company = await prisma.company.findUnique({
    where: { id: params.id },
    include: {
      _count: {
        select: {
          // Active users only, the same count the DELETE guard uses (F-2′).
          users: { where: ACTIVE_USER_MEMBERSHIP },
          integrations: true,
          orders: true,
        },
      },
    },
  });

  if (!company) {
    return NextResponse.json({ error: "Company not found" }, { status: 404 });
  }

  return NextResponse.json({ company });
});

/**
 * PUT /api/admin/companies/[id]
 * Update company
 */
export const PUT = apiHandler(async (
  request: NextRequest,
  { params }: { params: { id: string } }
) => {
  const { user } = await requireAdmin();

  await requireCSRF(request);

  const body = await request.json();
  const { name, slug } = CompanyInputSchema.parse(body);

  // Check if slug is being changed and if it conflicts
  const existing = await prisma.company.findUnique({
    where: { slug },
  });

  if (existing && existing.id !== params.id) {
    return NextResponse.json(
      { error: "A company with this slug already exists" },
      { status: 409 }
    );
  }

  // Fetch the before-image BY ID (today only the slug-collision row is read),
  // update, and record the diff in ONE tx. Empty diff => no event (ER-B9).
  const company = await prisma.$transaction(async (tx) => {
    const before = await tx.company.findUniqueOrThrow({
      where: { id: params.id },
      select: { name: true, slug: true },
    });

    const updated = await tx.company.update({
      where: { id: params.id },
      data: { name, slug },
    });

    const changes = diff(before, { name, slug }, ["name", "slug"]);
    if (Object.keys(changes).length > 0) {
      await recordChange(tx, {
        actor: { userId: user.id },
        actionType: "COMPANY_UPDATE",
        entityType: "COMPANY",
        entityId: params.id,
        companyId: params.id,
        action: `Updated company "${before.name}"`,
        changes,
      });
    }

    return updated;
  });

  return NextResponse.json({ company });
});

/**
 * DELETE /api/admin/companies/[id]
 * Delete a company that has no active users, integrations or orders. The
 * memberships of soft-deleted users go with it.
 */
export const DELETE = apiHandler(async (
  request: NextRequest,
  { params }: { params: { id: string } }
) => {
  const { user } = await requireAdmin();

  await requireCSRF(request);

  // The guard's read, the membership clean-up, the delete and the R-D11 snapshot
  // all run in ONE tx (F-2′). Reading the guard inside the tx NARROWS the race
  // with a concurrent membership add; it does not close it. Under REPEATABLE READ
  // (InnoDB's default) the count reads the tx's snapshot, so a membership
  // committed after it is not counted, yet it still makes `company.delete` fail
  // on the user_companies FK (P2003): that surfaces as a 500, fail-closed, with
  // the whole tx (clean-up + delete + audit) rolled back. salesFacts cascade via
  // the DB.
  const outcome = await prisma.$transaction(async (tx) => {
    const company = await tx.company.findUnique({
      where: { id: params.id },
      include: {
        _count: {
          select: {
            users: { where: ACTIVE_USER_MEMBERSHIP },
            integrations: true,
            orders: true,
          },
        },
      },
    });

    if (!company) return { kind: "not-found" as const };

    // Prevent accidental deletion that would orphan users/data (P-B6 rev.):
    // salesFacts cascade with their integration and the guard already requires
    // zero integrations, so no salesFacts count/deleteMany is needed. Only ACTIVE
    // users block; the 409 body names each nonzero blocker so the admin knows
    // what to reassign.
    const { _count, ...companyRow } = company;
    const blockers: string[] = [];
    if (_count.users > 0) blockers.push(`${_count.users} users`);
    if (_count.integrations > 0) blockers.push(`${_count.integrations} integrations`);
    if (_count.orders > 0) blockers.push(`${_count.orders} orders`);
    if (blockers.length > 0) {
      return { kind: "blocked" as const, name: company.name, blockers };
    }

    // What is left are soft-deleted users' memberships (UserCompany has no
    // cascade). Read their ids for the audit, then remove exactly those: the
    // soft-deleted filter is load-bearing, a wider where would strip active users.
    const deletedUserMemberships = {
      companyId: params.id,
      user: { deletedAt: { not: null } },
    };
    const deletedMembers = await tx.userCompany.findMany({
      where: deletedUserMemberships,
      select: { userId: true },
      orderBy: { userId: "asc" },
    });
    const removed = await tx.userCompany.deleteMany({
      where: deletedUserMemberships,
    });

    await tx.company.delete({ where: { id: params.id } });
    await recordChange(tx, {
      actor: { userId: user.id },
      actionType: "COMPANY_DELETE",
      entityType: "COMPANY",
      entityId: params.id,
      companyId: params.id,
      action: `Deleted company "${company.name}"`,
      details: {
        snapshot: companyRow,
        cascade: {
          removedDeletedUserMemberships: {
            count: removed.count,
            userIds: deletedMembers.map((m) => m.userId),
          },
        },
      },
    });

    return { kind: "deleted" as const };
  });

  if (outcome.kind === "not-found") {
    return NextResponse.json({ error: "Company not found" }, { status: 404 });
  }

  if (outcome.kind === "blocked") {
    return NextResponse.json(
      {
        error: `Company "${outcome.name}" cannot be deleted: it still has ${outcome.blockers.join(
          ", "
        )}. Reassign or delete those first before deleting the company.`,
      },
      { status: 409 }
    );
  }

  return NextResponse.json({
    success: true,
    message: "Company deleted successfully",
  });
});
