"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import {
  UNDO_FULFILMENT_BUTTON,
  UndoFulfilmentDialog,
  type UndoFulfilmentSettled,
} from "@/components/orders/undo-fulfilment-dialog";
import { orderGates } from "@/components/workbench/order-list";
import { useIsMobile } from "@/hooks/use-is-mobile";
import { useOrderExplain } from "@/hooks/use-order-explain";
import { useWorkbench } from "@/hooks/use-workbench";
import { SESSION_ENDED_SENTENCE } from "@/hooks/use-workbench-queue";
import { SKIPPED_LINE_COPY, type SkippedLineClass } from "@/lib/workbench/skipped-lines";
import {
  CHECK_AGAIN,
  DETAILS_HEADINGS,
  DETAILS_LINE_REASON,
  DETAILS_LOAD_FAILED,
  DETAILS_NOT_AVAILABLE,
  DETAILS_WORD,
  NAME_NOT_RECORDED,
  NOTHING_COUNTABLE,
  NOTHING_LINKED,
  ONLY_LINKED_LISTED,
  ORDER_NOT_AVAILABLE_SENTENCE,
  PATH_PHRASES,
  READ_FAILED_SENTENCE,
  RETRY_WORD,
  TOO_MANY_MOVEMENTS,
  TRY_AGAIN,
  UNKNOWN_DEDUCTION_ACK,
  WAITING_SENTENCE,
  WORKED_OUT_FROM_LOG,
  checkedAt,
  describePartly,
  detailsTitle,
  itemsNotSetUp,
  owedOf,
  productLine,
  stillToPack,
} from "@/lib/workbench/to-pack-copy";
import { explainPathOf, type ExplainMovement } from "@/types/workbench-explain";
import type { SelectedExternalOrder } from "@/types/workbench";

/**
 * ORDER DETAILS (facelift F3 S1R-b, plan B-13..B-16 as amended by REV 2
 * R2-1, R2-2, R2-4, R2-10..R2-12 and REV 2.1 FV-2, FV-3, FV-5, FV-13, FV-14;
 * spec §15.6 as amended by §15.6.1). The open-order banner's "Details"
 * button and the panel it opens: what the order holds (Items) and what was
 * taken out for it (the explain read's movements: when, who, how, what).
 *
 *   - THE SHELL (`OrderDetails`) is always mounted in the banner. It owns the
 *     panel's `open` state and calls `useIsMobile(1024)` (FV-14: here, not in
 *     the body, which mounts on open and would start on the wrong side), and
 *     reads nothing: the To pack list's suites render it with no query client
 *     (R2-12). Below 1024 px the panel is a bottom sheet (`h-[85vh]`, the
 *     footer pinned); from 1024 px up a right-side overlay, never a column.
 *   - OPENING RE-CHECKS THE ORDER (R2-2, FV-2): the "Details" click calls the
 *     page's `recheckOrderFacts(orderId)` (the `onRecheckOrderFacts` prop), from
 *     the click handler, never a mount effect (StrictMode would issue it
 *     twice), and the body's read goes out as it mounts, so both halves are
 *     current. Check again (and the summary's Retry) does both again; each is
 *     held while either read is in flight. The re-check's side effects are the
 *     Complete dialog's own: a failed read stamps the unknown deduction (FR2
 *     QA-2: unless the order is refused, which keeps its facts), a changed one
 *     turns on the changed-since-open refusal. FR3 (FD2-2): it resolves `true`
 *     only for a known answer it stamped, and only then does the footer say
 *     "Checked at".
 *   - THE BODY mounts only while open: Items (no read; it always renders),
 *     "What was taken out" (`useOrderExplain`, keyed by the order and the
 *     store's `selectionSeq`), and the footer.
 *   - Items (K-1, R2-1): ONE summary for the order, by the gate ladder, then
 *     one row per stored line, "[name] ×[quantity]" and its reason when it
 *     won't come out of stock. No per-item figure.
 *   - A reply renders only when its `orderId` is THIS order's (R2-3; the
 *     store's id is the server's canonical one); a failed read shows its
 *     state, never an older reply's movements (FV-5).
 *
 * Closing the panel changes nothing. It never gates Complete: only the
 * re-check does, as the dialog's does.
 *
 * UNDO FULFILMENT (plan 2026-12-07-undo-fulfilment REV 1.4, U-7 as amended
 * by UF-G1R-3 + UF-OCR-3; M3): the footer's "Undo fulfilment…" beside Check
 * again opens the shared `UndoFulfilmentDialog` (`host="workbench"`). It
 * shows only while the explain read has a reply for THIS order, not
 * truncated, that lists a `fulfil` movement (explain already says what was
 * taken out, so no new read decides it), and only when the host wired the
 * rebuild (`onUndoFulfilmentDone`): this panel exists only for the order in
 * the cart, so a done undo must rebuild the cart from the order, never leave
 * it holding the old fulfilled facts. The dialog's open state lives in the
 * shell, so a rebuild (a new selection, the explain read loading again)
 * never closes it or its result.
 *
 * FR3-8 (UF-UCR-9): the page hears more than `done`. An `unknown` outcome, or
 * a refusal because the order changed (`UNDO_LEDGER_MISMATCH`), re-checks the
 * order (the same re-check as Check again) while it is still the selected
 * one, so the cart's facts catch up with whatever the undo may have done.
 * FR3-10 (UF-UOC-4): when the dialog closes, focus goes back to its opener,
 * or to the panel when the opener is gone (a rebuild reloads the list it
 * sits under).
 */

/** R2-12: the spec's "phone" is everything below `lg` (1024 px). */
const PHONE_BELOW_PX = 1024;

interface OrderDetailsProps {
  /** The selected store order (the banner's). */
  order: SelectedExternalOrder;
  /**
   * The page's `recheckOrderFacts` (FV-2): re-reads the order's facts and
   * re-stamps them; resolves when its read settles and never rejects. FR3
   * (FD2-2): it resolves `true` only when the answer was a known deduction
   * for this order and was stamped, `false` otherwise. Optional: without it,
   * Check again re-reads the movements only, and "Checked at" never shows
   * (nothing checked the order).
   */
  onRecheckOrderFacts?: (orderId: string) => Promise<boolean>;
  /**
   * Undo fulfilment M3 (U-7, UF-G1R-3): the page's rebuild after a DONE undo
   * from this panel's dialog; called with the order's id, and never rejects.
   * Optional: without it the panel offers no "Undo fulfilment…" (nothing
   * would rebuild the cart).
   */
  onUndoFulfilmentDone?: (orderId: string) => Promise<void>;
}

export function OrderDetails({ order, onRecheckOrderFacts, onUndoFulfilmentDone }: OrderDetailsProps) {
  const [open, setOpen] = useState(false);
  // M3: the undo dialog's, in the shell (see the header).
  const [undoOpen, setUndoOpen] = useState(false);
  // FR3-10: the undo dialog's opener (in the body's footer), and the panel.
  const undoOpenerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // FV-14: in the always-mounted shell. It starts false and settles on mount.
  const isPhone = useIsMobile(PHONE_BELOW_PX);

  // FV-2: the page's re-check, tracked so Check again holds while it runs.
  // Only the latest one counts; a settle after unmount does nothing.
  // FR3 (FD2-2): `recheckKnown` is whether the latest one resolved `true`.
  const [rechecking, setRechecking] = useState(false);
  const [recheckKnown, setRecheckKnown] = useState(false);
  const recheckSeqRef = useRef(0);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);
  const orderId = order.id;
  const recheck = useCallback(() => {
    if (!onRecheckOrderFacts) return;
    const mine = ++recheckSeqRef.current;
    setRechecking(true);
    setRecheckKnown(false);
    const settle = (known: boolean) => {
      if (aliveRef.current && mine === recheckSeqRef.current) {
        setRechecking(false);
        setRecheckKnown(known);
      }
    };
    let pending: Promise<boolean>;
    try {
      pending = Promise.resolve(onRecheckOrderFacts(orderId));
    } catch {
      pending = Promise.resolve(false);
    }
    // Only a `true` is a check: anything else, or a rejection, is not.
    pending.then(
      (known) => settle(known === true),
      () => settle(false)
    );
  }, [onRecheckOrderFacts, orderId]);

  // R2-2, FV-2: opening re-checks the order, from the click (never an effect).
  const openDetails = () => {
    setOpen(true);
    recheck();
  };

  // M3 (U-7): a done undo hands the order to the page's rebuild. The page's
  // handler never rejects; a rejection against that contract is swallowed.
  const undoDone = useCallback(() => {
    if (!onUndoFulfilmentDone) return;
    Promise.resolve(onUndoFulfilmentDone(orderId)).catch(() => undefined);
  }, [onUndoFulfilmentDone, orderId]);

  // FR3-8 (UF-UCR-9): an undo that may have moved stock, or was refused
  // because the order changed, re-checks the order while it is still the
  // selected one. A `done` is the rebuild's (above), never this.
  const undoSettled = useCallback(
    (outcome: UndoFulfilmentSettled) => {
      const recheckNeeded =
        outcome.kind === "unknown" || (outcome.kind === "refused" && outcome.code === "UNDO_LEDGER_MISMATCH");
      if (!recheckNeeded || useWorkbench.getState().selectedExternalOrder?.id !== orderId) return;
      recheck();
    },
    [orderId, recheck]
  );

  return (
    <>
      {/* R2-12: its own row under the number/pill row, left-aligned, 44 px,
          away from the banner's 28 px clear X. */}
      <div data-testid="order-details-row" className="mt-2 flex justify-start">
        <Button type="button" variant="outline" size="sm" className="min-h-[44px]" onClick={openDetails}>
          {DETAILS_WORD}
        </Button>
      </div>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          ref={panelRef}
          side={isPhone ? "bottom" : "right"}
          className={isPhone ? "h-[85vh] flex flex-col" : "flex flex-col"}
          aria-describedby={undefined}
        >
          <SheetHeader>
            <SheetTitle>{detailsTitle(order.orderNumber)}</SheetTitle>
          </SheetHeader>
          {open && (
            <OrderDetailsBody
              order={order}
              open={open}
              rechecking={rechecking}
              recheckKnown={recheckKnown}
              onRecheck={recheck}
              onUndoFulfilment={onUndoFulfilmentDone ? () => setUndoOpen(true) : null}
              undoOpenerRef={undoOpenerRef}
            />
          )}
        </SheetContent>
      </Sheet>
      {/* M3 (U-7): renders nothing while closed, so every open reads afresh. */}
      <UndoFulfilmentDialog
        orderId={orderId}
        open={undoOpen}
        onOpenChange={setUndoOpen}
        host="workbench"
        onDone={undoDone}
        onSettled={undoSettled}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (undoOpenerRef.current ?? panelRef.current)?.focus();
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Items (K-1; R2-1, FV-3)
// ---------------------------------------------------------------------------

/** A count (a non-negative safe integer): the only figure the summary prints. */
const isCount = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;

/**
 * The Items summary, first match (R2-1):
 *   1. `orderGates`' refusal (cancelled, fully taken out, changed since open);
 *   2. unknown because the re-check failed (`read-failed`): §15.2's "Couldn't
 *      check this order right now." with Retry (= Check again), the Retry
 *      hidden while the explain view is `session-ended` or `not-found` (FR1
 *      OC-2: it cannot succeed there);
 *   3. unknown otherwise: `UNKNOWN_DEDUCTION_ACK`;
 *   4. partly: `describePartly`'s line (§15.2's partly lines);
 *   5. none with a positive owed figure N: "[N] still to pack", plus " · " and
 *      "[k] item(s) not set up" when `untrackedLines` k > 0 (FV-3: the
 *      deduction's count, as the list row says it);
 *   6. none with N = 0 and k > 0: the "None of this order's items are set
 *      up" sentence;
 *   7. anything else (no deduction; an owed figure absent or null): nothing.
 */
function itemsSummary(order: SelectedExternalOrder): { text: string; retry: boolean } | null {
  const { refusal } = orderGates(order);
  if (refusal !== null) return { text: refusal, retry: false };
  const deduction = order.deduction;
  if (!deduction) return null;
  if (deduction.state === "unknown") {
    return deduction.reasons.includes("read-failed")
      ? { text: READ_FAILED_SENTENCE, retry: true }
      : { text: UNKNOWN_DEDUCTION_ACK, retry: false };
  }
  if (deduction.state === "partly") return { text: describePartly(deduction).line, retry: false };
  if (deduction.state === "none") {
    const owed = owedOf(deduction);
    const untracked = isCount(deduction.untrackedLines) ? deduction.untrackedLines : 0;
    if (owed !== null && owed !== undefined && owed > 0) {
      return {
        text: untracked > 0 ? `${stillToPack(owed)} · ${itemsNotSetUp(untracked)}` : stillToPack(owed),
        retry: false,
      };
    }
    if (owed === 0 && untracked > 0) return { text: NOTHING_COUNTABLE, retry: false };
  }
  return null;
}

/**
 * An item row's reason (R2-1, FV-15): §15.2's words for a line not set up or
 * linked to nothing, table N's for the other three classes; none for a line
 * in the cart or fully fulfilled (FV-3: never the "Pack it as normal" tail).
 */
function lineReason(skippedClass: SkippedLineClass | null): string | null {
  if (skippedClass === null) return null;
  if (skippedClass === "unmapped" || skippedClass === "link-without-product") return SKIPPED_LINE_COPY[skippedClass];
  return DETAILS_LINE_REASON[skippedClass];
}

// ---------------------------------------------------------------------------
// What was taken out (R2-4, R2-8..R2-10, FV-5, FV-13)
// ---------------------------------------------------------------------------

/** The movement's "how": the path phrase, and " (worked out from the log)" when derived, never on `unknown`. */
function howOf(movement: ExplainMovement): string {
  const path = explainPathOf(movement.path);
  const phrase = PATH_PHRASES[path];
  return movement.pathSource === "derived" && path !== "unknown" ? `${phrase}${WORKED_OUT_FROM_LOG}` : phrase;
}

/**
 * "[when] · [who] · [how]" (R2-10). A time that does not parse says nothing rather than "Invalid Date".
 * FR2 (FD1-3): a username that is blank after trimming reads "name not recorded" too, a
 * client-side belt (the server already sends `movedBy: null` for one).
 */
function movementLine(movement: ExplainMovement): string {
  const at = new Date(movement.at);
  const when = Number.isNaN(at.getTime()) ? null : at.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  const username = movement.movedBy?.username;
  const who = typeof username === "string" && username.trim() !== "" ? username : NAME_NOT_RECORDED;
  return [when, who, howOf(movement)].filter((part): part is string => part !== null).join(" · ");
}

function OrderDetailsBody({
  order,
  open,
  rechecking,
  recheckKnown,
  onRecheck,
  onUndoFulfilment,
  undoOpenerRef,
}: {
  order: SelectedExternalOrder;
  open: boolean;
  rechecking: boolean;
  /** FR3 (FD2-2): the latest re-check answered a known deduction for this order. */
  recheckKnown: boolean;
  onRecheck: () => void;
  /** M3: opens the undo dialog; null when the host wired no rebuild (no button). */
  onUndoFulfilment: (() => void) | null;
  /** FR3-10: the shell's ref to the undo button, where focus returns when the dialog closes. */
  undoOpenerRef: RefObject<HTMLButtonElement>;
}) {
  const selectionSeq = useWorkbench((s) => s.selectionSeq);
  const explain = useOrderExplain({ orderId: order.id, selectionSeq, enabled: open });
  // FV-2: Check again and Retry hold while either read is in flight.
  const busy = rechecking || explain.inFlight;
  const checkAgain = () => {
    onRecheck();
    void explain.refetch();
  };

  // R2-3: a reply renders only for THIS order; any other is never shown, and
  // reads as a failed read (Try again), not as a list.
  const raw = explain.view;
  const view = raw.kind === "reply" && raw.reply.orderId !== order.id ? { kind: "failure" as const, failure: "failed" as const } : raw;
  const shown = view.kind === "reply" ? view.reply : null;

  const summary = itemsSummary(order);
  // FR1 OC-2: no Retry that cannot succeed. While the read says the session
  // ended or the order is not this user's, the summary keeps its sentence and
  // offers no Retry (Check again stays in the footer).
  const retryCanSucceed = !(view.kind === "failure" && (view.failure === "session-ended" || view.failure === "not-found"));
  // M3 (U-7): only over a loaded, untruncated reply for this order that lists
  // a fulfil movement; never while it loads, failed or is truncated.
  const canUndo =
    onUndoFulfilment !== null &&
    shown !== null &&
    shown.truncated !== true &&
    shown.movements.some((movement) => explainPathOf(movement.path) === "fulfil");
  const muted = "text-sm text-muted-foreground";

  let takenOut: ReactNode;
  if (view.kind === "loading") {
    takenOut = (
      <div data-testid="order-details-loading" className="space-y-1.5" aria-hidden="true">
        <Skeleton className="h-10 w-full rounded-lg" />
        <Skeleton className="h-10 w-full rounded-lg" />
      </div>
    );
  } else if (view.kind === "offline") {
    takenOut = <p className={muted}>{WAITING_SENTENCE}</p>;
  } else if (view.kind === "failure") {
    takenOut =
      view.failure === "unavailable" ? (
        <p className={muted}>{DETAILS_NOT_AVAILABLE}</p>
      ) : view.failure === "not-found" ? (
        <p className={muted}>{ORDER_NOT_AVAILABLE_SENTENCE}</p>
      ) : view.failure === "session-ended" ? (
        <p role="status" className="text-sm text-destructive">
          {SESSION_ENDED_SENTENCE}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-sm text-destructive">{DETAILS_LOAD_FAILED}</p>
          <span aria-hidden="true" className="text-muted-foreground">
            &middot;
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-[44px]"
            disabled={explain.inFlight}
            onClick={() => void explain.refetch()}
          >
            {TRY_AGAIN}
          </Button>
        </div>
      );
  } else if (shown !== null && shown.truncated === true) {
    // R2-9, FV-13: never a partial list, and never the under-list line here.
    takenOut = <p className={muted}>{TOO_MANY_MOVEMENTS}</p>;
  } else if (shown !== null) {
    takenOut = (
      <>
        {shown.movements.length === 0 ? (
          <p className={muted}>{NOTHING_LINKED}</p>
        ) : (
          <ul data-testid="order-details-movements" className="space-y-2">
            {shown.movements.map((movement, index) => (
              <li key={movement.batchId ?? `no-batch-${index}`} className="rounded-lg border border-border/60 px-3 py-2">
                <p className="text-xs text-muted-foreground">{movementLine(movement)}</p>
                <ul className="mt-0.5 text-sm">
                  {movement.products.map((product) => (
                    <li key={product.productId}>{productLine(product.name, product.out, product.back)}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">{ONLY_LINKED_LISTED}</p>
      </>
    );
  }

  return (
    <>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto">
        <section data-testid="order-details-items" className="space-y-2">
          <h3 className="text-sm font-semibold">{DETAILS_HEADINGS.items}</h3>
          {summary && (
            <div data-testid="order-details-summary" className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <p className="text-sm">{summary.text}</p>
              {summary.retry && retryCanSucceed && (
                <Button type="button" variant="outline" size="sm" className="min-h-[44px]" disabled={busy} onClick={checkAgain}>
                  {RETRY_WORD}
                </Button>
              )}
            </div>
          )}
          {order.orderLines && order.orderLines.length > 0 && (
            <ul data-testid="order-details-lines" className="space-y-1 text-sm">
              {order.orderLines.map((line) => {
                const reason = lineReason(line.skippedClass);
                return (
                  <li key={line.itemId}>
                    <span className="font-medium">{`${line.name} ×${line.quantity}`}</span>
                    {reason !== null && (
                      <>
                        {" "}
                        <span className="text-muted-foreground">{reason}</span>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <section data-testid="order-details-taken-out" className="space-y-2">
          <h3 className="text-sm font-semibold">{DETAILS_HEADINGS.takenOut}</h3>
          {takenOut}
        </section>
      </div>
      {/* R2-11: the footer, pinned. "Checked at" only while a reply is shown (FV-5 (a)) AND the
          order's re-check is not in flight (FR2 QA-3) AND that re-check answered a known deduction
          for this order (FR3 FD2-2): the time stands for both reads, so a failed check shows none. */}
      <div
        data-testid="order-details-footer"
        className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border pb-[env(safe-area-inset-bottom)] pt-3 text-xs text-muted-foreground"
      >
        {shown !== null && !rechecking && recheckKnown && (
          <>
            <span>
              {checkedAt(
                new Date(explain.dataUpdatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
              )}
            </span>
            <span aria-hidden="true">&middot;</span>
          </>
        )}
        <Button type="button" variant="outline" size="sm" className="min-h-[44px]" disabled={busy} onClick={checkAgain}>
          {CHECK_AGAIN}
        </Button>
        {canUndo && (
          <Button
            ref={undoOpenerRef}
            type="button"
            variant="outline"
            size="sm"
            className="min-h-[44px]"
            onClick={onUndoFulfilment}
          >
            {UNDO_FULFILMENT_BUTTON}
          </Button>
        )}
      </div>
    </>
  );
}
