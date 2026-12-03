/**
 * @jest-environment node
 *
 * Facelift F3 S1R-b FR1 (code review CR-2, CR-3) — THE WORKBENCH READS'
 * SHARED BUDGET, `runWithinBudget` (`lib/workbench/read-budget.ts`), on its
 * own, under fake timers. The queue and explain route suites drive it through
 * their reads; this suite pins the helper's four behaviours directly:
 *
 *   (a) the timer wins, then the losing work rejects: the caller gets the
 *       mapped error, and no `unhandledRejection` fires;
 *   (b) an `AppError` from the work passes through unchanged, unlogged;
 *   (c) a success leaves no timer pending;
 *   (d) a work function that throws SYNCHRONOUSLY (before it returns a
 *       promise) is mapped and logged like any failure, and its timer is
 *       cleared (CR-3: the work starts inside the `try`).
 *
 * Each timer case first sees the budget's timer pending (`getTimerCount() ===
 * 1`), so "no timer pending" afterwards is not vacuous.
 *
 * (a)'S WITNESSES, stated (probed while this suite was written):
 *   - the proof that no `unhandledRejection` fires is jest-circus (30), which
 *     listens on the real process and FAILS the running test on any unhandled
 *     rejection (a deliberately unhandled rejection failed the probe). FR2
 *     (FD1-2) removed the `process.on("unhandledRejection")` listener this
 *     case used to carry: the test environment's `process` is jest's copy, a
 *     deliberately unhandled rejection reached it 0 times, so its assertion
 *     could never fail. The case still lets the late rejection land (two real
 *     turns) while the test runs, so jest-circus sees it if it escapes.
 *   - the helper's `.catch` on the loser is belt and braces: `Promise.race`
 *     itself hangs a rejection handler on every element, so a race loser
 *     with no `.catch` raises no unhandled rejection either (probed). No
 *     behavioural assertion can see the `.catch` go, so (a) also pins its
 *     spelling with a spy on the loser's `catch` (CR-2: it was pinned nowhere).
 */

import { AppError } from "@/lib/error-handling";
import { READ_BUDGET_MS, runWithinBudget } from "@/lib/workbench/read-budget";

const PREFIX = "[budget-suite]";
const onUnavailable = {
  logPrefix: PREFIX,
  error: () => new AppError("Unavailable right now.", "TEST_UNAVAILABLE", 503),
};

let consoleError: jest.SpyInstance;
/** Every console.error line, as one string each. */
const errorLines = () => consoleError.mock.calls.map((args) => args.map((a: unknown) => String(a)).join(" "));

/** One real macrotask turn: node's rejection tracker has run by its end. */
const realTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  // The clock and the timers are fake; the turns node's rejection tracker rides are not.
  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate"] });
  consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  jest.useRealTimers();
  consoleError.mockRestore();
});

describe("runWithinBudget (lib/workbench/read-budget.ts)", () => {
  it("(a) the timer wins, then the losing work rejects: the mapped error, and NO unhandledRejection", async () => {
    let rejectLoser!: (err: unknown) => void;
    const loser = new Promise<never>((_resolve, reject) => (rejectLoser = reject));
    const loserCatch = jest.spyOn(loser, "catch");
    const result = runWithinBudget(() => loser, onUnavailable);
    const outcome = result.then(
      () => "resolved",
      (err: unknown) => err,
    );
    expect(jest.getTimerCount()).toBe(1);
    // The helper's own handler on the loser (the spelling pin; see the header).
    expect(loserCatch).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(READ_BUDGET_MS);
    const err = await outcome;
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ code: "TEST_UNAVAILABLE", statusCode: 503 });
    expect(errorLines()).toEqual([`${PREFIX} unavailable (QueueBudgetExceeded)`]);
    expect(jest.getTimerCount()).toBe(0);

    // The loser rejects AFTER the race settled: nobody is left to hear it.
    // Two real turns while this test still runs: an escaped rejection would
    // reach jest-circus here and fail it (the proof; see the header).
    rejectLoser(new Error("the losing statement failed late"));
    await realTurn();
    await realTurn();
    // Nothing more is logged for it either.
    expect(errorLines()).toEqual([`${PREFIX} unavailable (QueueBudgetExceeded)`]);
  });

  it.each<[string, (err: AppError) => (deadline: number) => Promise<never>]>([
    ["rejected", (err) => async () => Promise.reject(err)],
    [
      "thrown synchronously",
      (err) => (): Promise<never> => {
        throw err;
      },
    ],
  ])("(b) an AppError %s by the work passes through unchanged, and is not logged", async (_label, make) => {
    const notFound = new AppError("Order not found", "NOT_FOUND", 404);
    await expect(runWithinBudget(make(notFound), onUnavailable)).rejects.toBe(notFound);
    expect(consoleError).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it("(c) a success answers the work's value, handed its deadline, and leaves no timer pending", async () => {
    const start = Date.now();
    let finish!: (value: string) => void;
    let handed: number | undefined;
    const result = runWithinBudget((deadline) => {
      handed = deadline;
      return new Promise<string>((resolve) => (finish = resolve));
    }, onUnavailable);
    // While the work runs, the budget's timer is pending.
    expect(jest.getTimerCount()).toBe(1);
    expect(handed).toBe(start + READ_BUDGET_MS);

    finish("the reply");
    await expect(result).resolves.toBe("the reply");
    expect(jest.getTimerCount()).toBe(0);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("(d) a work function that throws SYNCHRONOUSLY: the mapped error, the log line by name only, no pending timer", async () => {
    const work = (): Promise<never> => {
      throw new RangeError("SECRET-SYNC-DETAIL");
    };
    const outcome = runWithinBudget(work, onUnavailable).then(
      () => "resolved",
      (err: unknown) => err,
    );
    const err = await outcome;
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ code: "TEST_UNAVAILABLE", statusCode: 503, message: "Unavailable right now." });
    expect(errorLines()).toEqual([`${PREFIX} unavailable (RangeError)`]);
    expect(errorLines().join("\n")).not.toContain("SECRET-SYNC-DETAIL");
    expect(jest.getTimerCount()).toBe(0);
  });
});
