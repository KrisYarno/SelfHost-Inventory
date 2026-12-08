"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { StoreBadge } from "@/components/orders/store-badge";
import {
  restoredKey,
  useUndoFulfilmentRead,
  useUndoFulfilmentSubmit,
  type UndoSubmitItem,
  type UndoSubmitOutcome,
} from "@/hooks/use-undo-fulfilment";
import { SESSION_ENDED_SENTENCE } from "@/hooks/use-workbench-queue";
import { MAX_UNFULFILL_ITEMS } from "@/lib/inventory/request-limits";
import type { UndoFulfilmentReply, UndoLine, UndoRefusalReason } from "@/types/undo-fulfilment";

/**
 * UNDO FULFILMENT, AFTER THE FACT (plan 2026-12-07-undo-fulfilment REV 1.4:
 * U-2, U-3, U-4, U-5 and U-7 as amended by UF-OCR-8, FR1 UF-CR-1 and
 * UF-OCC-6; K-5, K-6, K-7). ONE dialog for every host: the Orders page's
 * detail sheet (`host="orders"`) and the workbench's Order details panel
 * (`host="workbench"`, M3).
 *
 * It reads `GET /api/orders/[orderId]/undo-fulfilment` itself and shows, per
 * fulfilled line, the units and the ONE location they go back to; the lines it
 * may not put back, with the reason (U-2: shown, never sent); and the units
 * taken out for the order outside the fulfilment (K-7: shown, never reversed
 * here). A cancelled order shows only where its stock goes instead (K-5).
 *
 * THE BODY (U-4): one item per ticked row, built from the read's own lines,
 * with `expectedUnits` = the `maxUnits` the row SHOWED (FR1, UF-CR-1): under
 * `expect: "ledger"` the route refuses a stale or re-sent partial undo. The
 * `notes` are the host's constant, never a username.
 *
 * COUNTS ARE INVENTORY UNITS (FR1, UF-OCC-6a): Confirm's N and the result's
 * total count a bundle row as its bundles x the sum of its components'
 * `perBundle`. A row's OWN text keeps its own count (bundles for a bundle).
 *
 * THE RESULT IS ALL THAT SHOWS ONCE THERE IS ONE (FR3, UF-UOC-2 + UF-UCR-6):
 * the rows, the refusals, the manual-leg line and the two confirm-time
 * sentences go, so nothing on screen speaks of an undo still to come, and no
 * sentence prints twice (a cancelled or session-ended result is said once,
 * whatever the re-read says). The read is still asked again after every
 * outcome (U-4: the caches and the title), and the footer's button reads
 * Close. Another undo is a new open. A 429 is NOT a result: it says so above
 * the rows, Confirm stays, and nothing is re-read.
 *
 * THE ROWS (FR3, UF-UCR-1): a row's edits (ticked, quantity) survive every
 * re-read that leaves its line unchanged, the same `itemId` with the same
 * `maxUnits` and `locationId`. A changed line starts again from its default
 * quantity, but a row the operator unticked stays unticked (FR4-2,
 * UF-FD3-2); a line the re-read no longer lists drops.
 *
 * ACCESSIBILITY (FR3, UF-UOC-3..UF-UOC-7): a polite status region is mounted
 * from the first render and the result is written into it; focus moves to
 * Close once there is a result; the host's `onCloseAutoFocus` returns focus to
 * its opener. Each row's checkbox is named "{line} — {location}" and its input
 * QTY_LABEL, neither with a live number in it; the input selects its text on
 * focus. Below `sm` a row's text stands on its own line above its controls,
 * and the footer stays pinned to the bottom of the scroll body.
 *
 * MOUNTED PER OPEN: closed, it renders nothing and runs no hook, so every open
 * reads afresh (the read keeps no cache, `gcTime: 0`) and starts from the
 * read's defaults: every line ticked at its full `maxUnits` (K-3).
 */

// ---------------------------------------------------------------------------
// The copy (plan "Copy", approved by Kris 2026-12-07). VERBATIM.
// ---------------------------------------------------------------------------

/** The host's button. */
export const UNDO_FULFILMENT_BUTTON = "Undo fulfilment…";

const TITLE = "Undo fulfilment";
const titleFor = (orderNumber: string) => `${TITLE} — #${orderNumber}`;
const NOTES: Readonly<Record<UndoFulfilmentHost, string>> = {
  orders: "Undone from the Orders page",
  workbench: "Undone from the workbench",
};

const READ_FAILED = "Couldn't load what was taken out. Try again.";
const TRY_AGAIN = "Try again";
const TOO_MANY_REQUESTS = "Too many requests. Wait a moment and try again.";
const CANCELLED = "This order is cancelled. Put its stock back with Adjust → Add.";
const NOTHING_TO_UNDO = "Nothing to undo on this order.";

const REFUSAL: Readonly<Record<UndoRefusalReason, string>> = {
  "split-location": "Taken out at more than one place — adjust by hand",
  unmapped: "Not linked to a product — adjust by hand",
  untraceable: "Can't trace where it was taken out — adjust by hand",
  "deleted-product": "The product was deleted",
  "bundle-snapshot": "The bundle's contents weren't recorded — adjust by hand",
  "too-large": "This order is too large to undo here. Adjust its stock by hand.",
};

const NOT_PACKED_AGAIN = "These lines will show as not packed again.";
const STORE_STATUS_UNCHANGED = "The store's order status isn't changed.";
/** The approved copy's "units", inflected for one (Kris approved the plural form). */
const unitWord = (units: number) => (units === 1 ? "unit" : "units");

const manualLegSentence = (units: number) =>
  `Also taken out for this order outside the fulfilment, not put back here: ${units} ${unitWord(units)}.`;
const MANUAL_LEG_UNKNOWN = "Other take-outs for this order couldn't be counted.";

const rowText = (lineName: string, units: number, locationName: string) =>
  `${lineName} — ${units} back to ${locationName}`;
const componentText = (productName: string, units: number) => `${productName} ×${units}`;

const confirmLabel = (units: number) => `Put back ${units} ${unitWord(units)}`;
const CANCEL = "Cancel";

const putBackSentence = (units: number) => `Put back ${units} ${unitWord(units)}.`;
const notPutBackSentence = (lineName: string, units: number) => `Not put back: ${lineName} (${units})`;
const NOTHING_PUT_BACK = "Nothing was put back. It may already have been undone.";
const NO_LEDGER_CHECK =
  "This server didn't check the undo against the stock record. Check the order's stock.";
const LEDGER_MISMATCH = "The order changed while this was open. Nothing was put back. Check it again.";
const TOO_LARGE = "This order is too large to undo here. Adjust its stock by hand.";
const ORDER_NOT_AVAILABLE = "That order isn't available.";
const UNKNOWN_OUTCOME = "Couldn't tell whether it went through. Check the order before trying again.";

/** A row checkbox's accessible name, from the row's approved parts: no live number in it (FR3, UF-UOC-5). */
const checkboxName = (lineName: string, locationName: string) => `${lineName} — ${locationName}`;

// ---------------------------------------------------------------------------
// FR3's NEW copy: NOT YET APPROVED by Kris. Each is one named constant, so it
// changes in one place at his check.
// ---------------------------------------------------------------------------

/** Confirm's label while the POST is in flight (FR3-2, UF-UOC-1). */
export const BUSY_LABEL = "Putting back…"; // PENDING KRIS (FR3)
/** The footer's button once there is a result, in place of Cancel (FR3-3, UF-UOC-2). */
export const CLOSE = "Close"; // PENDING KRIS (FR3)
/** The Orders deep link's read failed with no answer to stand behind (FR3-4, UF-UCR-2). */
export const DEEP_LINK_LOAD_FAILED = "Couldn't load that order. Try again."; // PENDING KRIS (FR3)
/** A row's quantity input's accessible name (FR3-11, UF-UOC-5). */
export const QTY_LABEL = (line: string) => `Units of ${line} to put back`; // PENDING KRIS (FR3)

// ---------------------------------------------------------------------------

export type UndoFulfilmentHost = "orders" | "workbench";

export type UndoFulfilmentDone = Extract<UndoSubmitOutcome, { kind: "done" }>;

/** Every outcome that settles the dialog: all but `rate-limited`, which is not a result (FR3-3). */
export type UndoFulfilmentSettled = Exclude<UndoSubmitOutcome, { kind: "rate-limited" }>;

export interface UndoFulfilmentDialogProps {
  orderId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Sets the request's `notes` (U-4). */
  host: UndoFulfilmentHost;
  /** Called after a `done` outcome (M3 rebuilds the cart from it). */
  onDone?: (outcome: UndoFulfilmentDone) => void;
  /**
   * Called after EVERY outcome but `rate-limited`, `done` included, after
   * `onDone` (FR3-8, UF-UCR-9): the workbench re-checks the order on an
   * `unknown` or a ledger-mismatch refusal.
   */
  onSettled?: (outcome: UndoFulfilmentSettled) => void;
  /**
   * The host's focus return when the dialog closes (FR3-10, UF-UOC-4): it
   * opens from a button, not a Radix trigger, so without this focus has
   * nowhere to go back to.
   */
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * A row's tick and its quantity AS TYPED, with the line they were made on
 * (FR3-1): they hold only while the read's line keeps that `maxUnits` and
 * `locationId`. Absent means the read's default.
 */
type RowState = { ticked: boolean; raw: string; maxUnits: number; locationId: number };

/** The read's default for a line: ticked, at its full `maxUnits` (K-3). */
const defaultRow = (line: UndoLine): RowState => ({
  ticked: true,
  raw: String(line.maxUnits),
  maxUnits: line.maxUnits,
  locationId: line.locationId,
});

/** A row's edits were made on this line as the read lists it now (FR3-1, UF-UCR-1). */
const sameLine = (row: RowState | undefined, line: UndoLine): row is RowState =>
  row !== undefined && row.maxUnits === line.maxUnits && row.locationId === line.locationId;

/**
 * The edits a re-read keeps (FR3-1, UF-UCR-1): all of them on a line it lists
 * unchanged. A CHANGED line (FR4-2, UF-FD3-2) starts again from its new
 * default quantity, keeping only the tick: a row the operator unticked is not
 * ticked back on for them.
 */
function keptRows(rows: Readonly<Record<string, RowState>>, reply: UndoFulfilmentReply): Record<string, RowState> {
  const kept: Record<string, RowState> = {};
  for (const line of reply.lines) {
    const row = rows[line.itemId];
    if (row === undefined) continue;
    // Read before `sameLine`, whose guard leaves nothing of `row` on its false side.
    const { ticked } = row;
    kept[line.itemId] = sameLine(row, line) ? row : { ...defaultRow(line), ticked };
  }
  return kept;
}

/** What one ticked row sent, kept for reading the result. */
type SentRow = {
  itemId: string;
  locationId: number;
  lineName: string;
  /** The row's own count: bundles for a bundle row. */
  quantity: number;
  /** Inventory units per one of `quantity`: 1, or a bundle's sum of `perBundle`. */
  factor: number;
};

/** Inventory units per one of the line's own units (UF-OCC-6a). */
function unitsPer(line: UndoLine): number {
  if (!line.isBundle || line.components === null) return 1;
  return line.components.reduce((sum, component) => sum + component.perBundle, 0);
}

/**
 * The body's `productId`. A bundle line (`productId: null` in the reply) sends
 * its FIRST COMPONENT's product: the route's bundle branch reads the item's
 * frozen snapshot and never this field, and the ledger check reads a bundle by
 * its location only (UF-OCR-5). A single line sends its own; the reply's guard
 * holds it non-null there.
 */
function bodyProductId(line: UndoLine): number {
  if (line.isBundle && line.components !== null) return line.components[0].productId;
  return line.productId as number;
}

/** An integer clamped to 1..max, or null for nothing usable (an empty box). */
function parseQuantity(raw: string, max: number): number | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(1, Math.trunc(n)));
}

/** The result's sentences, in order (the "Outcomes" table). A 429 is not a result (FR3-3). */
function resultSentences(outcome: UndoFulfilmentSettled, sent: readonly SentRow[]): string[] {
  switch (outcome.kind) {
    case "done": {
      const factorByKey = new Map(sent.map((row) => [restoredKey(row.itemId, row.locationId), row.factor]));
      let restoredTotal = 0;
      for (const [key, quantity] of Object.entries(outcome.restoredByKey)) {
        restoredTotal += quantity * (factorByKey.get(key) ?? 1);
      }
      if (restoredTotal === 0) return [NOTHING_PUT_BACK];
      const sentences = [putBackSentence(restoredTotal)];
      for (const row of sent) {
        const restored = outcome.restoredByKey[restoredKey(row.itemId, row.locationId)] ?? 0;
        if (restored < row.quantity) sentences.push(notPutBackSentence(row.lineName, row.quantity - restored));
      }
      if (!outcome.ledgerChecked) sentences.push(NO_LEDGER_CHECK);
      return sentences;
    }
    case "refused":
      // UF-OCC-6c: a 404 or a gone order wrote nothing, so it is never "Couldn't tell".
      if (outcome.status === 404 || outcome.code === "ORDER_GONE") return [ORDER_NOT_AVAILABLE];
      switch (outcome.code) {
        case "UNDO_LEDGER_MISMATCH":
          return [LEDGER_MISMATCH];
        case "ORDER_CANCELLED":
          return [CANCELLED];
        case "UNDO_TOO_LARGE":
        case "TOO_MANY_KEYS":
        // The 100-item cap: the dialog never sends more (the pre-check below).
        case "VALIDATION_ERROR":
          return [TOO_LARGE];
        default:
          // A refusal this client has no sentence for: it claims nothing.
          return [UNKNOWN_OUTCOME];
      }
    case "session-ended":
      return [SESSION_ENDED_SENTENCE];
    case "unknown":
      return [UNKNOWN_OUTCOME];
  }
}

export function UndoFulfilmentDialog(props: UndoFulfilmentDialogProps) {
  if (!props.open) return null;
  return <OpenUndoFulfilmentDialog {...props} />;
}

function OpenUndoFulfilmentDialog({
  orderId,
  open,
  onOpenChange,
  host,
  onDone,
  onSettled,
  onCloseAutoFocus,
}: UndoFulfilmentDialogProps) {
  const read = useUndoFulfilmentRead(orderId, open);
  const { submit, busy, guardOpenChange, ready } = useUndoFulfilmentSubmit(orderId);

  const reply = read.state === "ok" ? read.reply : null;

  // A new reply keeps the edits of every line it leaves unchanged and drops
  // the rest (FR3-1; the stored-previous-value pattern). `lastReply` also
  // keeps the title's order number while a later read is loading or failed.
  const [lastReply, setLastReply] = useState<UndoFulfilmentReply | null>(null);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  if (reply !== null && reply !== lastReply) {
    setLastReply(reply);
    setRows(keptRows(rows, reply));
  }

  const [result, setResult] = useState<{ outcome: UndoFulfilmentSettled; sent: SentRow[] } | null>(null);
  // FR3-3 (UF-UCR-6): a 429 is said above the rows and latches nothing.
  const [rateLimited, setRateLimited] = useState(false);

  // FR3-10 (UF-UOC-3): once there is a result, focus goes to Close.
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (result !== null) closeRef.current?.focus();
  }, [result]);
  // FR4-3 (UF-FD3-5): and Close is described by the result, so a screen reader
  // that drops the live region's update on that focus move still reads it.
  const resultId = useId();

  const lines = reply !== null && !reply.cancelled ? reply.lines : [];
  const rowOf = (line: UndoLine): RowState => {
    const row = rows[line.itemId];
    return sameLine(row, line) ? row : defaultRow(line);
  };
  const setRow = (line: UndoLine, next: Partial<Pick<RowState, "ticked" | "raw">>) =>
    setRows((current) => {
      const row = current[line.itemId];
      return { ...current, [line.itemId]: { ...(sameLine(row, line) ? row : defaultRow(line)), ...next } };
    });

  let units = 0;
  let tickedCount = 0;
  let emptyTicked = false;
  for (const line of lines) {
    const row = rowOf(line);
    if (!row.ticked) continue;
    tickedCount += 1;
    const quantity = parseQuantity(row.raw, line.maxUnits);
    if (quantity === null) emptyTicked = true;
    else units += quantity * unitsPer(line);
  }
  // UF-OCC-6b: more than the route's cap is refused here, before any POST.
  const overCap = tickedCount > MAX_UNFULFILL_ITEMS;
  const canConfirm = units > 0 && !emptyTicked && !overCap && !busy && ready && result === null;

  const confirm = async () => {
    if (!canConfirm) return;
    const sent: SentRow[] = [];
    const items: UndoSubmitItem[] = [];
    for (const line of lines) {
      const row = rowOf(line);
      const quantity = parseQuantity(row.raw, line.maxUnits);
      if (!row.ticked || quantity === null) continue;
      items.push({
        itemId: line.itemId,
        productId: bodyProductId(line),
        quantity,
        locationId: line.locationId,
        // FR1 (UF-CR-1): the maxUnits this row showed; the route refuses when it is no longer the line's.
        expectedUnits: line.maxUnits,
      });
      sent.push({
        itemId: line.itemId,
        locationId: line.locationId,
        lineName: line.lineName,
        quantity,
        factor: unitsPer(line),
      });
    }
    const outcome = await submit(items, NOTES[host]);
    if (outcome === undefined) return; // the latch held: this tap sent nothing
    if (outcome.kind === "rate-limited") {
      // FR3-3 (UF-UCR-6): not a result. The rows and Confirm stay; nothing is re-read.
      setRateLimited(true);
      return;
    }
    setRateLimited(false);
    setResult({ outcome, sent });
    read.refetch();
    if (outcome.kind === "done") onDone?.(outcome);
    onSettled?.(outcome);
  };

  const guardedOpenChange = guardOpenChange(onOpenChange);
  const header = reply ?? lastReply;
  const muted = "text-sm text-muted-foreground";

  let body: ReactNode;
  if (result !== null) {
    // FR3-3: the result alone (below). Nothing here speaks of an undo still to
    // come, and nothing the result says is said again.
    body = null;
  } else if (read.state === "loading") {
    body = (
      <div data-testid="undo-fulfilment-loading" className="space-y-1.5" aria-hidden="true">
        <Skeleton className="h-11 w-full rounded-lg" />
        <Skeleton className="h-11 w-full rounded-lg" />
      </div>
    );
  } else if (read.state === "error") {
    body =
      read.kind === "session-ended" ? (
        <p role="status" className="text-sm text-destructive">
          {SESSION_ENDED_SENTENCE}
        </p>
      ) : read.kind === "rate-limited" ? (
        <p className="text-sm text-destructive">{TOO_MANY_REQUESTS}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-sm text-destructive">{READ_FAILED}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-[44px]"
            disabled={read.fetching}
            onClick={read.refetch}
          >
            {TRY_AGAIN}
          </Button>
        </div>
      );
  } else if (read.reply.cancelled) {
    // K-5: ONLY this. No lines, no Confirm.
    body = <p className={muted}>{CANCELLED}</p>;
  } else {
    const { refused, manualLeg } = read.reply;
    body = (
      <div className="space-y-3">
        {lines.length === 0 && refused.length === 0 && <p className={muted}>{NOTHING_TO_UNDO}</p>}

        {lines.length > 0 && (
          <fieldset disabled={busy} className="min-w-0">
            {/* FR3-3 (UF-UCR-6): a 429 is said here, above the rows, and Confirm stays. */}
            <div aria-live="polite" data-testid="undo-fulfilment-rate-limited">
              {rateLimited && <p className="mb-2 text-sm text-destructive">{TOO_MANY_REQUESTS}</p>}
            </div>
            <ul data-testid="undo-fulfilment-lines" className="space-y-2">
              {lines.map((line) => {
                const row = rowOf(line);
                const quantity = parseQuantity(row.raw, line.maxUnits) ?? 0;
                return (
                  <li key={line.itemId} className="rounded-lg border border-border/60 px-3 py-2">
                    {/* FR3-11 (UF-UOC-7): below `sm` the text stands on its own line above its controls. */}
                    <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                      <div className="flex items-center gap-3">
                        <label className="flex min-h-[44px] min-w-[44px] items-center justify-center">
                          <Checkbox
                            checked={row.ticked}
                            onCheckedChange={(checked) => setRow(line, { ticked: checked === true })}
                            aria-label={checkboxName(line.lineName, line.locationName)}
                            className="h-5 w-5"
                          />
                        </label>
                        <Input
                          type="number"
                          inputMode="numeric"
                          min={1}
                          max={line.maxUnits}
                          step={1}
                          value={row.raw}
                          disabled={!row.ticked}
                          onChange={(event) => {
                            const typed = parseQuantity(event.target.value, line.maxUnits);
                            setRow(line, { raw: typed === null ? "" : String(typed) });
                          }}
                          // FR3-11 (UF-UOC-6): a tap selects the number, so typing replaces it.
                          onFocus={(event) => event.currentTarget.select()}
                          aria-label={QTY_LABEL(line.lineName)}
                          className="w-20 shrink-0 min-h-[44px]"
                        />
                      </div>
                      <span className="order-first min-w-0 break-words text-sm sm:order-none">
                        {rowText(line.lineName, quantity, line.locationName)}
                      </span>
                    </div>
                    {line.isBundle && line.components !== null && (
                      <ul className="mt-1 pl-[3.25rem] text-xs text-muted-foreground">
                        {line.components.map((component) => (
                          <li key={component.productId}>
                            {componentText(component.productName, component.perBundle * quantity)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </fieldset>
        )}

        {refused.length > 0 && (
          <ul data-testid="undo-fulfilment-refused" className="space-y-2">
            {refused.map((line) => (
              <li key={line.itemId} className="rounded-lg border border-border/60 px-3 py-2">
                <p className="text-sm">{line.lineName}</p>
                <p className="text-xs text-muted-foreground">{REFUSAL[line.reason]}</p>
              </li>
            ))}
          </ul>
        )}

        {manualLeg !== null && manualLeg.units > 0 && <p className={muted}>{manualLegSentence(manualLeg.units)}</p>}
        {/* FR4-4 (UF-QA-2): an unknown count is said with or without rows, so
            "Nothing to undo" never hides units still out. */}
        {manualLeg === null && <p className={muted}>{MANUAL_LEG_UNKNOWN}</p>}

        {lines.length > 0 && (
          <div className="space-y-1">
            <p className={muted}>{NOT_PACKED_AGAIN}</p>
            <p className={muted}>{STORE_STATUS_UNCHANGED}</p>
          </div>
        )}
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={guardedOpenChange}>
      <DialogContent aria-describedby={undefined} className="sm:max-w-xl" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-6">
            {header !== null ? titleFor(header.orderNumber) : TITLE}
            {header !== null && <StoreBadge name={header.storeName} />}
          </DialogTitle>
        </DialogHeader>

        {body}

        {/* FR3-10 (UF-UOC-3): the live region, mounted from the first render
            and empty until there is a result, which is written into it. While
            empty it is taken out of the grid's flow (never display: none, so
            it stays a live region), so it adds no gap and the layout is as
            before. */}
        <div role="status" aria-live="polite" data-testid="undo-fulfilment-live" className="text-sm empty:absolute">
          {result !== null && (
            <div id={resultId} data-testid="undo-fulfilment-result" className="space-y-1">
              {resultSentences(result.outcome, result.sent).map((sentence, index) => (
                <p key={index}>{sentence}</p>
              ))}
            </div>
          )}
        </div>
        {result === null && overCap && <p className="text-sm text-destructive">{TOO_LARGE}</p>}

        {/* FR3-11 (UF-UOC-7): pinned to the bottom of the scroll body (the content), on its background. */}
        <DialogFooter data-testid="undo-fulfilment-footer" className="sticky bottom-0 gap-2 bg-background sm:gap-2">
          <Button
            ref={closeRef}
            type="button"
            variant="outline"
            aria-describedby={result !== null ? resultId : undefined}
            onClick={() => guardedOpenChange(false)}
            className="min-h-[44px]"
          >
            {result !== null ? CLOSE : CANCEL}
          </Button>
          {result === null && lines.length > 0 && (
            <Button type="button" onClick={() => void confirm()} disabled={!canConfirm} className="min-h-[44px]">
              {busy ? BUSY_LABEL : confirmLabel(units)}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
