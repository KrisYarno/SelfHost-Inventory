"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronDown, Loader2, Search, ShoppingCart, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toneClasses } from "@/components/ui/tone-classes";
import { StoreBadge } from "@/components/orders/store-badge";
import { useDebounce } from "@/hooks/use-debounce";
import { useToPackCompanies } from "@/hooks/use-to-pack-companies";
import { useWorkbench } from "@/hooks/use-workbench";
import { SESSION_ENDED_SENTENCE, useWorkbenchQueue, useWorkbenchQueueAll } from "@/hooks/use-workbench-queue";
import { noLocationSentence, type LocationListState } from "@/lib/locations/no-location-sentence";
import { orderGate, statusWord } from "@/lib/workbench/order-status";
import { classifySkippedLine } from "@/lib/workbench/skipped-lines";
import {
  ANSWER_WORDS,
  ANSWER_WORD_FOR_GATE,
  BACK_TO_TO_PACK,
  BEFORE_LINKING,
  COMPANIES_NOT_LOADED,
  COULDNT_CHECK,
  EMPTY_TO_PACK,
  FIND_ANY_ORDER,
  FOLD_LABELS,
  OPEN_WORD,
  QUEUE_DEFINITIONS,
  SOME_ALREADY_TAKEN_OUT,
  STRIP_LABEL,
  WAITING_SENTENCE,
  describePartly,
  itemsNotSetUp,
  showingLine,
  stripAriaLabel,
  stripText,
  unitsText,
} from "@/lib/workbench/to-pack-copy";
import { CompanyChooser } from "@/components/workbench/company-chooser";
import { OrderDetails } from "@/components/workbench/order-details";
import { orderGates } from "@/components/workbench/order-list";
import { cn } from "@/lib/utils";
import type { SelectedExternalOrder, UnmappedExternalItem } from "@/types/workbench";
import type { DeductionWord, QueueListReply, QueueRow } from "@/types/workbench-queue";

/**
 * TO PACK (facelift F3 S1, plan M3-3; spec REV 2.2 §4.2; G1-9, G1-10, G1-19,
 * OC-3). The store-order list the workbench lands on, replacing the old
 * search-first selector: paid orders from the last 7 days with nothing
 * deducted for them here, oldest first, then the partly deducted ones and
 * the older ones in their own folds. The buckets are the server's
 * (`GET /api/workbench/queue`, one owner of "deducted here", I9); this list
 * only shows them.
 *
 * A tap names the order (`onOrderSelected(id, number)`); the page opens it.
 * While an order is selected, its banner REPLACES the list, as before: there
 * is no tap on a selected order and no new way to drop a cart (G1-10).
 *
 * F3 S1R-a (spec §15.1 to §15.5; plan A3, A4, F6, F8, REV 2.1 FV-2): plain
 * words (`lib/workbench/to-pack-copy.ts`), and the structure Kris approved:
 *   - three folds below the main list, each with its definition visible
 *     without expanding: Couldn't check (only when it has rows; never in
 *     Partly done), Partly done, Older than a week;
 *   - a row is "#N · customer · Open", then the store · "N units" · the age,
 *     a Partly done row's line, and at most ONE pill ("Couldn't check" >
 *     "N items not set up"; never "Already taken out" on a list row);
 *   - Partly done and Couldn't check rows carry a sibling "Why is this here?"
 *     strip, never nested in the row's button, so one tap still opens any row;
 *   - "Show all orders" is "Find any order", one answer word per row;
 *   - the open-order banner carries one pill, from the stamped deduction and
 *     (its "N items not set up", FR1 CR-6) the build's open skipped lines.
 * Every figure has one field that shows it, and a null or absent field never
 * shows its string (the gating table pins it). An S1 server's reply (rollback
 * skew: no `counts.unknown`, no `definitions.unknown`, no `owedUnits`) renders
 * with the client's own definition, counts from the rows and "Some taken out".
 *
 * F3 S1R-a2 (spec §15.10; plan A2-5 to A2-7, REV 2.1 FV-1, FV-7, FV-9, FV-12):
 * each user chooses which of their companies the To pack lists show.
 * `useToPackCompanies` (called once, here) owns the choice; both list reads
 * get the same `companies` and wait for it (`ready`), so no read goes out
 * without it, and the skeleton shows until then. The Companies button sits in
 * the header row after Find any order, outside the header text, and is hidden
 * while Find any order is on. The scope line ("Showing ...", or "Couldn't
 * apply your company choice. ...") is the To pack read's echo, between the
 * stale line and the region, only over the To pack lists. Find any order and
 * the search fall-through stay across every company (A2-8).
 *
 * F3 S1R-a2 FR1: the button and "Couldn't load your companies." hide over the
 * search fall-through too (CR-4), and the button needs a signed-in user's key
 * (OC-5); a saved choice that lost every company says "Couldn't apply ..."
 * with 2 or more memberships, until the user chooses again (CR-1).
 *
 * F3 S1R-a2 FR2: a line drawn from a filtered read's echo waits until the
 * company list has loaded or failed (QA-2, FD1-2, FD1-3), so a lost choice
 * never flashes "Couldn't apply ..." before the list decides it; and when no
 * user was ever known in this mount (the session failed or stalled first),
 * the unfiltered reads say "Couldn't apply ..." if this browser holds a saved
 * choice (QA-1), with no wait: no list is read without a user.
 *
 * F3 S1R-b (spec §15.6, §15.6.1; plan B-13, R2-12): the open-order banner has
 * a "Details" row under its number and pill, which opens the Order details
 * panel (`order-details.tsx`). The panel re-checks the order through the
 * optional `onRecheckOrderFacts` (the page's `recheckOrderFacts`); it mounts
 * its reads only while open, so this list's suites need no query client.
 */

interface ToPackListProps {
  selectedOrder: SelectedExternalOrder | null;
  onClear: () => void;
  onOrderSelected: (orderId: string, orderNumber: string) => void;
  /** The open in flight, only while it is live (the page passes null otherwise; R2-5). */
  opening: { orderId: string; orderNumber: string } | null;
  /**
   * Why the last open failed; shown under that order's row with its Retry
   * (R2-8). `canRetry: false` shows no Retry where a retry cannot succeed: an
   * ended session (FR1 OC-5) until the operator signs in again, and the cart
   * refusal (FR2 FD1-5) until the cart is empty.
   */
  openError: { orderId: string; orderNumber: string; message: string; canRetry?: boolean } | null;
  onRetryOpen: () => void;
  /** F0 FR2-6: no location is selected, so there is no "here" (F1-9: the ladder says why). */
  noLocation: boolean;
  locationList: LocationListState;
  /** F0-1 (OC1-1): this location's stock has not arrived yet. */
  stockLoading: boolean;
  /** F0 FR1-1 (e): this location's stock read failed. */
  stockFailed: boolean;
  /** F0 FR2-5: reads this location's stock again. */
  onRetryStock: () => void;
  /**
   * F3 S1R-b (plan R2-2, R2-12, FV-2): the page's `recheckOrderFacts`, for
   * the open-order banner's Order details panel, which re-checks the order
   * when it opens and on its Check again. Resolves when the read settles and
   * never rejects; FR3 (FD2-2): `true` only when the answer was a known
   * deduction for this order and was stamped. Optional: without it, the panel
   * re-reads only what was taken out.
   */
  onRecheckOrderFacts?: (orderId: string) => Promise<boolean>;
  /**
   * Undo fulfilment M3 (plan 2026-12-07-undo-fulfilment U-7, UF-G1R-3): the
   * page's rebuild after a done undo from the Order details panel, handed
   * through as `onRecheckOrderFacts` is. Optional: without it the panel
   * offers no "Undo fulfilment…".
   */
  onUndoFulfilmentDone?: (orderId: string) => Promise<void>;
}

// ---------------------------------------------------------------------------
// Copy (plan M3-3, verbatim)
// ---------------------------------------------------------------------------

/** F1-9: the rows' sentence for a loaded location list with nothing chosen. */
const NO_LOCATION_CHOSEN = "Choose a location first.";
const STOCK_FAILED_SENTENCE = "Stock couldn't be loaded — try again shortly.";
const QUEUE_FAILED_SENTENCE = "Couldn't load the queue";
const NO_MEMBERSHIPS_SENTENCE = "You aren't a member of any store yet. Ask an admin to add you.";
const TRUNCATED_SENTENCE = "Showing the newest 1,000 orders; counts are at least these numbers";

/** Find any order's answer words, toned (F3 S1R-a; the words are `to-pack-copy.ts`'s). */
const ANSWER_WORD_TONE: Readonly<Record<Exclude<DeductionWord, "not-eligible">, string>> = {
  deducted: toneClasses.positive,
  partly: toneClasses.warning,
  "not-deducted": toneClasses.neutral,
  unknown: toneClasses.warning,
};
const GATE_WORD_TONE: Readonly<Record<keyof typeof ANSWER_WORD_FOR_GATE, string>> = {
  cancelled: toneClasses.neutral,
  unpaid: toneClasses.warning,
  "unknown-status": toneClasses.warning,
};

/** The route's own bound on `search` (`QUEUE_SEARCH_MAX`, server-side; a longer one is a 400). */
const SEARCH_MAX = 100;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * How long ago an order was placed (F3 S1R-a, plan F8): under a minute (or in
 * the future, a clock skew) "just now", then "N min ago", "N h ago", "1 day
 * ago", "N days ago". A date that does not parse says nothing rather than a
 * guess.
 */
export function formatAge(createdAt: string, now: Date): string {
  const placed = Date.parse(createdAt);
  if (Number.isNaN(placed)) return "";
  const ms = now.getTime() - placed;
  if (ms < 60_000) return "just now";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/** "Queue as of HH:MM · couldn't refresh": a refresh failed over rows already on screen. */
function staleSentence(generatedAt: string): string {
  const time = new Date(generatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return `Queue as of ${time} · couldn't refresh`;
}

const matchesSearch = (row: QueueRow, q: string) => row.orderNumber.toLowerCase().includes(q.toLowerCase());

/** A non-negative safe integer: the only figure a row prints. */
const isCount = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;

/**
 * Which list a row is in (plan A4): the main To pack list, the Older fold,
 * the Partly done fold, the Couldn't check fold, or Find any order.
 */
type RowVariant = "to-pack" | "older" | "partly" | "unknown" | "all";

/**
 * Whether a row prints its status word (plan F8, REV 2.1 Leftovers). The word
 * is news only where it is not the ordinary one: To pack, Partly done and
 * Couldn't check hide "Processing" and "Completed in Woo"; Older hides only
 * "Processing" (there "Completed in Woo" is evidence); Find any order prints
 * it unless it would REPEAT the row's answer word (F3 S1R-a FR1, OC-4: no
 * "Cancelled · Cancelled", but "Check in Woo · Shipped" and "Cancelled ·
 * Refunded" keep the word Woo shows). "Ready for pickup" and "Out for
 * delivery" always show.
 */
function showsStatusWord(variant: RowVariant, word: string, answerText: string | null): boolean {
  if (word === "") return false;
  if (variant === "all") return word !== answerText;
  if (word === "Processing") return false;
  return variant === "older" || word !== "Completed in Woo";
}

/** The fold definitions a reply carries; an S1 server sends no `unknown` (rollback skew). */
type DefinitionKey = keyof typeof QUEUE_DEFINITIONS;

/** The server's definition, or the client's own copy when the reply has none (plan A2, FV-1). */
function definitionOf(reply: QueueListReply, key: DefinitionKey): string {
  const sent: unknown = (reply.definitions as Partial<Record<DefinitionKey, unknown>>)[key];
  return typeof sent === "string" ? sent : QUEUE_DEFINITIONS[key];
}

/**
 * The fold counts (plan F6 rollback counts). With `counts.unknown` on the
 * reply, the server's counts; without it (an S1 server, whose `partly` also
 * counted the unknown rows), Partly done and Couldn't check count the rows
 * the reply holds.
 */
function foldCounts(
  counts: QueueListReply["counts"],
  partlyRows: number,
  unknownRows: number
): { partly: number; unknown: number; older: number } {
  const unknown: unknown = counts === null ? undefined : (counts as Partial<Record<"unknown", unknown>>).unknown;
  if (counts !== null && isCount(unknown)) {
    return { partly: counts.partly, unknown, older: counts.older };
  }
  return { partly: partlyRows, unknown: unknownRows, older: counts?.older ?? 0 };
}

/**
 * How many of the opened order's skipped lines are not set up (F3 S1R-a FR1,
 * CR-6 = OC-3): the `unmapped` and `link-without-product` lines of the cart
 * build, the same list the page alert renders. The build skips a line with
 * nothing left to pack, so every line here is open; `deduction.untrackedLines`
 * also counts lines already fulfilled, which the alert never lists.
 */
function notSetUpCount(skippedLines: readonly UnmappedExternalItem[]): number {
  return skippedLines.filter((line) => {
    const lineClass = classifySkippedLine(line);
    return lineClass === "unmapped" || lineClass === "link-without-product";
  }).length;
}

/**
 * The open-order banner's one pill (plan A4, F8): "Couldn't check" > "Some
 * already taken out" (both from the deduction the open stamped) > "N items not
 * set up" (the build's open skipped lines, `notSetUpCount`; FR1 CR-6). None on
 * a refused order (fully taken out, cancelled, or its stock changed since it was
 * opened: its notice says why), and
 * none without a deduction (an older selection shape).
 */
function bannerPill(order: SelectedExternalOrder, notSetUp: number): string | null {
  const deduction = order.deduction;
  if (!deduction) return null;
  if (orderGates(order).refusal !== null) return null;
  if (deduction.state === "unknown") return COULDNT_CHECK;
  if ((deduction.elsewhereUnits ?? 0) > 0) return SOME_ALREADY_TAKEN_OUT;
  if (notSetUp > 0) return itemsNotSetUp(notSetUp);
  return null;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ToPackList({
  selectedOrder,
  onClear,
  onOrderSelected,
  opening,
  openError,
  onRetryOpen,
  noLocation,
  locationList,
  stockLoading,
  stockFailed,
  onRetryStock,
  onRecheckOrderFacts,
  onUndoFulfilmentDone,
}: ToPackListProps) {
  const [search, setSearch] = useState("");
  // Today's selector timing (R2-15): the list waits 300 ms after the last key.
  const q = useDebounce(search, 300).trim();
  const [showAll, setShowAll] = useState(false);
  const [unknownOpen, setUnknownOpen] = useState(false);
  const [partlyOpen, setPartlyOpen] = useState(false);
  const [olderOpen, setOlderOpen] = useState(false);
  // The Older fold is read once it has been opened at least once (plan M3-2).
  const [olderRead, setOlderRead] = useState(false);
  // F3 S1R-a (plan A4, F8): the "Why is this here?" strips open now, by order
  // id, so an open strip survives the 30 s polls; pruned below to the ids the
  // reply still carries, so a row that leaves takes its strip with it.
  const [openStrips, setOpenStrips] = useState<ReadonlySet<string>>(() => new Set());
  const unknownId = useId();
  const partlyId = useId();
  const olderId = useId();
  const stripBaseId = useId();
  // FR1 CR-6: the opened order's skipped lines, for the banner's "not set up" count.
  const skippedLines = useWorkbench((s) => s.unmappedExternalItems);

  // F3 S1R-a2 (A2-5): the company choice's one owner. Neither list read goes
  // out before it is `ready` (the session has loaded, or FR2: 15 s passed), so
  // while a user is known the first one already carries the saved choice
  // (FV-1, as FR2 amends it).
  const companyChoice = useToPackCompanies();
  const { companies } = companyChoice;

  // No reads behind the banner: the list is not on screen while an order is.
  const listing = selectedOrder === null;
  const toPack = useWorkbenchQueue({ view: "to-pack", enabled: listing && companyChoice.ready, companies });
  const older = useWorkbenchQueue({
    view: "older",
    enabled: listing && companyChoice.ready && olderRead,
    companies,
  });

  const reply = toPack.data?.scope === "ok" ? toPack.data : undefined;
  const mainRows = reply ? reply.orders.filter((row) => row.bucket === "to-pack") : [];
  // F3 S1R-a (spec §15.1): an unknown row is Couldn't check, never Partly done.
  const partlyRows = reply ? reply.orders.filter((row) => row.bucket === "partly") : [];
  const unknownRows = reply ? reply.orders.filter((row) => row.bucket === "unknown") : [];
  const olderRows = older.data?.scope === "ok" ? older.data.orders : [];

  const searching = q.length > 0;
  const mainHits = searching ? mainRows.filter((row) => matchesSearch(row, q)) : mainRows;
  const partlyHits = searching ? partlyRows.filter((row) => matchesSearch(row, q)) : partlyRows;
  const unknownHits = searching ? unknownRows.filter((row) => matchesSearch(row, q)) : unknownRows;
  const olderHits = searching ? olderRows.filter((row) => matchesSearch(row, q)) : olderRows;
  // G2s-9: a search with no hit in the To pack view falls through to every order.
  const fallThrough =
    !showAll &&
    searching &&
    reply !== undefined &&
    mainHits.length + partlyHits.length + unknownHits.length + olderHits.length === 0;
  const all = useWorkbenchQueueAll({ search: q, enabled: listing && (showAll || fallThrough) });

  // A hit inside a fold opens it, so a search never hides its own answer.
  const unknownHit = searching && unknownHits.length > 0;
  const partlyHit = searching && partlyHits.length > 0;
  const olderHit = searching && olderHits.length > 0;
  useEffect(() => {
    if (unknownHit) setUnknownOpen(true);
  }, [unknownHit, q]);
  useEffect(() => {
    if (partlyHit) setPartlyOpen(true);
  }, [partlyHit, q]);
  useEffect(() => {
    if (olderHit) setOlderOpen(true);
  }, [olderHit, q]);

  // Plan F8: the strips are pruned against the ids in the reply (not those on
  // screen: a closed fold or a search keeps a strip's state). No reply, no
  // pruning: there is nothing to prune against.
  const listData = toPack.data;
  useEffect(() => {
    if (listData?.scope !== "ok") return;
    const ids = new Set(listData.orders.map((row) => row.id));
    setOpenStrips((open) => {
      const kept = Array.from(open).filter((id) => ids.has(id));
      return kept.length === open.size ? open : new Set(kept);
    });
  }, [listData]);
  const toggleStrip = (orderId: string) =>
    setOpenStrips((open) => {
      const next = new Set(open);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });

  // -- The selected order's banner replaces the list --
  if (selectedOrder) {
    const pill = bannerPill(selectedOrder, notSetUpCount(skippedLines));
    return (
      <div className="rounded-xl border border-primary/30 bg-primary/5 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <ShoppingCart className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-semibold">#{selectedOrder.orderNumber}</span>
                <StoreBadge name={selectedOrder.storeName} />
                {pill && (
                  <span data-testid="order-banner-pill" className={cn("rounded px-1.5 text-xs", toneClasses.warning)}>
                    {pill}
                  </span>
                )}
              </div>
              {selectedOrder.customerName && (
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{selectedOrder.customerName}</p>
              )}
              {/* F3 S1R-b (plan B-13, R2-12): the Details row and its panel. Keyed
                  by the order, so another order never inherits an open panel. */}
              <OrderDetails
                key={selectedOrder.id}
                order={selectedOrder}
                onRecheckOrderFacts={onRecheckOrderFacts}
                onUndoFulfilmentDone={onUndoFulfilmentDone}
              />
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
            onClick={onClear}
            aria-label="Clear selected order"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>
    );
  }

  // -- The rows' gate: today's three, and today's label ladder, verbatim --
  const gated = noLocation || stockLoading || stockFailed;
  const gateLabel = noLocation
    ? noLocationSentence(locationList, NO_LOCATION_CHOSEN)
    : stockFailed
      ? STOCK_FAILED_SENTENCE
      : stockLoading
        ? "Loading stock…"
        : null;
  const now = new Date();

  /** The ids whose rows are on screen now, so an open error never lands under a hidden one. */
  const shown = new Set<string>();

  const renderRow = (row: QueueRow & { deductionWord?: DeductionWord }, variant: RowVariant, visible = true) => {
    if (visible) shown.add(row.id);
    const isOpening = opening?.orderId === row.id;
    const statuses = { internalStatus: row.internalStatus, nativeStatus: row.nativeStatus ?? "" };
    const { deduction } = row;
    const error = openError?.orderId === row.id ? openError : null;
    const age = formatAge(row.createdAt, now);

    // Find any order: ONE answer word, from the deduction word, or for a row
    // that is not eligible from the status gate (plan A4). F3 S1R-a FR2
    // (QA-5): a word this client does not know (a newer server, forward skew)
    // shows no answer word, never "undefined" or an inherited member's text.
    const deductionWord = variant === "all" ? row.deductionWord : undefined;
    const gate = deductionWord === "not-eligible" ? orderGate(statuses) : null;
    const answer =
      deductionWord === undefined
        ? null
        : deductionWord === "not-eligible"
          ? gate !== null && gate !== "ok"
            ? { text: ANSWER_WORD_FOR_GATE[gate], tone: GATE_WORD_TONE[gate] }
            : null
          : Object.prototype.hasOwnProperty.call(ANSWER_WORDS, deductionWord)
            ? {
                text:
                  ANSWER_WORDS[deductionWord] +
                  (deductionWord === "not-deducted" && row.beforeLinking ? BEFORE_LINKING : ""),
                tone: ANSWER_WORD_TONE[deductionWord],
              }
            : null;
    const word = statusWord(statuses);
    const showStatus = showsStatusWord(variant, word, answer?.text ?? null);

    // Line 2's "N units" is the owner's `orderedUnits` (plan F8 amendment 2),
    // and only while every item is set up (FV-2): with one that isn't, the
    // figure would undercount, and the pill speaks instead. A figure that is
    // not a count says nothing (never "undefined units"), and neither does a
    // zero (F3 S1R-a FR1, CR-5: never "0 units").
    const showUnits =
      deduction.untrackedLines === 0 &&
      isCount(deduction.orderedUnits) &&
      deduction.orderedUnits > 0 &&
      (variant === "to-pack" || variant === "older" || (variant === "all" && deduction.state === "none"));
    // A Partly done row's line (plan A3); it may already name the items not set up.
    const partly = variant === "partly" ? describePartly(deduction) : null;
    // At most ONE pill (plan A4, F8): "Couldn't check" (an unknown row, never
    // on Find any order, whose answer word says it) > "N items not set up"
    // (unless the partly line already says it). Never "Already taken out".
    const pill =
      variant !== "all" && row.bucket === "unknown"
        ? COULDNT_CHECK
        : isCount(deduction.untrackedLines) && deduction.untrackedLines > 0 && !partly?.namesUntracked
          ? itemsNotSetUp(deduction.untrackedLines)
          : null;

    // The strip (plan A4, F8): Partly done and Couldn't check rows only. A
    // sibling of the row's button, never inside it, so one tap still opens
    // the row. F3 S1R-a FR1 (OC-2): it expands to what happened and what to
    // do, per reason (`stripText`), never the fold's definition or the row's
    // line again; read from the row, with no new read. Its accessible name
    // carries the order number, so N strips are not N identical buttons.
    const stripWords = variant === "partly" || variant === "unknown" ? stripText(row) : null;
    const strip =
      stripWords !== null
        ? { open: openStrips.has(row.id), id: `${stripBaseId}-why-${row.id}`, text: stripWords }
        : null;

    return (
      <div key={row.id} className="space-y-1">
        <button
          type="button"
          onClick={() => onOrderSelected(row.id, row.orderNumber)}
          disabled={gated}
          aria-busy={isOpening || undefined}
          className={cn(
            "flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg",
            "border border-border/60 bg-background px-3 py-2.5",
            "text-left text-sm transition-colors",
            "hover:border-primary/30 hover:bg-muted/50 disabled:cursor-not-allowed"
          )}
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            {/* Line 1: the number, the customer (cut to fit), and the words.
                F3 S1R-a FR1 (OC-5): it wraps, so a long answer word ("Nothing
                taken out (before order linking)") goes to the next line at
                390 px instead of running under "Open"; the answer word may
                wrap inside itself too (no nowrap, no shrink-0). */}
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="shrink-0 font-mono text-sm font-medium">#{row.orderNumber}</span>
              {row.customerName && (
                <span className="min-w-0 truncate text-xs text-muted-foreground">{row.customerName}</span>
              )}
              {showStatus && <span className="shrink-0 text-xs text-muted-foreground">{word}</span>}
              {answer && (
                <span data-testid="to-pack-answer-word" className={cn("rounded px-1.5 text-xs", answer.tone)}>
                  {answer.text}
                </span>
              )}
            </div>
            {/* Line 2: the store, "N units", the age. */}
            <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              <StoreBadge name={row.store.name} />
              {showUnits && (
                <>
                  <span aria-hidden="true">&middot;</span>
                  <span>{unitsText(deduction.orderedUnits)}</span>
                </>
              )}
              {age && (
                <>
                  <span aria-hidden="true">&middot;</span>
                  <span>{age}</span>
                </>
              )}
            </div>
            {partly && <p className="text-xs text-muted-foreground">{partly.line}</p>}
            {pill && (
              <p
                data-testid="to-pack-row-pill"
                className={cn("inline-flex rounded px-1.5 text-xs", toneClasses.warning)}
              >
                {pill}
              </p>
            )}
          </div>
          {/* OC-5: on the first line, at the right, however many lines the row grows to. */}
          <span data-testid="to-pack-row-action" className="shrink-0 self-start text-xs leading-5 text-muted-foreground">
            {gateLabel ?? (isOpening ? "Opening…" : OPEN_WORD)}
          </span>
        </button>
        {strip && (
          <>
            <button
              type="button"
              aria-label={stripAriaLabel(row.orderNumber)}
              aria-expanded={strip.open}
              aria-controls={strip.id}
              onClick={() => toggleStrip(row.id)}
              className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg px-3 text-left text-xs text-muted-foreground hover:bg-muted/50"
            >
              <span>{STRIP_LABEL}</span>
              <ChevronDown
                aria-hidden="true"
                className={cn("h-3.5 w-3.5 shrink-0 transition-transform", strip.open && "rotate-180")}
              />
            </button>
            <div id={strip.id} hidden={!strip.open} className="px-3 pb-1 text-xs text-muted-foreground">
              <p>{strip.text}</p>
            </div>
          </>
        )}
        {error && visible && <OpenErrorLine error={error} onRetry={onRetryOpen} />}
      </div>
    );
  };

  const skeleton = (
    <div className="space-y-1.5" aria-hidden="true">
      {[1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-14 w-full rounded-lg" />
      ))}
    </div>
  );

  const queueFailed = (onRetry: () => void) => (
    <div className="flex flex-col items-center gap-2 py-3 text-center">
      <p className="text-sm text-destructive">{QUEUE_FAILED_SENTENCE}</p>
      <Button variant="outline" size="sm" className="min-h-[44px]" onClick={() => void onRetry()}>
        Retry loading the queue
      </Button>
    </div>
  );

  const note = (text: string) => <p className="py-4 text-center text-sm text-muted-foreground">{text}</p>;
  const noMatch = () => note(`No order matches "${q}"`);
  const sessionEndedLine = (
    <p role="status" className="text-sm text-destructive">
      {SESSION_ENDED_SENTENCE}
    </p>
  );

  /**
   * F3 S1 FR1 (CR1-6, OC-5): what a read with NOTHING to show renders, so the
   * region is never blank: paused (offline) says it is waiting; a failure says
   * so, with its Retry, or that the session ended, without one; a read still
   * pending is the skeleton. `undefined` when there is data to render.
   */
  const emptyRead = (
    read: { data: unknown; isPending: boolean; isError: boolean; fetchStatus: string; sessionEnded: boolean },
    onRetry: () => void
  ): ReactNode | undefined => {
    if (read.data !== undefined) return undefined;
    if (read.fetchStatus === "paused") return note(WAITING_SENTENCE);
    if (read.isError) return read.sessionEnded ? sessionEndedLine : queueFailed(onRetry);
    if (read.isPending) return skeleton;
    return null;
  };

  /** Rows on screen and the refresh failed: the stale line, or that the session ended. */
  const staleLine = (read: { isError: boolean; sessionEnded: boolean }, generatedAt: string) =>
    !read.isError ? null : read.sessionEnded ? (
      sessionEndedLine
    ) : (
      <p className="text-xs text-muted-foreground">{staleSentence(generatedAt)}</p>
    );

  // -- Find any order, and the search fall-through: every status, 20 a page --
  const allRows = all.data?.pages.flatMap((page) => page.orders) ?? [];
  const allNoMemberships = all.data?.pages[0]?.scope === "no-memberships";
  const allSection = () => (
    <>
      {all.data === undefined ? (
        emptyRead(all, () => all.refetch())
      ) : allNoMemberships ? (
        note(NO_MEMBERSHIPS_SENTENCE)
      ) : (
        <>
          {staleLine(all, all.data.pages[0].generatedAt)}
          {allRows.map((row) => renderRow(row, "all"))}
          {allRows.length === 0 && searching && noMatch()}
          {all.hasNextPage && (
            <Button
              variant="outline"
              size="sm"
              className="min-h-[44px] w-full"
              disabled={all.isFetching}
              onClick={() => void all.fetchNextPage()}
            >
              Load more
            </Button>
          )}
        </>
      )}
    </>
  );

  // -- The To pack view --
  const toPackView = (): ReactNode => {
    // Nothing loaded (I5: never an empty list; CR1-6: never a blank region).
    if (toPack.data === undefined) return emptyRead(toPack, () => toPack.refetch());
    if (toPack.data.scope === "no-memberships") return note(NO_MEMBERSHIPS_SENTENCE);
    if (fallThrough) {
      return (
        <>
          <p className="pt-1 text-xs font-medium text-muted-foreground">Found in all orders</p>
          {allSection()}
        </>
      );
    }
    const counts = foldCounts(toPack.data.counts, partlyRows.length, unknownRows.length);
    return (
      <>
        {mainHits.map((row) => renderRow(row, "to-pack"))}
        {!searching && mainRows.length === 0 && note(EMPTY_TO_PACK)}
        {/* Spec §15.1: Couldn't check, only when it has rows, its count in a warning
            tone: the cart's amber (F3 S1R-a FR1, OC-6; the bare
            text-warning-foreground is near-black in light mode). */}
        {(searching ? unknownHits.length > 0 : unknownRows.length > 0) && (
          <Fold
            id={unknownId}
            label={
              <>
                {`${FOLD_LABELS.unknown} `}
                <span data-testid="unknown-fold-count" className="font-semibold text-amber-700 dark:text-amber-400">
                  {`(${counts.unknown})`}
                </span>
              </>
            }
            definition={definitionOf(toPack.data, "unknown")}
            expanded={unknownOpen}
            onToggle={() => setUnknownOpen((open) => !open)}
          >
            {unknownHits.map((row) => renderRow(row, "unknown", unknownOpen))}
          </Fold>
        )}
        {(searching ? partlyHits.length > 0 : partlyRows.length > 0) && (
          <Fold
            id={partlyId}
            label={`${FOLD_LABELS.partly} (${counts.partly})`}
            definition={definitionOf(toPack.data, "partly")}
            expanded={partlyOpen}
            onToggle={() => setPartlyOpen((open) => !open)}
          >
            {partlyHits.map((row) => renderRow(row, "partly", partlyOpen))}
          </Fold>
        )}
        {(!searching || olderHits.length > 0) && (
          <Fold
            id={olderId}
            label={`${FOLD_LABELS.older} (${counts.older})`}
            definition={definitionOf(toPack.data, "older")}
            expanded={olderOpen}
            onToggle={() => {
              setOlderRead(true);
              setOlderOpen((open) => !open);
            }}
          >
            {/* Not read before its first expand: nothing to wait for yet. */}
            {!olderRead ? null : older.data === undefined ? (
              emptyRead(older, () => older.refetch())
            ) : (
              <>
                {staleLine(older, older.data.generatedAt)}
                {olderHits.map((row) => renderRow(row, "older", olderOpen))}
                {olderRows.length === 0 && note("Nothing older to pack")}
              </>
            )}
          </Fold>
        )}
      </>
    );
  };

  // Built before the orphan check below: rendering a row is what marks it shown.
  const content = showAll ? allSection() : toPackView();
  // The open error goes under its row; if that row is not on screen (a
  // search moved, a fold closed), it still says why, at the top of the list.
  const orphanError = openError !== null && !shown.has(openError.orderId) ? openError : null;
  const header = showAll ? null : headerFor(reply);
  // F3 S1R-a2 (A2-6): with 2 or more memberships, and never over Find any
  // order. FR1: nor over the search fall-through (CR-4: its rows are across
  // every company), and only with a signed-in user's key (OC-5).
  const chooserShown =
    !showAll && !fallThrough && companyChoice.canChoose && companyChoice.list.length >= 2;
  // A2-7 (FV-12): the To pack read's own echo. The data on screen is the read
  // of the current key, so it sent a choice exactly when `companies` names one
  // (the queue hook sends none for an empty list).
  const sentChoice = companies !== null && companies.length > 0;
  // FR1 (CR-1): a saved choice that lost EVERY company sent none, and says so
  // too, but only with 2 or more memberships: below that the chooser is
  // hidden, and the user could never clear the line (any choice clears it).
  const lostChoice = companyChoice.choiceLost && companyChoice.list.length >= 2;
  // FR2 (QA-2, FD1-2, FD1-3): what an echo says depends on the list (the
  // names, and whether a lost choice may speak), so while the read sent a
  // choice the line waits for the list to load or fail.
  const lineHeld = sentChoice && !companyChoice.listSettled;
  // FR2 (QA-1): no user was ever known here, so the saved choice this browser
  // holds was not sent either; the read's echo is null, and the line says so.
  const notSent = lostChoice || companyChoice.choiceUnavailable;
  const scopeLine =
    reply === undefined || lineHeld
      ? null
      : showingLine(reply.companyFilter, sentChoice, companyChoice.list, notSent);

  return (
    <div className="space-y-2 md:flex md:min-h-0 md:flex-col">
      {/* The header, the search and Find any order sit above the list and never scroll.
          F3 S1R-a2 (FV-9): the row wraps; with the Companies button beside Find
          any order, the text keeps a 12rem basis so at 390 px the two buttons
          go under it together, and the help text never truncates. */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className={cn("min-w-0 flex-1", chooserShown && "basis-48")}>
          {header && (
            <>
              <p className="text-sm font-semibold">{header.title}</p>
              <p className="text-xs text-muted-foreground">{header.help}</p>
            </>
          )}
        </div>
        <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            aria-pressed={showAll}
            onClick={() => setShowAll((on) => !on)}
          >
            {showAll ? BACK_TO_TO_PACK : FIND_ANY_ORDER}
          </Button>
          {chooserShown && (
            <CompanyChooser
              companies={companyChoice.list}
              chosen={companyChoice.chosen}
              onChange={companyChoice.setChosen}
            />
          )}
        </div>
      </div>
      {/* FV-9 (OC-11): the list failed while a choice is saved (the saved ids
          still apply: the server checks them). No Retry: it reads again on
          the next mount. FR1 (CR-4): not over the search fall-through. */}
      {!showAll && !fallThrough && companyChoice.loadFailed && companies !== null && (
        <p className="text-xs text-muted-foreground">{COMPANIES_NOT_LOADED}</p>
      )}

      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search order number"
          aria-label="Search order number"
          maxLength={SEARCH_MAX}
          className="pl-9 pr-8 max-md:min-h-11"
        />
        {(toPack.isFetching || all.isFetching) && (
          <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />
        )}
      </div>

      {/* FR2-5: the stock-failed line, once, above the rows (which keep their
          own disabled state and label). Not with no location: that sentence
          comes first on the rows, and there is no stock to read again. */}
      {stockFailed && !noLocation && (
        <div className="flex flex-wrap items-center justify-between gap-2 py-1">
          <p className="text-sm text-destructive">{STOCK_FAILED_SENTENCE}</p>
          <Button variant="outline" size="sm" className="min-h-[44px] shrink-0" onClick={() => onRetryStock()}>
            Retry loading stock
          </Button>
        </div>
      )}

      {!showAll && reply?.truncated && <p className="text-xs text-muted-foreground">{TRUNCATED_SENTENCE}</p>}
      {!showAll && !fallThrough && reply !== undefined && staleLine(toPack, reply.generatedAt)}
      {/* F3 S1R-a2 (A2-7): the scope line, over the To pack lists only. */}
      {!showAll && !fallThrough && scopeLine !== null && (
        <p data-testid="to-pack-scope-line" className="text-xs text-muted-foreground">
          {scopeLine}
        </p>
      )}

      {/* G1-9, OC-3: the list scrolls inside its own region, the only part
          of this view that scrolls. The phone: capped at 55% of the viewport.
          The desktop panel (F3 PANEL-1): no cap; this view is a flex column
          in the panel's height chain and the region is its only child that
          shrinks, so it fills the free space and scrolls while everything
          above it keeps its height, down to a floor of 12rem (about three
          rows; below it the panel's top block scrolls). What keeps Clear and
          Complete on screen is the page's Order Panel layout (FR1, PANEL-5). */}
      <div
        data-testid="to-pack-region"
        className="max-h-[55dvh] space-y-1 overflow-y-auto md:max-h-none md:min-h-48"
      >
        {orphanError && <OpenErrorLine error={orphanError} onRetry={onRetryOpen} />}
        {content}
      </div>
    </div>
  );
}

/** "N to pack", with the server's definition as its help text (the definitions pass through). */
function headerFor(reply: QueueListReply | undefined): { title: string; help: string } | null {
  if (!reply || reply.counts === null) return null;
  return { title: `${reply.counts.toPack} to pack`, help: definitionOf(reply, "toPack") };
}

/**
 * A collapsed group: `aria-expanded` on its button, its rows `hidden` while
 * closed. F3 S1R-a (plan F8): its definition sits between the button and the
 * hidden region, so it shows without expanding and is not part of the
 * button's accessible name.
 */
function Fold({
  id,
  label,
  definition,
  expanded,
  onToggle,
  children,
}: {
  id: string;
  label: ReactNode;
  definition: string;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="pt-1">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={onToggle}
        className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg px-1 text-left text-sm font-medium hover:bg-muted/50"
      >
        <span>{label}</span>
        <ChevronDown aria-hidden="true" className={cn("h-4 w-4 transition-transform", expanded && "rotate-180")} />
      </button>
      <p className="px-1 pb-1 text-xs text-muted-foreground">{definition}</p>
      <div id={id} hidden={!expanded} className="space-y-1">
        {children}
      </div>
    </div>
  );
}

/**
 * Why the last open failed, OUTSIDE the row's button, with its own Retry
 * (R2-8) — unless a retry cannot work (an ended session, FR1 OC-5; the cart
 * refusal, FR2 FD1-5).
 */
function OpenErrorLine({
  error,
  onRetry,
}: {
  error: { orderNumber: string; message: string; canRetry?: boolean };
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className={cn("flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2", toneClasses.negative)}
    >
      <p className="text-xs">{error.message}</p>
      {error.canRetry !== false && (
        <Button variant="outline" size="sm" className="min-h-[44px] shrink-0" onClick={() => onRetry()}>
          Retry opening #{error.orderNumber}
        </Button>
      )}
    </div>
  );
}
