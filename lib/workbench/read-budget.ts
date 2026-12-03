/**
 * THE WORKBENCH READS' BUDGET (facelift F3 S1R-b, plan REV 2 R2-6, REV 2.1
 * FV-8): one mechanism for the To pack queue (`lib/workbench/queue.ts`) and the
 * order explain read (`lib/workbench/explain.ts`), moved here from `queue.ts`
 * without a change in behaviour (the queue suites are the proof).
 *
 * 3 s from entry (G1-18). The deadline is checked between a read's own steps
 * (`checkDeadline`), each transaction's timeout is the budget left (at least
 * 500 ms) at REPEATABLE READ (`transactionOptions`), and a timer race bounds a
 * statement that hangs (`runWithinBudget`). Anything that is not an `AppError`
 * inside the budget (a Prisma error, a `RangeError`, the budget itself) becomes
 * the caller's own 503, never an empty reply, and the log line names only its
 * code or error name, after the caller's prefix.
 *
 * The timer's error class keeps its S1 name, `QueueBudgetExceeded`, for both
 * reads: the queue suite pins `[workbench-queue] unavailable (QueueBudgetExceeded)`,
 * and the explain read logs `[workbench-explain] unavailable (QueueBudgetExceeded)`.
 *
 * This module exports only what a second module imports (FV-8).
 */

import { Prisma } from '@prisma/client';

import { AppError } from '@/lib/error-handling';

/** The whole read, from entry (G1-18). */
export const READ_BUDGET_MS = 3000;
/** One transaction's floor, however little budget is left. */
const MIN_TRANSACTION_MS = 500;
const TRANSACTION_MAX_WAIT_MS = 1000;

/** The budget ran out (between steps, or a statement hung past it). */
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

export function checkDeadline(deadline: number): void {
  if (Date.now() > deadline) throw new QueueBudgetExceeded();
}

export function transactionOptions(deadline: number) {
  return {
    maxWait: TRANSACTION_MAX_WAIT_MS,
    timeout: Math.max(MIN_TRANSACTION_MS, deadline - Date.now()),
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
  };
}

/**
 * Run `work` (an async function, handed its deadline) under the 3 s budget.
 *
 * Three behaviours, unchanged from the queue's own race (FV-8): an `AppError`
 * from the work (a 400, a 404) passes through unchanged; when the timer wins,
 * the losing work's later rejection is swallowed, never an unhandled
 * rejection; and the timer is cleared in `finally`, so a read that succeeds
 * leaves none behind. Anything else is logged as
 * `<logPrefix> unavailable (<code or name>)` and replaced by
 * `onUnavailable.error()`.
 *
 * The work starts INSIDE the `try` (S1R-b FR1, CR-3): a work function that
 * throws synchronously, before it returns a promise, is mapped and logged like
 * any other failure, and its timer is still cleared.
 */
export async function runWithinBudget<T>(
  work: (deadline: number) => Promise<T>,
  onUnavailable: { logPrefix: string; error: () => AppError },
): Promise<T> {
  const deadline = Date.now() + READ_BUDGET_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new QueueBudgetExceeded()), READ_BUDGET_MS);
  });

  try {
    const running = work(deadline);
    // The race may settle on the timer first; the work's own rejection then has
    // nobody left to hear it, and must not surface as an unhandled rejection.
    running.catch(() => undefined);
    return await Promise.race([running, budget]);
  } catch (err) {
    if (err instanceof AppError) throw err;
    console.error(`${onUnavailable.logPrefix} unavailable (${errorTag(err)})`);
    throw onUnavailable.error();
  } finally {
    clearTimeout(timer);
  }
}
