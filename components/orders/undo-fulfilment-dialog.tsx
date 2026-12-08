"use client";

import { useId, useState, type ReactNode } from "react";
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
 * THE RESULT REPLACES THE CONFIRM AREA, and the read is asked again after
 * every outcome, so the rows above it are the order as it now stands. Another
 * undo is a new open.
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

// ---------------------------------------------------------------------------

export type UndoFulfilmentHost = "orders" | "workbench";

export type UndoFulfilmentDone = Extract<UndoSubmitOutcome, { kind: "done" }>;

export interface UndoFulfilmentDialogProps {
  orderId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Sets the request's `notes` (U-4). */
  host: UndoFulfilmentHost;
  /** Called after a `done` outcome (M3 rebuilds the cart from it). */
  onDone?: (outcome: UndoFulfilmentDone) => void;
}

/** A row's tick and its quantity AS TYPED; absent means the read's default. */
type RowState = { ticked: boolean; raw: string };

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

/** The result's sentences, in order (the "Outcomes" table). */
function resultSentences(outcome: UndoSubmitOutcome, sent: readonly SentRow[]): string[] {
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
    case "rate-limited":
      return [TOO_MANY_REQUESTS];
    case "session-ended":
      return [SESSION_ENDED_SENTENCE];
    case "unknown":
      return [UNKNOWN_OUTCOME];
  }
}

/** True when the result is a restoring 200 from a server that did not check the ledger (UF-OCR-8). */
function storeSentenceReplaced(result: { outcome: UndoSubmitOutcome } | null): boolean {
  if (result === null || result.outcome.kind !== "done" || result.outcome.ledgerChecked) return false;
  return Object.values(result.outcome.restoredByKey).some((quantity) => quantity > 0);
}

export function UndoFulfilmentDialog(props: UndoFulfilmentDialogProps) {
  if (!props.open) return null;
  return <OpenUndoFulfilmentDialog {...props} />;
}

function OpenUndoFulfilmentDialog({ orderId, open, onOpenChange, host, onDone }: UndoFulfilmentDialogProps) {
  const read = useUndoFulfilmentRead(orderId, open);
  const { submit, busy, guardOpenChange, ready } = useUndoFulfilmentSubmit(orderId);
  const idPrefix = useId();

  const reply = read.state === "ok" ? read.reply : null;

  // The rows start again from the read's defaults whenever a new reply lands
  // (the stored-previous-value pattern). `lastReply` also keeps the title's
  // order number while a later read is loading or failed.
  const [lastReply, setLastReply] = useState<UndoFulfilmentReply | null>(null);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  if (reply !== null && reply !== lastReply) {
    setLastReply(reply);
    setRows({});
  }

  const [result, setResult] = useState<{ outcome: UndoSubmitOutcome; sent: SentRow[] } | null>(null);

  const lines = reply !== null && !reply.cancelled ? reply.lines : [];
  const rowOf = (line: UndoLine): RowState => rows[line.itemId] ?? { ticked: true, raw: String(line.maxUnits) };
  const setRow = (line: UndoLine, next: Partial<RowState>) =>
    setRows((current) => ({
      ...current,
      [line.itemId]: { ...(current[line.itemId] ?? { ticked: true, raw: String(line.maxUnits) }), ...next },
    }));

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
    setResult({ outcome, sent });
    read.refetch();
    if (outcome.kind === "done") onDone?.(outcome);
  };

  const guardedOpenChange = guardOpenChange(onOpenChange);
  const header = reply ?? lastReply;
  const muted = "text-sm text-muted-foreground";

  let body: ReactNode;
  if (read.state === "loading") {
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
          <fieldset disabled={busy || result !== null} className="min-w-0">
            <ul data-testid="undo-fulfilment-lines" className="space-y-2">
              {lines.map((line) => {
                const row = rowOf(line);
                const quantity = parseQuantity(row.raw, line.maxUnits) ?? 0;
                const textId = `${idPrefix}-line-${line.itemId}`;
                return (
                  <li key={line.itemId} className="rounded-lg border border-border/60 px-3 py-2">
                    <div className="flex items-center gap-3">
                      <label className="flex min-h-[44px] min-w-[44px] items-center justify-center">
                        <Checkbox
                          checked={row.ticked}
                          onCheckedChange={(checked) => setRow(line, { ticked: checked === true })}
                          aria-labelledby={textId}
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
                        aria-labelledby={textId}
                        className="w-20 shrink-0 min-h-[44px]"
                      />
                      <span id={textId} className="min-w-0 text-sm">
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
        {manualLeg === null && (lines.length > 0 || refused.length > 0) && <p className={muted}>{MANUAL_LEG_UNKNOWN}</p>}

        {lines.length > 0 && (
          <div className="space-y-1">
            <p className={muted}>{NOT_PACKED_AGAIN}</p>
            {!storeSentenceReplaced(result) && <p className={muted}>{STORE_STATUS_UNCHANGED}</p>}
          </div>
        )}
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={guardedOpenChange}>
      <DialogContent aria-describedby={undefined} className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-6">
            {header !== null ? titleFor(header.orderNumber) : TITLE}
            {header !== null && <StoreBadge name={header.storeName} />}
          </DialogTitle>
        </DialogHeader>

        {body}

        {/* THE CONFIRM AREA: the result replaces it once there is one. */}
        {result !== null ? (
          <div role="status" data-testid="undo-fulfilment-result" className="space-y-1 text-sm">
            {resultSentences(result.outcome, result.sent).map((sentence, index) => (
              <p key={index}>{sentence}</p>
            ))}
          </div>
        ) : (
          overCap && <p className="text-sm text-destructive">{TOO_LARGE}</p>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => guardedOpenChange(false)}
            className="min-h-[44px]"
          >
            {CANCEL}
          </Button>
          {result === null && lines.length > 0 && (
            <Button type="button" onClick={() => void confirm()} disabled={!canConfirm} className="min-h-[44px]">
              {confirmLabel(units)}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
