"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronDown, Loader2, Search, ShoppingCart, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toneClasses } from "@/components/ui/tone-classes";
import { StoreBadge } from "@/components/orders/store-badge";
import { useDebounce } from "@/hooks/use-debounce";
import { SESSION_ENDED_SENTENCE, useWorkbenchQueue, useWorkbenchQueueAll } from "@/hooks/use-workbench-queue";
import { noLocationSentence, type LocationListState } from "@/lib/locations/no-location-sentence";
import { statusWord } from "@/lib/workbench/order-status";
import { cn } from "@/lib/utils";
import type { SelectedExternalOrder } from "@/types/workbench";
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
const UNKNOWN_DEDUCTION_SENTENCE = "Couldn't check what was deducted for this order";
/** VERBATIM (F3 S1 FR1, CR1-6): a read with nothing to show is paused (offline). */
const WAITING_SENTENCE = "Waiting for a connection…";

const DEDUCTION_WORD_TEXT: Readonly<Record<Exclude<DeductionWord, "not-eligible">, string>> = {
  deducted: "Deducted",
  partly: "Partly deducted",
  "not-deducted": "Not deducted",
  unknown: "Couldn't check",
};
const DEDUCTION_WORD_TONE: Readonly<Record<Exclude<DeductionWord, "not-eligible">, string>> = {
  deducted: toneClasses.positive,
  partly: toneClasses.warning,
  "not-deducted": toneClasses.neutral,
  unknown: toneClasses.warning,
};

/** The route's own bound on `search` (`QUEUE_SEARCH_MAX`, server-side; a longer one is a 400). */
const SEARCH_MAX = 100;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * How long ago an order was placed, in the row's short form: under a minute
 * (or in the future, a clock skew) "just now", then "N m", "N h", "N d". A date
 * that does not parse says nothing rather than a guess.
 */
export function formatAge(createdAt: string, now: Date): string {
  const placed = Date.parse(createdAt);
  if (Number.isNaN(placed)) return "";
  const ms = now.getTime() - placed;
  if (ms < 60_000) return "just now";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

/** "Queue as of HH:MM · couldn't refresh": a refresh failed over rows already on screen. */
function staleSentence(generatedAt: string): string {
  const time = new Date(generatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return `Queue as of ${time} · couldn't refresh`;
}

const matchesSearch = (row: QueueRow, q: string) => row.orderNumber.toLowerCase().includes(q.toLowerCase());

type RowVariant = "to-pack" | "partly" | "all";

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
}: ToPackListProps) {
  const [search, setSearch] = useState("");
  // Today's selector timing (R2-15): the list waits 300 ms after the last key.
  const q = useDebounce(search, 300).trim();
  const [showAll, setShowAll] = useState(false);
  const [partlyOpen, setPartlyOpen] = useState(false);
  const [olderOpen, setOlderOpen] = useState(false);
  // The Older fold is read once it has been opened at least once (plan M3-2).
  const [olderRead, setOlderRead] = useState(false);
  const partlyId = useId();
  const olderId = useId();

  // No reads behind the banner: the list is not on screen while an order is.
  const listing = selectedOrder === null;
  const toPack = useWorkbenchQueue({ view: "to-pack", enabled: listing });
  const older = useWorkbenchQueue({ view: "older", enabled: listing && olderRead });

  const reply = toPack.data?.scope === "ok" ? toPack.data : undefined;
  const mainRows = reply ? reply.orders.filter((row) => row.bucket === "to-pack") : [];
  const partlyRows = reply ? reply.orders.filter((row) => row.bucket === "partly" || row.bucket === "unknown") : [];
  const olderRows = older.data?.scope === "ok" ? older.data.orders : [];

  const searching = q.length > 0;
  const mainHits = searching ? mainRows.filter((row) => matchesSearch(row, q)) : mainRows;
  const partlyHits = searching ? partlyRows.filter((row) => matchesSearch(row, q)) : partlyRows;
  const olderHits = searching ? olderRows.filter((row) => matchesSearch(row, q)) : olderRows;
  // G2s-9: a search with no hit in the To pack view falls through to every order.
  const fallThrough =
    !showAll && searching && reply !== undefined && mainHits.length + partlyHits.length + olderHits.length === 0;
  const all = useWorkbenchQueueAll({ search: q, enabled: listing && (showAll || fallThrough) });

  // A hit inside a fold opens it, so a search never hides its own answer.
  const partlyHit = searching && partlyHits.length > 0;
  const olderHit = searching && olderHits.length > 0;
  useEffect(() => {
    if (partlyHit) setPartlyOpen(true);
  }, [partlyHit, q]);
  useEffect(() => {
    if (olderHit) setOlderOpen(true);
  }, [olderHit, q]);

  // -- The selected order's banner replaces the list --
  if (selectedOrder) {
    return (
      <div className="rounded-xl border border-primary/30 bg-primary/5 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <ShoppingCart className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-semibold">#{selectedOrder.orderNumber}</span>
                <StoreBadge name={selectedOrder.storeName} />
              </div>
              {selectedOrder.customerName && (
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{selectedOrder.customerName}</p>
              )}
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
    const word = statusWord({ internalStatus: row.internalStatus, nativeStatus: row.nativeStatus ?? "" });
    // The status word is news only when it is not the ordinary one.
    const showStatus = word !== "" && (variant === "all" || word !== "Processing");
    const { deduction } = row;
    const isUnknown = deduction.state === "unknown" || row.bucket === "unknown";
    const deductionWord = row.deductionWord;
    const error = openError?.orderId === row.id ? openError : null;
    const age = formatAge(row.createdAt, now);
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
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-mono text-sm font-medium">#{row.orderNumber}</span>
              <StoreBadge name={row.store.name} />
              {showStatus && <span className="text-xs text-muted-foreground">{word}</span>}
              {deductionWord && deductionWord !== "not-eligible" && (
                <span className={cn("rounded px-1.5 text-xs", DEDUCTION_WORD_TONE[deductionWord])}>
                  {DEDUCTION_WORD_TEXT[deductionWord]}
                  {deductionWord === "not-deducted" && row.beforeLinking ? " (before order linking)" : ""}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              <span>{`${plural(row.lineCount, "line", "lines")} · ${plural(row.unitCount, "unit", "units")}`}</span>
              {age && (
                <>
                  <span aria-hidden="true">&middot;</span>
                  <span>{age}</span>
                </>
              )}
            </div>
            {row.undeductibleLineCount > 0 && (
              <p className={cn("inline-flex rounded px-1.5 text-xs", toneClasses.warning)}>
                {`${plural(row.undeductibleLineCount, "line", "lines")} not deducted here`}
              </p>
            )}
            {variant === "partly" &&
              (isUnknown ? (
                <p className="text-xs text-muted-foreground">{UNKNOWN_DEDUCTION_SENTENCE}</p>
              ) : (
                deduction.takenUnits !== null && (
                  <p className="text-xs text-muted-foreground">
                    {`${deduction.takenUnits} of ${deduction.orderedUnits} units deducted here (bundle parts counted)`}
                    {/* F3 S1 FR2 (FD1-4): "N of M" counts the order's own lines only, so
                        a substitute, a manual cart or an Adjust says itself. */}
                    {/* Orchestrator, FR2 copy: no count here. Since FR3 `elsewhereUnits` is a physical count, but it is not comparable with the line's "N of M" (ordered units), so the suffix stays a plain statement. */}
                    {(deduction.elsewhereUnits ?? 0) > 0 && " · some deducted outside its lines"}
                  </p>
                )
              ))}
            {variant === "partly" && deduction.reasons.includes("untracked-lines") && (
              <p className="text-xs text-muted-foreground">
                {`${plural(deduction.untrackedLines, "line", "lines")} can't be tracked here`}
              </p>
            )}
            {row.customerName && <p className="truncate text-xs text-muted-foreground">{row.customerName}</p>}
          </div>
          <span className="shrink-0 text-xs text-muted-foreground">
            {gateLabel ?? (isOpening ? "Opening…" : "Select")}
          </span>
        </button>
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

  // -- Show all, and the search fall-through: every status, 20 a page --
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
    const { counts, definitions } = toPack.data;
    return (
      <>
        {mainHits.map((row) => renderRow(row, "to-pack"))}
        {!searching && mainRows.length === 0 && note("Nothing to pack in the last 7 days")}
        {(searching ? partlyHits.length > 0 : partlyRows.length > 0) && (
          <Fold
            id={partlyId}
            label={`Partly deducted (${counts?.partly ?? partlyRows.length})`}
            expanded={partlyOpen}
            onToggle={() => setPartlyOpen((open) => !open)}
          >
            <p className="text-xs text-muted-foreground">{definitions.partly}</p>
            {partlyHits.map((row) => renderRow(row, "partly", partlyOpen))}
          </Fold>
        )}
        {(!searching || olderHits.length > 0) && (
          <Fold
            id={olderId}
            label={`Older than 7 days (${counts?.older ?? 0})`}
            expanded={olderOpen}
            onToggle={() => {
              setOlderRead(true);
              setOlderOpen((open) => !open);
            }}
          >
            <p className="text-xs text-muted-foreground">{definitions.older}</p>
            {/* Not read before its first expand: nothing to wait for yet. */}
            {!olderRead ? null : older.data === undefined ? (
              emptyRead(older, () => older.refetch())
            ) : (
              <>
                {staleLine(older, older.data.generatedAt)}
                {olderHits.map((row) => renderRow(row, "to-pack", olderOpen))}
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

  return (
    <div className="space-y-2">
      {/* The header, the search and Show all sit above the list and never scroll. */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          {header && (
            <>
              <p className="text-sm font-semibold">{header.title}</p>
              <p className="text-xs text-muted-foreground">{header.help}</p>
            </>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          aria-pressed={showAll}
          onClick={() => setShowAll((on) => !on)}
        >
          {showAll ? "Back to To pack" : "Show all orders"}
        </Button>
      </div>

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

      {/* G1-9, OC-3: the list scrolls inside its own bounded region, so the
          cart and Complete keep the rest of the screen (the phone: 55% of the
          viewport; the desktop panel: 40%). */}
      <div data-testid="to-pack-region" className="max-h-[55dvh] space-y-1 overflow-y-auto md:max-h-[40vh]">
        {orphanError && <OpenErrorLine error={orphanError} onRetry={onRetryOpen} />}
        {content}
      </div>
    </div>
  );
}

/** "N to pack", with the server's definition as its help text (the definitions pass through). */
function headerFor(reply: QueueListReply | undefined): { title: string; help: string } | null {
  if (!reply || reply.counts === null) return null;
  return { title: `${reply.counts.toPack} to pack`, help: reply.definitions.toPack };
}

/** A collapsed group: `aria-expanded` on its button, its rows `hidden` while closed. */
function Fold({
  id,
  label,
  expanded,
  onToggle,
  children,
}: {
  id: string;
  label: string;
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
