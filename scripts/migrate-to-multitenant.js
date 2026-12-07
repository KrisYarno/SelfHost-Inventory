#!/usr/bin/env node

/**
 * Multi-tenant BOOTSTRAP (the compose `migrate` step runs this on EVERY deploy).
 *
 * This script:
 * 1. Creates a "Default Company" with slug "default" ONLY when the companies
 *    table is empty (a fresh install).
 * 2. Nothing else. It never re-creates a company an admin deleted, and it never
 *    reads or writes users or memberships (prod fixes 2026-12-07, F-1' / K-1).
 *    The old version upserted EVERY user, soft-deleted ones included, into the
 *    "default" company on every deploy, so a deleted Default Company and every
 *    membership an admin had removed came back with the next deploy.
 *
 * Products are GLOBAL (shared inventory) and do NOT belong to companies.
 *
 * Idempotent, no transaction: a re-run converges. It prints ONE stable line,
 * counts only (no emails, no names), so a deploy log shows which version ran:
 *   [multitenant-bootstrap] v2 companies=<n> created=<0|1> memberships_written=0
 * where <n> is the number of companies after the run.
 *
 * Importing this file runs nothing (tests require `bootstrap`); only direct
 * execution does, and a failed run sets a nonzero exit code so the migrate step
 * fails and the app does not start on top of it.
 */

const DEFAULT_COMPANY_SLUG = "default";
const DEFAULT_COMPANY_NAME = "Default Company";

async function bootstrap(prisma) {
  const before = await prisma.company.count();
  const created = before === 0 ? 1 : 0;

  if (created === 1) {
    await prisma.company.create({
      data: { name: DEFAULT_COMPANY_NAME, slug: DEFAULT_COMPANY_SLUG },
    });
  }

  const companies = before + created;
  console.log(
    `[multitenant-bootstrap] v2 companies=${companies} created=${created} memberships_written=0`
  );
  return { companies, created, membershipsWritten: 0 };
}

module.exports = { bootstrap, DEFAULT_COMPANY_SLUG, DEFAULT_COMPANY_NAME };

if (require.main === module) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PrismaClient } = require("@prisma/client");
  const prisma = new PrismaClient();

  bootstrap(prisma)
    .catch((error) => {
      console.error("Multi-tenant bootstrap failed:", error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
