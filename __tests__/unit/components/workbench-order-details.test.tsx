/** @jest-environment jsdom */
//
// Facelift F3 S1R-b (plan B-13..B-16 as amended by REV 2 R2-1, R2-2, R2-4,
// R2-8..R2-12 and REV 2.1 FV-1..FV-5, FV-13..FV-15; spec §15.6, §15.6.1;
// table N approved by Kris 2026-12-02) — THE ORDER DETAILS PANEL.
//
//   - the "Details" row: its own row, left-aligned, 44 px; nothing is read
//     before it is opened; opening calls `onRecheckOrderFacts` ONCE, from the
//     click (StrictMode-safe), and reads the movements;
//   - the side: a bottom sheet below 1024 px (`h-[85vh]`, flex column), a
//     right-side overlay from 1024 px;
//   - Items: the summary ladder (R2-1), first match, and one row per stored
//     line with its reason (K-1: no per-item figure);
//   - What was taken out: every movement form (each path phrase, the derived
//     suffix, never on `unknown`, K-2's phrase, the admin-linked phrase, "name
//     not recorded", the product line forms), the empty and too-many
//     sentences, the under-list line (FV-13), and the states (R2-4);
//   - a reply for another order never renders (R2-3);
//   - the footer (R2-11, FV-5): no "Checked at" before a reply; the time's
//     format; Check again re-checks and re-reads, held while either read runs;
//     a refetch keeps the list; a failed one replaces it; FR2 (QA-3): no
//     "Checked at" while the order's re-check is in flight, even with the
//     movements in;
//   - FR2 (FD1-3): a username blank after trimming reads "name not recorded"
//     (the client's belt; the server sends `movedBy: null` for one);
//   - FR3 (FD2-2): "Checked at" only after the order's re-check resolved
//     `true` (a known deduction for this order, stamped): never after a failed
//     one, a rejection, a value other than `true`, or with no re-check at all;
//     the latest re-check decides;
//   - THE GATING TABLE (spec §15.7, plan FV-1): every new panel string a field
//     gates names that field, and each way the field is off never shows it.
//
// The real hook and a REAL QueryClient over a fetch stub.

import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";

import { OrderDetails } from "@/components/workbench/order-details";
import { useWorkbench } from "@/hooks/use-workbench";
import { SESSION_ENDED_SENTENCE } from "@/hooks/use-workbench-queue";
import { UNKNOWN_DEDUCTION, type OrderDeduction } from "@/lib/reconciliation/order-deduction-state";
import { CANCELLED_SENTENCE } from "@/lib/workbench/order-status";
import { SKIPPED_LINE_COPY } from "@/lib/workbench/skipped-lines";
import type { UndoFulfilmentReply } from "@/types/undo-fulfilment";
import type { ExplainMovement, ExplainReply } from "@/types/workbench-explain";
import type { SelectedExternalOrder } from "@/types/workbench";
import { makeExplainMovement, makeExplainProduct, makeExplainReply, makeTruncatedExplainReply } from "../../fixtures/workbench-explain";

// ---------------------------------------------------------------------------
// The strings, verbatim (table N with FV-15; §15.2; §15.6)
// ---------------------------------------------------------------------------

const READ_FAILED = "Couldn't check this order right now.";
const UNKNOWN_ACK = "Couldn't check what was already taken out for this order.";
const ALREADY_DONE = "Done: everything for this order was taken out. View only.";
const CHANGED = "Stock for this order changed since you opened it. Clear it and open it again so the cart is current.";
const NOTHING_COUNTABLE = "None of this order's items are set up, so the app can't count what's still to pack.";
const REASON_UNAVAILABLE = "is set up, but the app couldn't find its product, so it won't come out of stock.";
const REASON_OUT_OF_STOCK = "has none in stock here, so its stock won't go down.";
const REASON_BUNDLE = "is a bundle, so it won't come out of stock itself.";
const NOTHING_LINKED = "Nothing taken out is linked to this order";
const ONLY_LINKED = "Only stock taken out in this app and linked to this order is listed.";
const TOO_MANY = "This order has too many movements to list here.";
const NOT_AVAILABLE = "Details aren't available";
const ORDER_NOT_AVAILABLE = "This order isn't available to you";
const LOAD_FAILED = "Couldn't load the details";
const WAITING = "Waiting for a connection…";
const DERIVED = " (worked out from the log)";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function ded(overrides: Partial<OrderDeduction> = {}): OrderDeduction {
  return {
    state: "none",
    reasons: [],
    orderedUnits: 2,
    takenUnits: 0,
    owedUnits: 2,
    elsewhereUnits: 0,
    elsewhereByProduct: {},
    untrackedLines: 0,
    ...overrides,
  };
}

const LINES: NonNullable<SelectedExternalOrder["orderLines"]> = [
  { itemId: "l-1", name: "Widget 10mg", quantity: 3, skippedClass: null },
  { itemId: "l-2", name: "Done 5mg", quantity: 2, skippedClass: null },
];

/**
 * A selected store order. `builtFacts` match the deduction, as
 * `selectExternalOrder` stamps them, so the order is never "changed since
 * open" unless a case says so.
 */
function order(overrides: Partial<SelectedExternalOrder> = {}): SelectedExternalOrder {
  const deduction = "deduction" in overrides ? overrides.deduction : ded();
  return {
    id: "ord-1",
    orderNumber: "9001",
    customerName: "Ada L",
    builtAtLocationId: 1,
    builtCartCount: 1,
    builtLinesByProduct: { 501: 1 },
    builtFacts:
      deduction && deduction.state !== "unknown"
        ? { takenUnits: deduction.takenUnits, elsewhereUnits: deduction.elsewhereUnits, owedUnits: deduction.owedUnits }
        : null,
    status: "processing",
    nativeStatus: "processing",
    storeName: "Test Store",
    orderLines: LINES,
    ...overrides,
    deduction,
  };
}

type Answer = () => Promise<Response>;
const ok = (body: unknown): Answer => async () => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const refused = (status: number, body?: unknown): Answer => async () =>
  ({
    ok: false,
    status,
    json: async () => {
      if (body === undefined) throw new SyntaxError("Unexpected token < in JSON");
      return body;
    },
  }) as unknown as Response;
/** An answer that waits for `release()`. */
function held(answer: Answer): { answer: Answer; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  return { answer: async () => gate.then(answer), release: () => act(() => release()) as unknown as void };
}

let fetchMock: jest.Mock;
/** The next answers for the explain read, in order; the last one repeats. */
let answers: Answer[];
const explainCalls = () =>
  fetchMock.mock.calls.filter(([u]) => new URL(String(u), "http://x").pathname === "/api/workbench/explain");

let client: QueryClient;

const setWidth = (width: number) =>
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });

beforeEach(() => {
  client = new QueryClient();
  answers = [ok(makeExplainReply({ orderId: "ord-1" }))];
  fetchMock = jest.fn(async () => (answers.length > 1 ? answers.shift()! : answers[0])());
  global.fetch = fetchMock as unknown as typeof fetch;
  setWidth(1280);
  act(() => {
    useWorkbench.setState({ selectionSeq: 0 });
  });
});

afterEach(() => {
  client.clear();
  onlineManager.setOnline(true);
});

afterAll(() => setWidth(1024));

// FR3 (FD2-2): the page's re-check resolves `true` when it answered a known
// deduction for this order (the default here), `false` otherwise.
type Recheck = jest.Mock<Promise<boolean>, [string]>;
const resolvedRecheck = (): Recheck => jest.fn(async (_orderId: string) => true);

function renderPanel(selected: SelectedExternalOrder, recheck: Recheck | null = resolvedRecheck(), strict = false) {
  const panel = (
    <QueryClientProvider client={client}>
      <OrderDetails order={selected} {...(recheck ? { onRecheckOrderFacts: recheck } : {})} />
    </QueryClientProvider>
  );
  return render(strict ? <React.StrictMode>{panel}</React.StrictMode> : panel);
}

/** Renders the banner's panel, opens it, and (by default) waits for the read to settle. */
async function openPanel(
  selected: SelectedExternalOrder = order(),
  { recheck = resolvedRecheck(), settle = true, strict = false }: { recheck?: Recheck; settle?: boolean; strict?: boolean } = {}
) {
  const user = userEvent.setup();
  const view = renderPanel(selected, recheck, strict);
  await user.click(screen.getByRole("button", { name: "Details" }));
  if (settle) await waitFor(() => expect(screen.queryByTestId("order-details-loading")).toBeNull());
  return { user, recheck, view };
}

const dialog = () => screen.getByRole("dialog");
const panelText = () => dialog().textContent ?? "";
const takenOut = () => screen.getByTestId("order-details-taken-out");
const summaryText = () => screen.queryByTestId("order-details-summary")?.textContent ?? null;
const footer = () => screen.getByTestId("order-details-footer");
const checkAgain = () => within(footer()).getByRole("button", { name: "Check again" });
const movementLines = () =>
  within(screen.getByTestId("order-details-movements"))
    .getAllByRole("listitem")
    .filter((li) => li.parentElement === screen.getByTestId("order-details-movements"));

const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const explainUpdatedAt = (orderId = "ord-1", seq = 0) =>
  client.getQueryCache().find({ queryKey: ["workbench-explain", orderId, seq] })!.state.dataUpdatedAt;

/** Opens the panel over one explain reply holding these movements. */
async function withMovements(movements: ExplainMovement[]) {
  answers = [ok(makeExplainReply({ orderId: "ord-1", movements }))];
  return openPanel();
}

// ===========================================================================
// The Details row, opening, and the side
// ===========================================================================

describe("[R2-12] the Details row", () => {
  it("its own row, left-aligned, a 44 px button reading 'Details'; nothing is read or re-checked before it is opened", () => {
    const recheck = resolvedRecheck();
    renderPanel(order(), recheck);
    const row = screen.getByTestId("order-details-row");
    expect(row).toHaveClass("flex", "justify-start");
    const button = within(row).getByRole("button", { name: "Details" });
    expect(button).toHaveClass("min-h-[44px]");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recheck).not.toHaveBeenCalled();
  });

  it("[R2-2, FV-2] opening calls onRecheckOrderFacts ONCE with the order's id, and reads the movements", async () => {
    const { recheck } = await openPanel();
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(recheck).toHaveBeenCalledWith("ord-1");
    expect(explainCalls()).toHaveLength(1);
    expect(String(explainCalls()[0][0])).toBe("/api/workbench/explain?orderId=ord-1");
    expect(within(dialog()).getByRole("heading", { name: "Order #9001" })).toBeInTheDocument();
    expect(within(dialog()).getByRole("heading", { name: "Items" })).toBeInTheDocument();
    expect(within(dialog()).getByRole("heading", { name: "What was taken out" })).toBeInTheDocument();
  });

  it("[FV-2] StrictMode: the open's re-check is the click's, issued ONCE (never a mount effect)", async () => {
    const { recheck } = await openPanel(order(), { strict: true });
    expect(recheck).toHaveBeenCalledTimes(1);
  });

  it("closing changes nothing; a reopen re-checks again and reads again from the skeleton (gcTime 0)", async () => {
    const { user, recheck } = await openPanel();
    expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(client.getQueryCache().findAll()).toHaveLength(0));
    expect(recheck).toHaveBeenCalledTimes(1);

    const next = held(ok(makeExplainReply({ orderId: "ord-1" })));
    answers = [next.answer];
    await user.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByTestId("order-details-loading")).toBeInTheDocument();
    expect(recheck).toHaveBeenCalledTimes(2);
    next.release();
    await waitFor(() => expect(screen.queryByTestId("order-details-loading")).toBeNull());
    expect(explainCalls()).toHaveLength(2);
  });

  it("without onRecheckOrderFacts it still opens and reads (the prop is optional)", async () => {
    const user = userEvent.setup();
    renderPanel(order(), null);
    await user.click(screen.getByRole("button", { name: "Details" }));
    await waitFor(() => expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument());
  });
});

describe("[R2-12, FV-14] the side: bottom below 1024 px, right from 1024 px", () => {
  it("1023 px: a bottom sheet, h-[85vh], a flex column with the footer last", async () => {
    setWidth(1023);
    await openPanel();
    expect(dialog()).toHaveClass("bottom-0", "inset-x-0", "h-[85vh]", "flex", "flex-col");
    expect(dialog()).not.toHaveClass("right-0");
    expect(footer()).toHaveClass("mt-auto");
  });

  it("1024 px: a right-side overlay, never 85vh", async () => {
    setWidth(1024);
    await openPanel();
    expect(dialog()).toHaveClass("right-0", "inset-y-0", "flex", "flex-col");
    expect(dialog()).not.toHaveClass("bottom-0");
    expect(dialog()).not.toHaveClass("h-[85vh]");
  });
});

// ===========================================================================
// Items: the summary ladder (R2-1) and the rows
// ===========================================================================

describe("[R2-1] Items: the summary, first match", () => {
  it.each<[string, SelectedExternalOrder, string]>([
    ["(1) cancelled", order({ status: "cancelled", nativeStatus: "cancelled" }), CANCELLED_SENTENCE],
    ["(1) fully taken out", order({ deduction: ded({ state: "full", takenUnits: 2, owedUnits: 0 }) }), ALREADY_DONE],
    [
      "(1) changed since open",
      order({ deduction: ded({ takenUnits: 1, owedUnits: 1 }), builtFacts: { takenUnits: 0, elsewhereUnits: 0, owedUnits: 2 } }),
      CHANGED,
    ],
    // The refusal comes FIRST: a cancelled order whose re-check failed, or that is partly done, says it is cancelled.
    ["(1) cancelled over a failed re-check", order({ status: "cancelled", nativeStatus: "cancelled", deduction: UNKNOWN_DEDUCTION("read-failed") }), CANCELLED_SENTENCE],
    [
      "(1) cancelled over partly",
      order({ status: "cancelled", nativeStatus: "cancelled", deduction: ded({ state: "partly", reasons: ["owed"], takenUnits: 1, owedUnits: 1 }) }),
      CANCELLED_SENTENCE,
    ],
    ["(3) unknown, a match error", order({ deduction: UNKNOWN_DEDUCTION("match-error") }), UNKNOWN_ACK],
    [
      "(4) partly, owed and not set up",
      order({ deduction: ded({ state: "partly", reasons: ["owed", "untracked-lines"], takenUnits: 1, owedUnits: 2, untrackedLines: 1 }) }),
      "Some taken out · 2 still to pack · 1 item not set up",
    ],
    [
      "(4) partly, owed only",
      order({ deduction: ded({ state: "partly", reasons: ["owed"], takenUnits: 1, owedUnits: 1 }) }),
      "Some taken out · 1 still to pack",
    ],
    ["(5) none, 3 still to pack", order({ deduction: ded({ owedUnits: 3, orderedUnits: 3 }) }), "3 still to pack"],
    [
      "(5) none, with 2 items not set up",
      order({ deduction: ded({ owedUnits: 3, orderedUnits: 3, untrackedLines: 2 }) }),
      "3 still to pack · 2 items not set up",
    ],
    [
      "(5) none, with 1 item not set up",
      order({ deduction: ded({ owedUnits: 3, orderedUnits: 3, untrackedLines: 1 }) }),
      "3 still to pack · 1 item not set up",
    ],
    ["(6) none, nothing countable", order({ deduction: ded({ owedUnits: 0, orderedUnits: 0, untrackedLines: 2 }) }), NOTHING_COUNTABLE],
  ])("%s", async (_label, selected, expected) => {
    await openPanel(selected);
    expect(summaryText()).toBe(expected);
    expect(within(dialog()).queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("(2) unknown because the re-check failed: §15.2's read-failed sentence with Retry, never the plain unknown sentence", async () => {
    await openPanel(order({ deduction: UNKNOWN_DEDUCTION("read-failed") }));
    expect(screen.getByTestId("order-details-summary")).toHaveTextContent(READ_FAILED);
    expect(panelText()).not.toContain(UNKNOWN_ACK);
    expect(within(screen.getByTestId("order-details-summary")).getByRole("button", { name: "Retry" })).toHaveClass(
      "min-h-[44px]"
    );
  });

  it("(2) Retry is Check again: it re-checks AND re-reads the movements, and holds while they run", async () => {
    const { user, recheck } = await openPanel(order({ deduction: UNKNOWN_DEDUCTION("read-failed") }));
    let finish!: (known: boolean) => void;
    recheck.mockImplementationOnce(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const retry = within(screen.getByTestId("order-details-summary")).getByRole("button", { name: "Retry" });
    await user.click(retry);
    expect(recheck).toHaveBeenCalledTimes(2);
    expect(recheck).toHaveBeenLastCalledWith("ord-1");
    await waitFor(() => expect(explainCalls()).toHaveLength(2));
    expect(retry).toBeDisabled();
    expect(checkAgain()).toBeDisabled();
    await act(async () => finish(true));
    await waitFor(() => expect(retry).toBeEnabled());
  });

  // FR1 OC-2: no Retry that cannot succeed. A re-check that failed because the
  // session ended, or because the order is not this user's, would fail again:
  // while the explain read says so, the sentence stays and the Retry goes.
  it.each<[string, Answer, string]>([
    ["a 401 (the session ended)", refused(401, { error: "x" }), SESSION_ENDED_SENTENCE],
    ["a 403 (the session ended)", refused(403, { error: "x" }), SESSION_ENDED_SENTENCE],
    ["a 404 NOT_FOUND (not this user's order)", refused(404, { error: "Order not found", code: "NOT_FOUND" }), ORDER_NOT_AVAILABLE],
  ])("[FR1 OC-2] (2) while the explain read answers %s: the read-failed sentence, and NO Retry", async (_label, answer, why) => {
    answers = [answer];
    await openPanel(order({ deduction: UNKNOWN_DEDUCTION("read-failed") }));
    expect(within(takenOut()).getByText(why)).toBeInTheDocument();
    expect(summaryText()).toBe(READ_FAILED);
    expect(within(dialog()).queryByRole("button", { name: "Retry" })).toBeNull();
    // Check again stays in the footer.
    expect(checkAgain()).toBeInTheDocument();
  });

  it.each<[string, Answer]>([
    ["a reply", ok(makeExplainReply({ orderId: "ord-1" }))],
    ["a 404 with no JSON code", refused(404)],
    ["a 503", refused(503, { error: "Details are unavailable right now.", code: "EXPLAIN_UNAVAILABLE" })],
    ["a reply for another order (read as failed)", ok(makeExplainReply({ orderId: "ord-2" }))],
  ])("[FR1 OC-2] the control: while the explain read answers %s, the read-failed sentence keeps its Retry", async (_label, answer) => {
    answers = [answer];
    await openPanel(order({ deduction: UNKNOWN_DEDUCTION("read-failed") }));
    expect(screen.getByTestId("order-details-summary")).toHaveTextContent(READ_FAILED);
    expect(within(screen.getByTestId("order-details-summary")).getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it.each<[string, SelectedExternalOrder]>([
    ["(5)/(6) never 'nothing countable' while N > 0", order({ deduction: ded({ owedUnits: 3, untrackedLines: 2 }) })],
  ])("%s", async (_label, selected) => {
    await openPanel(selected);
    expect(panelText()).not.toContain(NOTHING_COUNTABLE);
  });

  it.each<[string, SelectedExternalOrder]>([
    ["no deduction (a selection stamped before S1)", order({ deduction: undefined })],
    ["none with nothing owed and every item set up", order({ deduction: ded({ owedUnits: 0, orderedUnits: 0 }) })],
    ["none with the owed figure absent (an S1 server)", order({ deduction: { ...ded(), owedUnits: undefined } as unknown as OrderDeduction })],
    ["none with the owed figure null", order({ deduction: ded({ owedUnits: null }) })],
    ["none with the owed figure not a count", order({ deduction: { ...ded(), owedUnits: -1 } as unknown as OrderDeduction })],
  ])("(7) %s: no summary at all", async (_label, selected) => {
    await openPanel(selected);
    expect(screen.queryByTestId("order-details-summary")).toBeNull();
    // Items still renders, with its rows.
    expect(within(screen.getByTestId("order-details-items")).getByText("Widget 10mg ×3")).toBeInTheDocument();
  });
});

describe("[R2-1, K-1, FV-3, FV-15] Items: one row per stored line", () => {
  const ALL_CLASSES: NonNullable<SelectedExternalOrder["orderLines"]> = [
    { itemId: "a", name: "Widget 10mg", quantity: 3, skippedClass: null },
    { itemId: "b", name: "Done 5mg", quantity: 2, skippedClass: null },
    { itemId: "c", name: "Mystery 5mg", quantity: 4, skippedClass: "unmapped" },
    { itemId: "d", name: "Orphan 10mg", quantity: 1, skippedClass: "link-without-product" },
    { itemId: "e", name: "Gone 1mg", quantity: 2, skippedClass: "unavailable" },
    { itemId: "f", name: "Empty 2mg", quantity: 5, skippedClass: "out-of-stock" },
    { itemId: "g", name: "Kit", quantity: 1, skippedClass: "bundle" },
  ];

  it("'[name] ×[quantity]' and the reason when it won't come out of stock, in the order's order", async () => {
    await openPanel(order({ orderLines: ALL_CLASSES }));
    const rows = within(screen.getByTestId("order-details-lines")).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "Widget 10mg ×3",
      "Done 5mg ×2",
      `Mystery 5mg ×4 ${SKIPPED_LINE_COPY.unmapped}`,
      `Orphan 10mg ×1 ${SKIPPED_LINE_COPY["link-without-product"]}`,
      `Gone 1mg ×2 ${REASON_UNAVAILABLE}`,
      `Empty 2mg ×5 ${REASON_OUT_OF_STOCK}`,
      `Kit ×1 ${REASON_BUNDLE}`,
    ]);
    // §15.2 forbids the old bundle copy; the S3 strings never reach the panel.
    expect(panelText()).not.toContain("Order Details");
    expect(panelText()).not.toContain("not deducted");
    // OC-1 (Kris 2026-12-02, "Neutral wording"): no call to action on a bundle.
    expect(panelText()).not.toContain("Tell an admin");
  });

  it("[FV-3] a line in the cart or fully fulfilled gives no reason (never the 'Pack it as normal' tail)", async () => {
    await openPanel(order({ orderLines: LINES }));
    expect(panelText()).not.toContain("Pack it as normal");
  });

  it("[K-1] no per-item figure: 'still to pack' appears once, in the summary only", async () => {
    await openPanel(order({ deduction: ded({ owedUnits: 3, orderedUnits: 3 }), orderLines: ALL_CLASSES }));
    expect(within(screen.getByTestId("order-details-lines")).queryByText(/still to pack/)).toBeNull();
    expect(panelText().match(/still to pack/g)).toHaveLength(1);
  });

  it("no orderLines (a selection stamped before S1R-b): only the summary", async () => {
    await openPanel(order({ orderLines: undefined, deduction: ded({ owedUnits: 3 }) }));
    expect(screen.queryByTestId("order-details-lines")).toBeNull();
    expect(summaryText()).toBe("3 still to pack");
  });
});

// ===========================================================================
// What was taken out: the movements (R2-8, R2-10, K-2)
// ===========================================================================

describe("[R2-10, K-2, R2-8] What was taken out: each movement", () => {
  it("'[when] · [who] · [how]', then its product lines; the under-list line below", async () => {
    const at = "2026-12-02T09:30:00.000Z";
    await withMovements([
      makeExplainMovement({ at, path: "cart", pathSource: "recorded", movedBy: { username: "packer1" }, products: [makeExplainProduct({ name: "Widget 10mg", out: 3 })] }),
    ]);
    const [item] = movementLines();
    expect(within(item).getByText(`${when(at)} · packer1 · a cart that named this order`)).toBeInTheDocument();
    expect(within(item).getByText("Widget 10mg: 3 taken out")).toBeInTheDocument();
    expect(within(takenOut()).getByText(ONLY_LINKED)).toBeInTheDocument();
  });

  it.each<[ExplainMovement["path"], string]>([
    ["fulfil", "completing the order"],
    ["admin-linked", "taken out, then an admin linked it to this order"],
    ["cart", "a cart that named this order"],
    ["adjust", "a stock adjustment that named this order"],
    ["put-back", "put back"],
    ["unknown", "taken out (how wasn't recorded)"],
  ])("path %s, recorded: '%s'", async (pathName, phrase) => {
    await withMovements([makeExplainMovement({ path: pathName, pathSource: "recorded" })]);
    expect(movementLines()[0].querySelector("p")?.textContent?.endsWith(` · ${phrase}`)).toBe(true);
    expect(panelText()).not.toContain(DERIVED);
  });

  it.each<[ExplainMovement["path"], string]>([
    ["fulfil", "completing the order"],
    ["admin-linked", "taken out, then an admin linked it to this order"],
    ["cart", "a cart that named this order"],
    ["adjust", "a stock adjustment that named this order"],
    ["put-back", "put back"],
  ])("path %s, derived: the phrase plus ' (worked out from the log)'", async (pathName, phrase) => {
    await withMovements([makeExplainMovement({ path: pathName, pathSource: "derived" })]);
    expect(movementLines()[0].querySelector("p")?.textContent?.endsWith(` · ${phrase}${DERIVED}`)).toBe(true);
  });

  it("[R2-8] unknown, derived: NEVER the suffix", async () => {
    await withMovements([makeExplainMovement({ path: "unknown", pathSource: "derived" })]);
    expect(movementLines()[0].querySelector("p")?.textContent?.endsWith(" · taken out (how wasn't recorded)")).toBe(true);
    expect(panelText()).not.toContain(DERIVED);
  });

  it("[R2-8] the batchless group: 'put back (worked out from the log)'", async () => {
    await withMovements([
      makeExplainMovement({ batchId: null, path: "put-back", pathSource: "derived", movedBy: null, products: [makeExplainProduct({ out: 0, back: 2 })] }),
    ]);
    expect(movementLines()[0].querySelector("p")?.textContent).toMatch(/ · name not recorded · put back \(worked out from the log\)$/);
    expect(within(movementLines()[0]).getByText("Test Product: 2 put back")).toBeInTheDocument();
  });

  it("a path a newer server sends reads as unknown (explainPathOf), with no suffix even when derived", async () => {
    await withMovements([makeExplainMovement({ path: "teleport" as ExplainMovement["path"], pathSource: "derived" })]);
    expect(movementLines()[0].querySelector("p")?.textContent?.endsWith(" · taken out (how wasn't recorded)")).toBe(true);
    expect(panelText()).not.toContain("teleport");
  });

  it("who: the username, or 'name not recorded' (never an email; the reply carries none)", async () => {
    await withMovements([
      makeExplainMovement({ batchId: "b-1", movedBy: { username: "kris" } }),
      makeExplainMovement({ batchId: "b-2", movedBy: null, movedByUnavailable: "not-recorded" }),
    ]);
    const [first, second] = movementLines();
    expect(first.querySelector("p")?.textContent).toContain(" · kris · ");
    expect(second.querySelector("p")?.textContent).toContain(" · name not recorded · ");
  });

  it("[FR2 FD1-3] a username that is blank after trimming reads 'name not recorded' (the client's belt)", async () => {
    await withMovements([
      makeExplainMovement({ batchId: "b-1", movedBy: { username: "" } }),
      makeExplainMovement({ batchId: "b-2", movedBy: { username: "   " } }),
      makeExplainMovement({ batchId: "b-3", movedBy: { username: "\t\n " } }),
      makeExplainMovement({ batchId: "b-4", movedBy: { username: "kris" } }),
    ]);
    const heads = movementLines().map((li) => li.querySelector("p")?.textContent ?? "");
    expect(heads).toHaveLength(4);
    for (const head of heads.slice(0, 3)) expect(head).toContain(" · name not recorded · ");
    expect(heads[3]).toContain(" · kris · ");
    expect(heads[3]).not.toContain("name not recorded");
  });

  it("the product line forms: taken out, put back, both", async () => {
    await withMovements([
      makeExplainMovement({
        products: [
          makeExplainProduct({ productId: 1, name: "Alpha", out: 3, back: 0 }),
          makeExplainProduct({ productId: 2, name: "Beta", out: 0, back: 2 }),
          makeExplainProduct({ productId: 3, name: "Gamma", out: 4, back: 1 }),
        ],
      }),
    ]);
    const products = within(movementLines()[0]).getAllByRole("listitem").map((li) => li.textContent);
    expect(products).toEqual(["Alpha: 3 taken out", "Beta: 2 put back", "Gamma: 4 taken out, 1 put back"]);
  });

  it("several movements, in the reply's order", async () => {
    await withMovements([
      makeExplainMovement({ batchId: "b-1", path: "fulfil", at: "2026-12-01T08:00:00.000Z" }),
      makeExplainMovement({ batchId: "b-2", path: "adjust", at: "2026-12-02T08:00:00.000Z" }),
    ]);
    const heads = movementLines().map((li) => li.querySelector("p")?.textContent ?? "");
    expect(heads[0].startsWith(when("2026-12-01T08:00:00.000Z"))).toBe(true);
    expect(heads[1].endsWith("a stock adjustment that named this order")).toBe(true);
  });

  it("no movements: 'Nothing taken out is linked to this order', and the under-list line", async () => {
    await withMovements([]);
    expect(within(takenOut()).getByText(NOTHING_LINKED)).toBeInTheDocument();
    expect(within(takenOut()).getByText(ONLY_LINKED)).toBeInTheDocument();
    expect(screen.queryByTestId("order-details-movements")).toBeNull();
  });

  it("[R2-9, FV-13] truncated: the too-many sentence ONLY (no list, no empty sentence, no under-list line)", async () => {
    answers = [ok(makeTruncatedExplainReply({ orderId: "ord-1" }))];
    await openPanel();
    expect(within(takenOut()).getByText(TOO_MANY)).toBeInTheDocument();
    expect(panelText()).not.toContain(NOTHING_LINKED);
    expect(panelText()).not.toContain(ONLY_LINKED);
    expect(screen.queryByTestId("order-details-movements")).toBeNull();
  });

  it("[R2-3] a reply for ANOTHER order never renders: no movements, no 'Checked at'; it reads as a failed read", async () => {
    answers = [ok(makeExplainReply({ orderId: "ord-OTHER", movements: [makeExplainMovement({ movedBy: { username: "stale-user" } })] }))];
    await openPanel();
    expect(panelText()).not.toContain("stale-user");
    expect(panelText()).not.toContain("Test Product");
    expect(panelText()).not.toContain("Checked at");
    expect(within(takenOut()).getByText(LOAD_FAILED)).toBeInTheDocument();
  });
});

// ===========================================================================
// What was taken out: the states (R2-4)
// ===========================================================================

describe("[R2-4] What was taken out: the states (Items always renders)", () => {
  it("loading: the skeleton, and Items already there", async () => {
    const pending = held(ok(makeExplainReply({ orderId: "ord-1" })));
    answers = [pending.answer];
    await openPanel(order({ deduction: ded({ owedUnits: 3 }) }), { settle: false });
    expect(screen.getByTestId("order-details-loading")).toBeInTheDocument();
    expect(summaryText()).toBe("3 still to pack");
    pending.release();
    await waitFor(() => expect(screen.queryByTestId("order-details-loading")).toBeNull());
  });

  it("a 404 with no JSON code: \"Details aren't available\" (never the not-found sentence)", async () => {
    answers = [refused(404)];
    await openPanel();
    expect(within(takenOut()).getByText(NOT_AVAILABLE)).toBeInTheDocument();
    expect(panelText()).not.toContain(ORDER_NOT_AVAILABLE);
    expect(within(takenOut()).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("a 404 NOT_FOUND: the house not-found sentence", async () => {
    answers = [refused(404, { error: "Order not found", code: "NOT_FOUND" })];
    await openPanel();
    expect(within(takenOut()).getByText(ORDER_NOT_AVAILABLE)).toBeInTheDocument();
    expect(panelText()).not.toContain(NOT_AVAILABLE);
  });

  it.each([401, 403])("a %i: the session-ended sentence", async (status) => {
    answers = [refused(status, { error: "x" })];
    await openPanel();
    expect(within(takenOut()).getByText(SESSION_ENDED_SENTENCE)).toBeInTheDocument();
  });

  it("offline (paused): 'Waiting for a connection…'", async () => {
    onlineManager.setOnline(false);
    await openPanel(order(), { settle: false });
    await waitFor(() => expect(within(takenOut()).getByText(WAITING)).toBeInTheDocument());
    expect(checkAgain()).toBeDisabled();
  });

  it.each<[string, Answer]>([
    ["503 EXPLAIN_UNAVAILABLE", refused(503, { error: "Details are unavailable right now.", code: "EXPLAIN_UNAVAILABLE" })],
    ["429", refused(429, { error: "Too many requests" })],
    ["500", refused(500)],
    ["400", refused(400, { error: "x", code: "VALIDATION_ERROR" })],
    ["a timeout", async () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError"))],
    ["a malformed 200", ok({ scope: "ok", orderId: "ord-1", movements: "nope" })],
  ])("%s: \"Couldn't load the details\" + Try again, which re-reads the movements only", async (_label, answer) => {
    answers = [answer, ok(makeExplainReply({ orderId: "ord-1" }))];
    const { user, recheck } = await openPanel();
    expect(within(takenOut()).getByText(LOAD_FAILED)).toBeInTheDocument();
    const tryAgain = within(takenOut()).getByRole("button", { name: "Try again" });
    expect(tryAgain).toHaveClass("min-h-[44px]");
    await user.click(tryAgain);
    await waitFor(() => expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument());
    expect(explainCalls()).toHaveLength(2);
    // Try again is the explain read alone: no second re-check.
    expect(recheck).toHaveBeenCalledTimes(1);
  });
});

// ===========================================================================
// The footer (R2-11, FV-5)
// ===========================================================================

describe("[R2-11, FV-5] the footer", () => {
  it("[FV-5 (a)] no 'Checked at' before a reply: only Check again, held while the read runs", async () => {
    const pending = held(ok(makeExplainReply({ orderId: "ord-1" })));
    answers = [pending.answer];
    await openPanel(order(), { settle: false });
    expect(footer().textContent).not.toContain("Checked at");
    expect(checkAgain()).toBeDisabled();
    pending.release();
    await waitFor(() => expect(footer().textContent).toContain("Checked at"));
  });

  it("no 'Checked at' over a failed read either", async () => {
    answers = [refused(503, { code: "EXPLAIN_UNAVAILABLE" })];
    await openPanel();
    expect(footer().textContent).not.toContain("Checked at");
    expect(checkAgain()).toBeEnabled();
  });

  it("'Checked at HH:MM (this device's clock) · Check again', the time the explain read's", async () => {
    await openPanel();
    const time = hhmm(explainUpdatedAt());
    expect(within(footer()).getByText(`Checked at ${time} (this device's clock)`)).toBeInTheDocument();
    expect(footer().textContent).toBe(`Checked at ${time} (this device's clock)·Check again`);
    expect(checkAgain()).toHaveClass("min-h-[44px]");
  });

  it("Check again re-checks the order and re-reads the movements; the list stays while it runs, and the button holds", async () => {
    const { user, recheck } = await openPanel();
    const next = held(ok(makeExplainReply({ orderId: "ord-1", movements: [makeExplainMovement({ products: [makeExplainProduct({ name: "Fresh", out: 5 })] })] })));
    answers = [next.answer];
    await user.click(checkAgain());
    expect(recheck).toHaveBeenCalledTimes(2);
    expect(recheck).toHaveBeenLastCalledWith("ord-1");
    await waitFor(() => expect(explainCalls()).toHaveLength(2));
    // FV-5 (c): the shown list stays, and Check again holds.
    expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument();
    expect(checkAgain()).toBeDisabled();
    next.release();
    await waitFor(() => expect(within(takenOut()).getByText("Fresh: 5 taken out")).toBeInTheDocument());
    expect(checkAgain()).toBeEnabled();
  });

  it("[FV-2] Check again holds while the RE-CHECK alone is still in flight", async () => {
    let finish!: (known: boolean) => void;
    const recheck: Recheck = jest.fn((_orderId: string) => new Promise<boolean>((resolve) => (finish = resolve)));
    await openPanel(order(), { recheck });
    // The movements are in; the open's re-check is not.
    expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument();
    expect(checkAgain()).toBeDisabled();
    await act(async () => finish(true));
    await waitFor(() => expect(checkAgain()).toBeEnabled());
  });

  it("[FR2 QA-3] no 'Checked at' while the order's re-check is in flight, even with the movements in; shown once it settles", async () => {
    let finish!: (known: boolean) => void;
    const recheck: Recheck = jest.fn((_orderId: string) => new Promise<boolean>((resolve) => (finish = resolve)));
    const { user } = await openPanel(order(), { recheck });
    // The explain read has landed; the open's re-check has not.
    expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument();
    expect(footer().textContent).not.toContain("Checked at");
    await act(async () => finish(true));
    await waitFor(() => expect(footer().textContent).toContain("Checked at"));
    expect(footer().textContent).toBe(`Checked at ${hhmm(explainUpdatedAt())} (this device's clock)·Check again`);

    // Check again: the movements land again while its re-check is held.
    await user.click(checkAgain());
    expect(recheck).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(explainCalls()).toHaveLength(2));
    await waitFor(() => expect(client.isFetching({ queryKey: ["workbench-explain", "ord-1", 0] })).toBe(0));
    expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument();
    expect(footer().textContent).not.toContain("Checked at");
    await act(async () => finish(true));
    await waitFor(() => expect(footer().textContent).toContain("Checked at"));
  });

  it("a re-check that rejects (against its contract) still releases Check again", async () => {
    const recheck: Recheck = jest.fn((_orderId: string) => Promise.reject(new Error("x")));
    await openPanel(order(), { recheck });
    await waitFor(() => expect(checkAgain()).toBeEnabled());
  });

  it("[FV-5 (b)] a failed refetch replaces the list with the failure: never the old movements", async () => {
    const { user } = await openPanel();
    expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument();
    answers = [refused(503, { code: "EXPLAIN_UNAVAILABLE" })];
    await user.click(checkAgain());
    await waitFor(() => expect(within(takenOut()).getByText(LOAD_FAILED)).toBeInTheDocument());
    expect(panelText()).not.toContain("Test Product");
    expect(panelText()).not.toContain(ONLY_LINKED);
    expect(footer().textContent).not.toContain("Checked at");
  });

  it("[B-12] a new selectionSeq while open is a new read: the skeleton, then that read's reply", async () => {
    await openPanel();
    const next = held(ok(makeExplainReply({ orderId: "ord-1", movements: [] })));
    answers = [next.answer];
    act(() => {
      useWorkbench.setState({ selectionSeq: 1 });
    });
    await waitFor(() => expect(screen.getByTestId("order-details-loading")).toBeInTheDocument());
    expect(panelText()).not.toContain("Test Product");
    next.release();
    await waitFor(() => expect(within(takenOut()).getByText(NOTHING_LINKED)).toBeInTheDocument());
    expect(client.getQueryCache().find({ queryKey: ["workbench-explain", "ord-1", 1] })).toBeDefined();
  });
});

// ===========================================================================
// FR3 (FD2-2): "Checked at" only after a KNOWN re-check
// ===========================================================================

describe("[FR3 FD2-2] 'Checked at' only after the order's re-check answered a known deduction", () => {
  const failedRecheck = (): Recheck => jest.fn(async (_orderId: string) => false);
  const FULL = ded({ state: "full", takenUnits: 2, elsewhereUnits: 2, owedUnits: 0 });

  it("a Done order whose re-check fails, with the movements in: no 'Checked at'", async () => {
    await openPanel(order({ deduction: FULL }), { recheck: failedRecheck() });
    expect(summaryText()).toBe(ALREADY_DONE);
    expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument();
    await waitFor(() => expect(checkAgain()).toBeEnabled());
    expect(footer().textContent).toBe("Check again");
  });

  it("a Done order whose re-check answers known: shown", async () => {
    await openPanel(order({ deduction: FULL }), { recheck: resolvedRecheck() });
    await waitFor(() => expect(footer().textContent).toContain("Checked at"));
    expect(footer().textContent).toBe(`Checked at ${hhmm(explainUpdatedAt())} (this device's clock)·Check again`);
  });

  it("an unrefused order whose re-check fails: no 'Checked at' (the summary already says it couldn't check)", async () => {
    await openPanel(order({ deduction: UNKNOWN_DEDUCTION("read-failed") }), { recheck: failedRecheck() });
    expect(screen.getByTestId("order-details-summary")).toHaveTextContent(READ_FAILED);
    expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument();
    await waitFor(() => expect(checkAgain()).toBeEnabled());
    expect(footer().textContent).not.toContain("Checked at");
  });

  it("the latest re-check decides: a known one shows it, a failed Check again hides it, a known one shows it again", async () => {
    const recheck = resolvedRecheck();
    const { user } = await openPanel(order(), { recheck });
    await waitFor(() => expect(footer().textContent).toContain("Checked at"));

    recheck.mockImplementationOnce(async () => false);
    await user.click(checkAgain());
    await waitFor(() => expect(recheck).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(checkAgain()).toBeEnabled());
    expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument();
    expect(footer().textContent).not.toContain("Checked at");

    await user.click(checkAgain());
    await waitFor(() => expect(recheck).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(footer().textContent).toContain("Checked at"));
  });

  it("only a `true` is a check: a re-check resolving anything else (against its contract) shows none", async () => {
    const recheck: Recheck = jest.fn(async (_orderId: string) => undefined as unknown as boolean);
    await openPanel(order(), { recheck });
    await waitFor(() => expect(checkAgain()).toBeEnabled());
    expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument();
    expect(footer().textContent).not.toContain("Checked at");
  });

  it("a re-check that rejects (against its contract): no 'Checked at'", async () => {
    const recheck: Recheck = jest.fn((_orderId: string) => Promise.reject(new Error("x")));
    await openPanel(order(), { recheck });
    await waitFor(() => expect(checkAgain()).toBeEnabled());
    expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument();
    expect(footer().textContent).not.toContain("Checked at");
  });

  it("without onRecheckOrderFacts: the movements, and no 'Checked at' (nothing checked the order)", async () => {
    const user = userEvent.setup();
    renderPanel(order(), null);
    await user.click(screen.getByRole("button", { name: "Details" }));
    await waitFor(() => expect(within(takenOut()).getByText("Test Product: 2 taken out")).toBeInTheDocument());
    expect(footer().textContent).toBe("Check again");
  });
});

// ===========================================================================
// THE GATING TABLE (spec §15.7; plan FV-1): every new panel string a field
// gates, the field that shows it, and the ways that field is off.
// ===========================================================================

type Case = () => Promise<unknown>;
type GatingRow = { text: string; field: string; shown: Case; hidden: Array<[string, Case]> };

const panelOver = (selected: SelectedExternalOrder): Case => () => openPanel(selected);
const panelReading = (answer: Answer): Case => () => {
  answers = [answer];
  return openPanel();
};
const lineOf = (skippedClass: NonNullable<SelectedExternalOrder["orderLines"]>[number]["skippedClass"]) =>
  order({ orderLines: [{ itemId: "x", name: "Item", quantity: 1, skippedClass }] });

const GATING: GatingRow[] = [
  // -- The Items summary (R2-1) --
  {
    text: READ_FAILED,
    field: "deduction.state === 'unknown' with reasons ∋ 'read-failed' (and no refusal)",
    shown: panelOver(order({ deduction: UNKNOWN_DEDUCTION("read-failed") })),
    hidden: [
      ["a match error", panelOver(order({ deduction: UNKNOWN_DEDUCTION("match-error") }))],
      ["a refusal first (cancelled)", panelOver(order({ status: "cancelled", nativeStatus: "cancelled", deduction: UNKNOWN_DEDUCTION("read-failed") }))],
      ["a known deduction", panelOver(order())],
    ],
  },
  {
    text: UNKNOWN_ACK,
    field: "deduction.state === 'unknown', reasons ∌ 'read-failed'",
    shown: panelOver(order({ deduction: UNKNOWN_DEDUCTION("match-error") })),
    hidden: [
      ["read-failed", panelOver(order({ deduction: UNKNOWN_DEDUCTION("read-failed") }))],
      ["no deduction", panelOver(order({ deduction: undefined }))],
    ],
  },
  {
    text: "3 still to pack",
    field: "deduction.state === 'none' and owedOf(deduction) > 0",
    shown: panelOver(order({ deduction: ded({ owedUnits: 3 }) })),
    hidden: [
      ["owed 0", panelOver(order({ deduction: ded({ owedUnits: 0 }) }))],
      ["owed null", panelOver(order({ deduction: ded({ owedUnits: null }) }))],
      ["owed absent (an S1 server)", panelOver(order({ deduction: { ...ded(), owedUnits: undefined } as unknown as OrderDeduction }))],
      ["no deduction", panelOver(order({ deduction: undefined }))],
      ["cancelled (a refusal first)", panelOver(order({ status: "cancelled", nativeStatus: "cancelled", deduction: ded({ owedUnits: 3 }) }))],
    ],
  },
  {
    text: " · 2 items not set up",
    field: "deduction.untrackedLines (k > 0) beside a positive owed figure on a 'none' deduction",
    shown: panelOver(order({ deduction: ded({ owedUnits: 3, untrackedLines: 2 }) })),
    hidden: [
      ["k = 0", panelOver(order({ deduction: ded({ owedUnits: 3, untrackedLines: 0 }) }))],
      ["owed 0 (rule 6 speaks instead)", panelOver(order({ deduction: ded({ owedUnits: 0, untrackedLines: 2 }) }))],
    ],
  },
  {
    text: NOTHING_COUNTABLE,
    field: "deduction.state === 'none', owedOf(deduction) === 0 and untrackedLines > 0",
    shown: panelOver(order({ deduction: ded({ owedUnits: 0, untrackedLines: 1 }) })),
    hidden: [
      ["owed 3", panelOver(order({ deduction: ded({ owedUnits: 3, untrackedLines: 1 }) }))],
      ["k = 0", panelOver(order({ deduction: ded({ owedUnits: 0, untrackedLines: 0 }) }))],
      ["owed null", panelOver(order({ deduction: ded({ owedUnits: null, untrackedLines: 1 }) }))],
      ["partly", panelOver(order({ deduction: ded({ state: "partly", reasons: ["untracked-lines"], owedUnits: 0, untrackedLines: 1, takenUnits: 1 }) }))],
    ],
  },
  // -- The item reasons (table N, FV-15) --
  {
    text: REASON_UNAVAILABLE,
    field: "orderLines[i].skippedClass === 'unavailable'",
    shown: panelOver(lineOf("unavailable")),
    hidden: [
      ["in the cart (null)", panelOver(lineOf(null))],
      ["out-of-stock", panelOver(lineOf("out-of-stock"))],
      ["no orderLines", panelOver(order({ orderLines: undefined }))],
    ],
  },
  {
    text: REASON_OUT_OF_STOCK,
    field: "orderLines[i].skippedClass === 'out-of-stock'",
    shown: panelOver(lineOf("out-of-stock")),
    hidden: [
      ["in the cart (null)", panelOver(lineOf(null))],
      ["bundle", panelOver(lineOf("bundle"))],
    ],
  },
  {
    text: REASON_BUNDLE,
    field: "orderLines[i].skippedClass === 'bundle'",
    shown: panelOver(lineOf("bundle")),
    hidden: [
      ["in the cart (null)", panelOver(lineOf(null))],
      ["unavailable", panelOver(lineOf("unavailable"))],
    ],
  },
  // -- The read's states (R2-4) --
  {
    text: NOT_AVAILABLE,
    field: "the explain read answered 404 with no JSON code",
    shown: panelReading(refused(404)),
    hidden: [
      ["404 NOT_FOUND", panelReading(refused(404, { code: "NOT_FOUND" }))],
      ["503", panelReading(refused(503, { code: "EXPLAIN_UNAVAILABLE" }))],
      ["a reply", panelReading(ok(makeExplainReply({ orderId: "ord-1" })))],
    ],
  },
  {
    text: ORDER_NOT_AVAILABLE,
    field: "the explain read answered 404 NOT_FOUND",
    shown: panelReading(refused(404, { code: "NOT_FOUND" })),
    hidden: [
      ["404 with no code", panelReading(refused(404))],
      ["a reply", panelReading(ok(makeExplainReply({ orderId: "ord-1" })))],
    ],
  },
  {
    text: LOAD_FAILED,
    field: "the explain read failed otherwise (503, 429, 400, 5xx, timeout, malformed), or answered for another order",
    shown: panelReading(refused(503, { code: "EXPLAIN_UNAVAILABLE" })),
    hidden: [
      ["a reply", panelReading(ok(makeExplainReply({ orderId: "ord-1" })))],
      ["404 with no code", panelReading(refused(404))],
      ["401", panelReading(refused(401, {}))],
    ],
  },
  {
    text: NOTHING_LINKED,
    field: "reply.movements.length === 0 and reply.truncated !== true",
    shown: panelReading(ok(makeExplainReply({ orderId: "ord-1", movements: [] }))),
    hidden: [
      ["a movement", panelReading(ok(makeExplainReply({ orderId: "ord-1" })))],
      ["truncated", panelReading(ok(makeTruncatedExplainReply({ orderId: "ord-1" })))],
      ["a failed read", panelReading(refused(503, {}))],
    ],
  },
  {
    text: ONLY_LINKED,
    field: "a reply with movements, or with none, and reply.truncated !== true (FV-13)",
    shown: panelReading(ok(makeExplainReply({ orderId: "ord-1" }))),
    hidden: [
      ["truncated", panelReading(ok(makeTruncatedExplainReply({ orderId: "ord-1" })))],
      ["a failed read", panelReading(refused(503, {}))],
      ["a 404", panelReading(refused(404))],
    ],
  },
  {
    text: TOO_MANY,
    field: "reply.truncated === true",
    shown: panelReading(ok(makeTruncatedExplainReply({ orderId: "ord-1" }))),
    hidden: [
      ["truncated false, no movements", panelReading(ok(makeExplainReply({ orderId: "ord-1", movements: [] })))],
      ["truncated absent", panelReading(ok({ ...makeExplainReply({ orderId: "ord-1", movements: [] }), truncated: undefined } as unknown as ExplainReply))],
    ],
  },
  {
    text: "name not recorded",
    field: "movement.movedBy === null, or its username blank after trimming (FR2 FD1-3, the client's belt)",
    shown: panelReading(ok(makeExplainReply({ orderId: "ord-1", movements: [makeExplainMovement({ movedBy: null })] }))),
    hidden: [["a username", panelReading(ok(makeExplainReply({ orderId: "ord-1", movements: [makeExplainMovement({ movedBy: { username: "kris" } })] })))]],
  },
  {
    text: DERIVED,
    field: "movement.pathSource === 'derived' and its path is not unknown",
    shown: panelReading(ok(makeExplainReply({ orderId: "ord-1", movements: [makeExplainMovement({ pathSource: "derived" })] }))),
    hidden: [
      ["recorded", panelReading(ok(makeExplainReply({ orderId: "ord-1", movements: [makeExplainMovement({ pathSource: "recorded" })] })))],
      ["unknown, derived", panelReading(ok(makeExplainReply({ orderId: "ord-1", movements: [makeExplainMovement({ path: "unknown", pathSource: "derived" })] })))],
    ],
  },
];

describe("[FV-1, spec §15.7] the gating table: each string shows only under its field", () => {
  it("names a field for every string, and at least one way for it to be off", () => {
    for (const row of GATING) {
      expect(row.field.length).toBeGreaterThan(0);
      expect(row.hidden.length).toBeGreaterThan(0);
    }
  });

  describe.each(GATING.map((row) => [row.text, row] as const))("%s", (_text, row) => {
    it(`shown: ${row.field}`, async () => {
      await row.shown();
      expect(panelText()).toContain(row.text);
    });
    it.each(row.hidden)("hidden: %s", async (_label, hidden) => {
      await hidden();
      expect(panelText()).not.toContain(row.text);
    });
  });
});

// ===========================================================================
// Undo fulfilment M3 (plan 2026-12-07-undo-fulfilment REV 1.4, U-7 as amended
// by UF-G1R-3 + UF-OCR-3): the footer's "Undo fulfilment…", beside Check
// again. It shows only over a loaded, untruncated explain reply for THIS order
// that lists a `fulfil` movement (no new read decides it), and only when the
// host wired the rebuild; it opens the shared dialog with `host="workbench"`
// and this order's id; a DONE undo, and only a done one, hands the order's id
// to `onUndoFulfilmentDone`. The real dialog and hooks over the fetch stub.
// ===========================================================================

const UNDO_BUTTON = "Undo fulfilment…";
const UNDO_READ_URL = "/api/orders/ord-1/undo-fulfilment";
const UNFULFILL_URL = "/api/orders/ord-1/unfulfill";

function undoReply(over: Partial<UndoFulfilmentReply> = {}): UndoFulfilmentReply {
  return {
    scope: "ok",
    generatedAt: "2026-12-07T10:00:00.000Z",
    orderId: "ord-1",
    orderNumber: "9001",
    storeName: "Test Store",
    cancelled: false,
    lines: [
      {
        itemId: "l-1",
        lineName: "Widget 10mg",
        productId: 501,
        productName: "Widget 10mg",
        components: null,
        locationId: 1,
        locationName: "Main",
        maxUnits: 3,
        isBundle: false,
      },
    ],
    refused: [],
    manualLeg: { units: 0 },
    ...over,
  };
}

const FULFIL = makeExplainMovement({ batchId: "b-fulfil", path: "fulfil" });
const RESTORED_ALL = { success: true, restored: [{ itemId: "l-1", productId: 501, quantity: 3, locationId: 1 }], skipped: [], ledgerChecked: true };

describe("[M3, U-7] Undo fulfilment… in the Order details footer", () => {
  type Done = jest.Mock<Promise<void>, [string]>;
  let undoReadAnswer: Answer;
  let postAnswer: Answer;
  let meta: HTMLMetaElement;

  const undoReads = () => fetchMock.mock.calls.filter(([u, init]) => String(u) === UNDO_READ_URL && !(init as RequestInit | undefined)?.method);
  const posts = () => fetchMock.mock.calls.filter(([u, init]) => String(u) === UNFULFILL_URL && (init as RequestInit | undefined)?.method === "POST");
  const undoButton = () => within(footer()).queryByRole("button", { name: UNDO_BUTTON });
  const undoDialog = () => screen.getByRole("dialog", { name: /^Undo fulfilment/ });

  beforeEach(() => {
    // The dialog's CSRF token, as the page's meta tag gives it (`useCSRF`).
    meta = document.createElement("meta");
    meta.name = "csrf-token";
    meta.content = "tok-1";
    document.head.appendChild(meta);
    undoReadAnswer = ok(undoReply());
    postAnswer = ok(RESTORED_ALL);
    answers = [ok(makeExplainReply({ orderId: "ord-1", movements: [FULFIL] }))];
    fetchMock = jest.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) === UNDO_READ_URL) return undoReadAnswer();
      if (String(url) === UNFULFILL_URL && init?.method === "POST") return postAnswer();
      return (answers.length > 1 ? answers.shift()! : answers[0])();
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    meta.remove();
  });

  /** Renders the panel with the host's rebuild (or without it: `done: null`), opens it, and (by default) waits for the read. */
  async function openUndoPanel(
    selected: SelectedExternalOrder = order(),
    {
      done = jest.fn(async (_orderId: string) => undefined) as Done | null,
      settle = true,
      recheck = resolvedRecheck(),
    }: { done?: Done | null; settle?: boolean; recheck?: Recheck } = {}
  ) {
    const user = userEvent.setup();
    const view = render(
      <QueryClientProvider client={client}>
        <OrderDetails
          order={selected}
          onRecheckOrderFacts={recheck}
          {...(done ? { onUndoFulfilmentDone: done } : {})}
        />
      </QueryClientProvider>
    );
    await user.click(screen.getByRole("button", { name: "Details" }));
    if (settle) await waitFor(() => expect(screen.queryByTestId("order-details-loading")).toBeNull());
    return { user, done, recheck, view };
  }

  /** Opens the panel over a fulfil movement, then the dialog, and waits for the undo read. */
  async function openUndoDialog(done?: Done, recheck?: Recheck) {
    const opened = await openUndoPanel(order(), { ...(done ? { done } : {}), ...(recheck ? { recheck } : {}) });
    await opened.user.click(undoButton()!);
    await waitFor(() => expect(within(undoDialog()).queryByTestId("undo-fulfilment-loading")).toBeNull());
    return opened;
  }

  describe("shown", () => {
    it("a loaded reply listing a fulfil movement: 'Undo fulfilment…' after Check again in the footer, outline and 44 px like it", async () => {
      await openUndoPanel();
      const button = undoButton();
      expect(button).not.toBeNull();
      expect(button).toHaveClass("min-h-[44px]");
      // The same variant and size as Check again (outline, sm), so the same classes.
      expect(button!.className).toBe(checkAgain().className);
      expect(within(footer()).getAllByRole("button").map((b) => b.textContent)).toEqual(["Check again", UNDO_BUTTON]);
      // Showing it reads nothing new: only the panel's explain read.
      expect(undoReads()).toHaveLength(0);
      expect(explainCalls()).toHaveLength(1);
    });

    it("a fulfil movement among others, recorded or worked out from the log", async () => {
      answers = [
        ok(
          makeExplainReply({
            orderId: "ord-1",
            movements: [
              makeExplainMovement({ batchId: "b-1", path: "cart" }),
              makeExplainMovement({ batchId: "b-2", path: "fulfil", pathSource: "derived" }),
              makeExplainMovement({ batchId: "b-3", path: "put-back" }),
            ],
          })
        ),
      ];
      await openUndoPanel();
      expect(undoButton()).not.toBeNull();
    });

    it("a refetch (Check again) keeps it while the list stays on screen", async () => {
      const { user } = await openUndoPanel();
      const next = held(ok(makeExplainReply({ orderId: "ord-1", movements: [FULFIL] })));
      answers = [next.answer];
      await user.click(checkAgain());
      expect(within(takenOut()).getByTestId("order-details-movements")).toBeInTheDocument();
      expect(undoButton()).not.toBeNull();
      next.release();
      await waitFor(() => expect(checkAgain()).toBeEnabled());
      expect(undoButton()).not.toBeNull();
    });
  });

  describe("hidden", () => {
    it("while the explain read is loading", async () => {
      const first = held(ok(makeExplainReply({ orderId: "ord-1", movements: [FULFIL] })));
      answers = [first.answer];
      await openUndoPanel(order(), { settle: false });
      expect(screen.getByTestId("order-details-loading")).toBeInTheDocument();
      expect(undoButton()).toBeNull();
      first.release();
      await waitFor(() => expect(undoButton()).not.toBeNull());
    });

    it.each<[string, Answer]>([
      ["a 503", refused(503, { code: "EXPLAIN_UNAVAILABLE" })],
      ["a 404 with no code (no explain route)", refused(404)],
      ["a 404 NOT_FOUND", refused(404, { code: "NOT_FOUND" })],
      ["a 401 (session ended)", refused(401, {})],
      ["a 200 that is not an explain reply", ok({ scope: "ok", movements: "nope" })],
    ])("when the read failed: %s", async (_label, answer) => {
      answers = [answer];
      await openUndoPanel();
      expect(undoButton()).toBeNull();
    });

    it("when the reply is truncated (too many movements: explain cannot say what was taken out)", async () => {
      answers = [ok({ ...makeTruncatedExplainReply({ orderId: "ord-1" }), movements: [FULFIL] })];
      await openUndoPanel();
      expect(panelText()).toContain(TOO_MANY);
      expect(undoButton()).toBeNull();
    });

    it.each<[string]>([["cart"], ["admin-linked"], ["adjust"], ["put-back"], ["unknown"], ["teleport"]])(
      "with no fulfil movement: only '%s'",
      async (pathName) => {
        answers = [ok(makeExplainReply({ orderId: "ord-1", movements: [makeExplainMovement({ path: pathName as ExplainMovement["path"] })] }))];
        await openUndoPanel();
        expect(within(takenOut()).getByTestId("order-details-movements")).toBeInTheDocument();
        expect(undoButton()).toBeNull();
      }
    );

    it("with no movements at all", async () => {
      answers = [ok(makeExplainReply({ orderId: "ord-1", movements: [] }))];
      await openUndoPanel();
      expect(undoButton()).toBeNull();
    });

    it("[R2-3] when the reply is ANOTHER order's, even with a fulfil movement", async () => {
      answers = [ok(makeExplainReply({ orderId: "ord-2", movements: [FULFIL] }))];
      await openUndoPanel();
      expect(undoButton()).toBeNull();
    });

    it("when a refetch fails (FV-5 (b)): the failure replaces the list, and the button goes with it", async () => {
      const { user } = await openUndoPanel();
      expect(undoButton()).not.toBeNull();
      answers = [refused(503, { code: "EXPLAIN_UNAVAILABLE" })];
      await user.click(checkAgain());
      await waitFor(() => expect(within(takenOut()).getByText(LOAD_FAILED)).toBeInTheDocument());
      expect(undoButton()).toBeNull();
    });

    it("when the host wired no rebuild (no onUndoFulfilmentDone): nothing would rebuild the cart", async () => {
      await openUndoPanel(order(), { done: null });
      expect(within(takenOut()).getByTestId("order-details-movements")).toBeInTheDocument();
      expect(undoButton()).toBeNull();
      expect(footer().textContent).not.toContain(UNDO_BUTTON);
    });
  });

  describe("what it opens", () => {
    it("the shared dialog for THIS order: its own read of the order, the title with the number; nothing sent, nothing rebuilt", async () => {
      const { done } = await openUndoDialog();
      expect(undoReads()).toHaveLength(1);
      // The title, then the store's badge (the dialog's own header).
      expect(within(undoDialog()).getByRole("heading", { name: /^Undo fulfilment — #9001\b/ })).toBeInTheDocument();
      expect(within(undoDialog()).getByText("Widget 10mg — 3 back to Main")).toBeInTheDocument();
      expect(posts()).toHaveLength(0);
      expect(done).not.toHaveBeenCalled();
    });

    it("[host='workbench'] Confirm sends ONE ledger-checked POST with the workbench's notes; a DONE undo hands the order's id to the rebuild, once", async () => {
      const done: Done = jest.fn(async (_orderId: string) => undefined);
      await openUndoDialog(done);
      fireEvent.click(within(undoDialog()).getByRole("button", { name: "Put back 3 units" }));
      await waitFor(() => expect(screen.getByTestId("undo-fulfilment-result")).toHaveTextContent("Put back 3 units."));
      expect(posts()).toHaveLength(1);
      const body = JSON.parse(String((posts()[0][1] as RequestInit).body));
      expect(body).toEqual({
        items: [{ itemId: "l-1", productId: 501, quantity: 3, locationId: 1, expectedUnits: 3 }],
        notes: "Undone from the workbench",
        expect: "ledger",
      });
      expect(done).toHaveBeenCalledTimes(1);
      expect(done).toHaveBeenCalledWith("ord-1");
    });

    it.each<[string, Answer]>([
      ["a ledger mismatch (409)", refused(409, { error: "changed", code: "UNDO_LEDGER_MISMATCH" })],
      ["a cancelled order (400)", refused(400, { error: "cancelled", code: "ORDER_CANCELLED" })],
      ["a 500 (couldn't tell)", refused(500, {})],
    ])("an undo that is not done never rebuilds: %s", async (_label, answer) => {
      const done: Done = jest.fn(async (_orderId: string) => undefined);
      postAnswer = answer;
      await openUndoDialog(done);
      fireEvent.click(within(undoDialog()).getByRole("button", { name: "Put back 3 units" }));
      await waitFor(() => expect(screen.getByTestId("undo-fulfilment-result")).toBeInTheDocument());
      expect(posts()).toHaveLength(1);
      expect(done).not.toHaveBeenCalled();
    });

    it("an undo that is not done never rebuilds: a 429 (no result is latched: FR3-3; it is said above the rows)", async () => {
      const done: Done = jest.fn(async (_orderId: string) => undefined);
      postAnswer = refused(429, {});
      await openUndoDialog(done);
      fireEvent.click(within(undoDialog()).getByRole("button", { name: "Put back 3 units" }));
      expect(await within(undoDialog()).findByText("Too many requests. Wait a moment and try again.")).toBeInTheDocument();
      expect(screen.queryByTestId("undo-fulfilment-result")).toBeNull();
      expect(posts()).toHaveLength(1);
      expect(done).not.toHaveBeenCalled();
    });

    it("a rebuild while it is open (a new selection: the explain read loads again, the button goes) keeps the dialog and its result", async () => {
      const done: Done = jest.fn(async (_orderId: string) => {
        // The page's rebuild is a new selection of the same order.
        act(() => {
          useWorkbench.setState((s) => ({ selectionSeq: s.selectionSeq + 1 }));
        });
      });
      const next = held(ok(makeExplainReply({ orderId: "ord-1", movements: [FULFIL] })));
      await openUndoDialog(done);
      const seq = useWorkbench.getState().selectionSeq;
      answers = [next.answer];
      fireEvent.click(within(undoDialog()).getByRole("button", { name: "Put back 3 units" }));
      await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
      // The new selection's explain read is out (and held): the panel shows its skeleton behind the dialog.
      await waitFor(() => expect(client.getQueryCache().find({ queryKey: ["workbench-explain", "ord-1", seq + 1] })).toBeDefined());
      expect(screen.getByTestId("order-details-loading")).toBeInTheDocument();
      // (The panel sits under the modal, aria-hidden, so its footer is read by text.)
      expect(footer().textContent).not.toContain(UNDO_BUTTON);
      expect(screen.getByTestId("undo-fulfilment-result")).toHaveTextContent("Put back 3 units.");
      expect(undoDialog()).toBeInTheDocument();
      next.release();
      await waitFor(() => expect(screen.queryByTestId("order-details-loading")).toBeNull());
      expect(footer().textContent).toContain(UNDO_BUTTON);
      expect(screen.getByTestId("undo-fulfilment-result")).toHaveTextContent("Put back 3 units.");
    });
  });

  // -------------------------------------------------------------------------
  // FR3-8 (UF-UCR-9): the host hears more than `done`. An `unknown` outcome
  // or a ledger-mismatch refusal re-checks the order (the page's
  // `recheckOrderFacts`, through the panel's own re-check) while it is still
  // the selected one; a `done` goes the rebuild's way only.
  // -------------------------------------------------------------------------
  describe("[FR3-8] onSettled: what re-checks the order", () => {
    beforeEach(() => {
      act(() => {
        useWorkbench.setState({ selectedExternalOrder: order() });
      });
    });
    afterEach(() => {
      act(() => {
        useWorkbench.setState({ selectedExternalOrder: null });
      });
    });

    /** Opens the dialog, confirms, waits for the result; the re-check's calls since the panel opened. */
    async function settleWith(answer: Answer) {
      const recheck = resolvedRecheck();
      const done: Done = jest.fn(async (_orderId: string) => undefined);
      postAnswer = answer;
      await openUndoDialog(done, recheck);
      // Opening the panel re-checked once (R2-2).
      expect(recheck).toHaveBeenCalledTimes(1);
      fireEvent.click(within(undoDialog()).getByRole("button", { name: "Put back 3 units" }));
      await waitFor(() => expect(screen.getByTestId("undo-fulfilment-result")).toBeInTheDocument());
      await act(async () => {});
      return { recheck, done };
    }

    it("unknown (a 500): the order is re-checked, once, by its id; nothing rebuilt", async () => {
      const { recheck, done } = await settleWith(refused(500, {}));
      expect(recheck).toHaveBeenCalledTimes(2);
      expect(recheck).toHaveBeenLastCalledWith("ord-1");
      expect(done).not.toHaveBeenCalled();
    });

    it("a ledger mismatch (409 UNDO_LEDGER_MISMATCH): the order is re-checked, once, by its id", async () => {
      const { recheck, done } = await settleWith(refused(409, { error: "changed", code: "UNDO_LEDGER_MISMATCH" }));
      expect(recheck).toHaveBeenCalledTimes(2);
      expect(recheck).toHaveBeenLastCalledWith("ord-1");
      expect(done).not.toHaveBeenCalled();
    });

    it("done: the rebuild's path only — no re-check", async () => {
      const { recheck, done } = await settleWith(ok(RESTORED_ALL));
      expect(done).toHaveBeenCalledTimes(1);
      expect(recheck).toHaveBeenCalledTimes(1);
    });

    it.each<[string, Answer]>([
      ["another refusal (400 ORDER_CANCELLED)", refused(400, { error: "cancelled", code: "ORDER_CANCELLED" })],
      ["a session that ended (401)", refused(401, {})],
    ])("%s: no re-check", async (_label, answer) => {
      const { recheck } = await settleWith(answer);
      expect(recheck).toHaveBeenCalledTimes(1);
    });

    it("unknown, but the order is no longer the selected one: no re-check", async () => {
      const recheck = resolvedRecheck();
      postAnswer = refused(500, {});
      await openUndoDialog(undefined, recheck);
      act(() => {
        useWorkbench.setState({ selectedExternalOrder: order({ id: "ord-2" }) });
      });
      fireEvent.click(within(undoDialog()).getByRole("button", { name: "Put back 3 units" }));
      await waitFor(() => expect(screen.getByTestId("undo-fulfilment-result")).toBeInTheDocument());
      await act(async () => {});
      expect(recheck).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // FR3-10 (UF-UOC-4): when the dialog closes, focus goes back to its opener
  // (the footer's "Undo fulfilment…"), or to the panel when the opener is gone.
  // -------------------------------------------------------------------------
  describe("[FR3-10] focus returns to the opener", () => {
    const closeUndo = (name: "Cancel" | "Close") =>
      fireEvent.click(within(within(undoDialog()).getByTestId("undo-fulfilment-footer")).getByRole("button", { name }));

    it("closing the dialog puts focus back on the panel's Undo fulfilment…", async () => {
      await openUndoDialog();
      const opener = within(footer()).getByRole("button", { name: UNDO_BUTTON, hidden: true });
      expect(opener).not.toHaveFocus();
      closeUndo("Cancel");
      await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Undo fulfilment/ })).toBeNull());
      await waitFor(() => expect(opener).toHaveFocus());
    });

    it("when the opener is gone (a rebuild reloads the list it sits under), focus goes to the panel", async () => {
      const done: Done = jest.fn(async (_orderId: string) => {
        act(() => {
          useWorkbench.setState((s) => ({ selectionSeq: s.selectionSeq + 1 }));
        });
      });
      const next = held(ok(makeExplainReply({ orderId: "ord-1", movements: [FULFIL] })));
      await openUndoDialog(done);
      answers = [next.answer];
      fireEvent.click(within(undoDialog()).getByRole("button", { name: "Put back 3 units" }));
      await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(footer().textContent).not.toContain(UNDO_BUTTON));
      closeUndo("Close");
      await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Undo fulfilment/ })).toBeNull());
      await waitFor(() => expect(screen.getByRole("dialog")).toHaveFocus());
      next.release();
    });
  });
});
