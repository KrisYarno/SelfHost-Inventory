/**
 * THE S1R-a1 CLIENT LIST GUARDS, FROZEN AT `59bcac4` (facelift F3 S1R-a2, plan
 * Pins "Skew", OC-7, G1-5).
 *
 * SOURCE SHA: 59bcac4 ("feat(F3 S1R-a1): the To pack queue starts at deploy"),
 * the build an open workbench tab may still be running when the S1R-a2 server
 * deploys (main `96dde77` merged it with the same tree). The block below is
 * copied VERBATIM from `git show 59bcac4:hooks/use-workbench-queue.ts` lines
 * 56-118 (`isRecord`, `isCount`, `isRenderableRow`, `isCounts`,
 * `isDefinitions`, `isListReply`, `isAllReply`), never edited, so a pin that
 * reads an a2 reply through it reads it exactly as an a1 tab would. An a2
 * reply that fails here (its `companyFilter` echo, filtered or not) would
 * break every open a1 tab.
 *
 * Not a test suite (the root jest config ignores `__tests__/fixtures/`).
 */

import type { QueueAllReply, QueueListReply } from "@/types/workbench-queue";

// ===========================================================================
// The list-guard block: VERBATIM from 59bcac4:hooks/use-workbench-queue.ts:56-118.
// Between the two marker lines, not one byte is this file's own; the export
// below them is.
// ===========================================================================

// ---- BEGIN VERBATIM 59bcac4:hooks/use-workbench-queue.ts:56-118 ----
function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isCount(x: unknown): boolean {
  return typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
}

/**
 * Enough of a row to render it: the fields the list reads without a fallback.
 * F3 S1R-a: `deduction.owedUnits` is read with one (`owedOf`), so it may be
 * absent (an S1 server); when present it is a count or null, as the owner says.
 */
function isRenderableRow(x: unknown): boolean {
  return (
    isRecord(x) &&
    typeof x.id === "string" &&
    typeof x.orderNumber === "string" &&
    isRecord(x.store) &&
    typeof x.createdAt === "string" &&
    typeof x.lineCount === "number" &&
    typeof x.unitCount === "number" &&
    typeof x.undeductibleLineCount === "number" &&
    isRecord(x.deduction) &&
    Array.isArray(x.deduction.reasons) &&
    (x.deduction.owedUnits === undefined || x.deduction.owedUnits === null || isCount(x.deduction.owedUnits))
  );
}

/** F3 S1R-a: `counts.unknown` absent (an S1 server) or a count. */
function isCounts(x: unknown): boolean {
  return x === null || (isRecord(x) && (x.unknown === undefined || isCount(x.unknown)));
}

/** F3 S1R-a: `definitions.unknown` absent (an S1 server) or a string. */
function isDefinitions(x: unknown): boolean {
  return isRecord(x) && (x.unknown === undefined || typeof x.unknown === "string");
}

function isListReply(x: unknown): x is QueueListReply {
  return (
    isRecord(x) &&
    (x.scope === "ok" || x.scope === "no-memberships") &&
    typeof x.generatedAt === "string" &&
    isCounts(x.counts) &&
    isDefinitions(x.definitions) &&
    typeof x.truncated === "boolean" &&
    Array.isArray(x.orders) &&
    x.orders.every(isRenderableRow)
  );
}

function isAllReply(x: unknown): x is QueueAllReply {
  return (
    isRecord(x) &&
    (x.scope === "ok" || x.scope === "no-memberships") &&
    typeof x.generatedAt === "string" &&
    typeof x.hasMore === "boolean" &&
    (x.nextCursor === null || typeof x.nextCursor === "string") &&
    Array.isArray(x.orders) &&
    x.orders.every(isRenderableRow)
  );
}
// ---- END VERBATIM ----

/** The S1R-a1 list and Show all guards, exported for the skew pins (their bodies above are a1's, untouched). */
export { isListReply, isAllReply };
