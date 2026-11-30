/** @jest-environment jsdom */
//
// Facelift F3 S1R-a (spec §15.1 to §15.5; plan A4, F6, F8, REV 2.1 FV-2) —
// THE TO PACK STRUCTURE Kris approved, pinned on the real list:
//
//   - the strip: "Why is this here?" on Partly done and Couldn't check rows
//     only; a SIBLING button after the row's, never nested; 44 px,
//     `aria-expanded`/`aria-controls`; it expands to the fold's definition
//     (plus a partly row's line); its open state is per order id, survives a
//     poll, and is pruned when the row leaves the reply; it makes no read;
//   - one tap opens any row;
//   - the pills: at most ONE per list row, "Couldn't check" > "N items not set
//     up", and never "Already taken out" on a list row;
//   - the status words, by list;
//   - Find any order: one answer word per row;
//   - the open-order banner's one pill;
//   - skew (b): an S1 server's reply renders, with no error state.
//
// The queue hooks are mocked at the module edge, as in
// workbench-to-pack-list.test.tsx; every reply comes from the shared builder.

import * as React from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { QueueAllReply, QueueListReply, QueueRow } from "@/types/workbench-queue";
import type { SelectedExternalOrder } from "@/types/workbench";
import type { OrderDeduction } from "@/lib/reconciliation/order-deduction-state";
import { QUEUE_DEFINITIONS } from "@/lib/workbench/to-pack-copy";
import {
  FIXTURE_DEFINITIONS,
  makeQueueAllReply,
  makeQueueAllRow,
  makeQueueDeduction,
  makeQueueListReply,
  makeQueueRow,
  makeS1ListReply,
} from "../../fixtures/workbench-queue";

// ---------------------------------------------------------------------------
// The queue hooks, as typed states per view (the list suite's harness)
// ---------------------------------------------------------------------------

type ReadFlags = {
  isLoading: boolean;
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  fetchStatus: "fetching" | "paused" | "idle";
  sessionEnded: boolean;
  refetch: jest.Mock;
};
type ListState = ReadFlags & { data: QueueListReply | undefined };
type AllState = ReadFlags & {
  data: { pages: QueueAllReply[]; pageParams: unknown[] } | undefined;
  fetchNextPage: jest.Mock;
  hasNextPage: boolean;
};

const flagsOf = (over: Partial<ReadFlags> & { data?: unknown }): ReadFlags => ({
  isLoading: false,
  isPending: over.data === undefined && !over.isError,
  isError: false,
  isFetching: false,
  fetchStatus: over.isFetching ? "fetching" : "idle",
  sessionEnded: false,
  refetch: jest.fn(),
  ...over,
});
const listState = (over: Partial<ListState> = {}): ListState => ({ data: undefined, ...flagsOf(over), ...over });
const allStateOf = (over: Partial<AllState> = {}): AllState => ({
  data: undefined,
  fetchNextPage: jest.fn(),
  hasNextPage: false,
  ...flagsOf(over),
  ...over,
});
const pagesOf = (...pages: QueueAllReply[]) => ({ pages, pageParams: pages.map((_, i) => (i === 0 ? null : `c${i}`)) });

let queues: { "to-pack": ListState; older: ListState };
let allQueue: AllState;
let queueCalls: Array<{ view: string; enabled: boolean }>;
let allCalls: Array<{ search: string; enabled: boolean }>;

jest.mock("@/hooks/use-workbench-queue", () => ({
  SESSION_ENDED_SENTENCE: jest.requireActual("@/hooks/use-workbench-queue").SESSION_ENDED_SENTENCE,
  useWorkbenchQueue: ({ view, enabled }: { view: "to-pack" | "older"; enabled: boolean }) => {
    queueCalls.push({ view, enabled });
    return enabled ? queues[view] : listState();
  },
  useWorkbenchQueueAll: ({ search, enabled }: { search: string; enabled: boolean }) => {
    allCalls.push({ search, enabled });
    return enabled ? allQueue : allStateOf();
  },
}));

import { ToPackList } from "@/components/workbench/to-pack-list";

// ---------------------------------------------------------------------------
// Harness and rows
// ---------------------------------------------------------------------------

type Props = React.ComponentProps<typeof ToPackList>;

function renderList(over: Partial<Props> = {}) {
  const props: Props = {
    selectedOrder: null,
    onClear: jest.fn(),
    onOrderSelected: jest.fn(),
    opening: null,
    openError: null,
    onRetryOpen: jest.fn(),
    noLocation: false,
    locationList: { isLoading: false, loadFailed: false, count: 2 },
    stockLoading: false,
    stockFailed: false,
    onRetryStock: jest.fn(),
    ...over,
  };
  const view = render(<ToPackList {...props} />);
  return { ...props, rerender: (next: Partial<Props>) => view.rerender(<ToPackList {...props} {...next} />) };
}

const orderRow = (n: string) => screen.getByRole("button", { name: new RegExp(`^#${n}`) });
const stripOf = (n: string) => {
  const row = orderRow(n);
  const next = row.nextElementSibling;
  return next instanceof HTMLButtonElement && next.textContent === "Why is this here?" ? next : null;
};
const pillsIn = (row: HTMLElement) => within(row).queryAllByTestId("to-pack-row-pill");
const allRowButtons = () => screen.getAllByRole("button", { name: /^#/, hidden: true });

const TO_PACK = makeQueueRow({ id: "t-1", orderNumber: "1001" });
const PARTLY = makeQueueRow({
  id: "p-1",
  orderNumber: "2001",
  bucket: "partly",
  deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 5, takenUnits: 2, owedUnits: 3 }),
});
const UNKNOWN = makeQueueRow({
  id: "u-1",
  orderNumber: "3001",
  bucket: "unknown",
  deduction: makeQueueDeduction({
    state: "unknown",
    reasons: ["match-error"],
    orderedUnits: 4,
    takenUnits: null,
    owedUnits: null,
    elsewhereUnits: null,
    untrackedLines: 2,
  }),
});

function listWith(orders: QueueRow[], counts?: QueueListReply["counts"]) {
  queues["to-pack"] = listState({ data: makeQueueListReply({ orders, ...(counts !== undefined ? { counts } : {}) }) });
}

beforeEach(() => {
  queues = { "to-pack": listState({ data: makeQueueListReply({ orders: [TO_PACK, PARTLY, UNKNOWN] }) }), older: listState() };
  allQueue = allStateOf();
  queueCalls = [];
  allCalls = [];
});

/** Opens a fold by its label's start ("Partly done", "Couldn't check", "Older than a week"). */
async function openFold(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(screen.getByRole("button", { name: new RegExp(`^${label} \\(`) }));
}

// ===========================================================================
// The strip
// ===========================================================================

describe("F3 S1R-a (A4, F8) — the strip: 'Why is this here?'", () => {
  it("on Partly done and Couldn't check rows only; never on To pack, Older or Find any order rows", async () => {
    const user = userEvent.setup();
    queues.older = listState({ data: makeQueueListReply({ orders: [makeQueueRow({ id: "o-1", orderNumber: "4001" })] }) });
    renderList();
    await openFold(user, "Couldn't check");
    await openFold(user, "Partly done");
    await openFold(user, "Older than a week");
    expect(stripOf("2001")).not.toBeNull();
    expect(stripOf("3001")).not.toBeNull();
    expect(stripOf("1001")).toBeNull();
    expect(stripOf("4001")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Why is this here?" })).toHaveLength(2);
  });

  it("is a SIBLING of the row's button, right after it, never nested; 44 px; aria-expanded and aria-controls", async () => {
    const user = userEvent.setup();
    renderList();
    await openFold(user, "Partly done");
    const row = orderRow("2001");
    const strip = stripOf("2001")!;
    expect(row.nextElementSibling).toBe(strip);
    expect(row).not.toContainElement(strip);
    expect(strip.parentElement!.closest("button")).toBeNull();
    expect(strip).toHaveAttribute("type", "button");
    expect(strip).toHaveClass("min-h-[44px]");
    expect(strip).toHaveAttribute("aria-expanded", "false");
    const region = document.getElementById(strip.getAttribute("aria-controls")!)!;
    expect(region).not.toBeNull();
    expect(region).not.toBeVisible();
  });

  it("a partly row's strip expands to the Partly done definition plus the row's line; and closes again", async () => {
    const user = userEvent.setup();
    renderList();
    await openFold(user, "Partly done");
    const strip = stripOf("2001")!;
    const region = document.getElementById(strip.getAttribute("aria-controls")!)!;
    await user.click(strip);
    expect(strip).toHaveAttribute("aria-expanded", "true");
    expect(region).toBeVisible();
    expect(region).toHaveTextContent(FIXTURE_DEFINITIONS.partly);
    expect(region).toHaveTextContent("Some taken out · 3 still to pack");
    await user.click(strip);
    expect(strip).toHaveAttribute("aria-expanded", "false");
    expect(region).not.toBeVisible();
  });

  it("a Couldn't check row's strip expands to the Couldn't check definition only (no row line)", async () => {
    const user = userEvent.setup();
    renderList();
    await openFold(user, "Couldn't check");
    const strip = stripOf("3001")!;
    await user.click(strip);
    const region = document.getElementById(strip.getAttribute("aria-controls")!)!;
    expect(region.textContent).toBe(FIXTURE_DEFINITIONS.unknown);
  });

  it("one tap opens the row; the strip never opens it, and the row never toggles the strip", async () => {
    const user = userEvent.setup();
    const { onOrderSelected } = renderList();
    await openFold(user, "Partly done");
    await user.click(stripOf("2001")!);
    expect(onOrderSelected).not.toHaveBeenCalled();
    await user.click(orderRow("2001"));
    expect(onOrderSelected).toHaveBeenCalledTimes(1);
    expect(onOrderSelected).toHaveBeenCalledWith("p-1", "2001");
    expect(stripOf("2001")).toHaveAttribute("aria-expanded", "true");
  });

  it("the order: the row's button, then the strip, then the open error", async () => {
    const user = userEvent.setup();
    renderList({ openError: { orderId: "p-1", orderNumber: "2001", message: "Couldn't open #2001" } });
    await openFold(user, "Partly done");
    const row = orderRow("2001");
    const strip = stripOf("2001")!;
    const alert = screen.getByRole("alert");
    expect(row.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(strip.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(strip).not.toContainElement(alert);
  });

  it("makes no read: toggling it enables nothing new", async () => {
    const user = userEvent.setup();
    renderList();
    await openFold(user, "Partly done");
    const enabledBefore = new Set(queueCalls.filter((c) => c.enabled).map((c) => c.view));
    await user.click(stripOf("2001")!);
    await user.click(stripOf("2001")!);
    expect(new Set(queueCalls.filter((c) => c.enabled).map((c) => c.view))).toEqual(enabledBefore);
    expect(allCalls.every((c) => !c.enabled)).toBe(true);
  });

  it("its open state is per order id: it survives a poll (a new reply, the same ids), and is pruned when the row leaves", async () => {
    const user = userEvent.setup();
    const { rerender } = renderList();
    await openFold(user, "Partly done");
    await user.click(stripOf("2001")!);

    // A poll: a NEW reply object holding the same order.
    listWith([TO_PACK, { ...PARTLY }, UNKNOWN]);
    rerender({});
    expect(stripOf("2001")).toHaveAttribute("aria-expanded", "true");

    // The row leaves the reply...
    listWith([TO_PACK, UNKNOWN]);
    rerender({});
    expect(screen.queryByRole("button", { name: /^#2001/ })).toBeNull();
    // ...and comes back: its strip starts closed again.
    listWith([TO_PACK, { ...PARTLY }, UNKNOWN]);
    rerender({});
    expect(stripOf("2001")).toHaveAttribute("aria-expanded", "false");
  });
});

// ===========================================================================
// The pills
// ===========================================================================

describe("F3 S1R-a (A4, F8) — at most ONE pill per list row, and never 'Already taken out'", () => {
  const ROWS: QueueRow[] = [
    // To pack: none, one item not set up, elsewhere units (never a pill).
    makeQueueRow({ id: "a", orderNumber: "A1" }),
    makeQueueRow({ id: "b", orderNumber: "B1", deduction: makeQueueDeduction({ untrackedLines: 1 }) }),
    makeQueueRow({ id: "c", orderNumber: "C1", deduction: makeQueueDeduction({ elsewhereUnits: 3, untrackedLines: 2 }) }),
    // Partly: owed + untracked (the line names them: no pill), owed + elsewhere.
    makeQueueRow({
      id: "d",
      orderNumber: "D1",
      bucket: "partly",
      deduction: makeQueueDeduction({ state: "partly", reasons: ["owed", "untracked-lines"], takenUnits: 1, owedUnits: 1, untrackedLines: 2 }),
    }),
    makeQueueRow({
      id: "e",
      orderNumber: "E1",
      bucket: "partly",
      deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], takenUnits: 1, owedUnits: 1, elsewhereUnits: 4 }),
    }),
    // Unknown with untracked lines: Couldn't check wins.
    UNKNOWN,
  ];

  beforeEach(() => listWith(ROWS));

  it("every row, every fold: zero or one pill, and no list row says 'already taken out'", async () => {
    const user = userEvent.setup();
    renderList();
    await openFold(user, "Couldn't check");
    await openFold(user, "Partly done");
    for (const row of allRowButtons()) {
      expect(pillsIn(row).length).toBeLessThanOrEqual(1);
      expect(row).not.toHaveTextContent(/already taken out/i);
    }
  });

  it("the pill each row gets", async () => {
    const user = userEvent.setup();
    renderList();
    await openFold(user, "Couldn't check");
    await openFold(user, "Partly done");
    const pill = (n: string) => pillsIn(orderRow(n)).map((el) => el.textContent);
    expect(pill("A1")).toEqual([]);
    expect(pill("B1")).toEqual(["1 item not set up"]);
    expect(pill("C1")).toEqual(["2 items not set up"]);
    // The line already names them: one fact, said once.
    expect(pill("D1")).toEqual([]);
    expect(orderRow("D1")).toHaveTextContent("Some taken out · 1 still to pack · 2 items not set up");
    expect(pill("E1")).toEqual([]);
    // Couldn't check > N items not set up.
    expect(pill("3001")).toEqual(["Couldn't check"]);
    expect(orderRow("3001")).not.toHaveTextContent("not set up");
  });

  it("Find any order: no 'Couldn't check' pill (the answer word says it), and never 'already taken out'", async () => {
    const user = userEvent.setup();
    allQueue = allStateOf({
      data: pagesOf(
        makeQueueAllReply({
          orders: [
            makeQueueAllRow({ id: "x", orderNumber: "X1", bucket: "unknown", deductionWord: "unknown", deduction: UNKNOWN.deduction }),
            makeQueueAllRow({
              id: "y",
              orderNumber: "Y1",
              bucket: "partly",
              deductionWord: "partly",
              deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], takenUnits: 1, owedUnits: 1, elsewhereUnits: 2 }),
            }),
          ],
        })
      ),
    });
    renderList();
    await user.click(screen.getByRole("button", { name: "Find any order" }));
    expect(pillsIn(orderRow("X1")).map((el) => el.textContent)).toEqual(["2 items not set up"]);
    expect(orderRow("X1")).toHaveTextContent("Couldn't check");
    expect(pillsIn(orderRow("Y1"))).toHaveLength(0);
    for (const row of allRowButtons()) expect(row).not.toHaveTextContent(/already taken out/i);
  });
});

// ===========================================================================
// The status words and line 2
// ===========================================================================

describe("F3 S1R-a (F8, REV 2.1 Leftovers) — the status word, by list", () => {
  const withStatus = (id: string, orderNumber: string, nativeStatus: string, bucket: QueueRow["bucket"] = "to-pack") =>
    makeQueueRow({
      id,
      orderNumber,
      nativeStatus,
      bucket,
      ...(bucket === "partly"
        ? { deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], takenUnits: 1, owedUnits: 1 }) }
        : bucket === "unknown"
          ? { deduction: UNKNOWN.deduction }
          : {}),
    });

  it("To pack, Partly done and Couldn't check hide Processing and Completed in Woo; Ready for pickup and Out for delivery show", async () => {
    const user = userEvent.setup();
    listWith([
      withStatus("a", "A1", "processing"),
      withStatus("b", "B1", "completed"),
      withStatus("c", "C1", "ready-pickup"),
      withStatus("d", "D1", "completed", "partly"),
      withStatus("e", "E1", "out-delivery", "partly"),
      withStatus("f", "F1", "processing", "unknown"),
      withStatus("g", "G1", "completed", "unknown"),
    ]);
    renderList();
    await openFold(user, "Couldn't check");
    await openFold(user, "Partly done");
    for (const n of ["A1", "B1", "D1", "F1", "G1"]) {
      expect(orderRow(n)).not.toHaveTextContent(/Processing|Completed in Woo/);
    }
    expect(orderRow("C1")).toHaveTextContent("Ready for pickup");
    expect(orderRow("E1")).toHaveTextContent("Out for delivery");
  });

  it("Older shows Completed in Woo (there it is evidence) and hides Processing", async () => {
    const user = userEvent.setup();
    queues.older = listState({
      data: makeQueueListReply({ orders: [withStatus("o", "O1", "completed"), withStatus("p", "P1", "processing")] }),
    });
    renderList();
    await openFold(user, "Older than a week");
    expect(orderRow("O1")).toHaveTextContent("Completed in Woo");
    expect(orderRow("P1")).not.toHaveTextContent("Processing");
    // Older rows are their own list: units as To pack's, no strip.
    expect(orderRow("O1")).toHaveTextContent("2 units");
    expect(stripOf("O1")).toBeNull();
  });
});

describe("F3 S1R-a (A4, F8) — Find any order: one answer word, the status word unless it IS the answer", () => {
  async function showAll(rows: QueueAllReply["orders"]) {
    const user = userEvent.setup();
    allQueue = allStateOf({ data: pagesOf(makeQueueAllReply({ orders: rows })) });
    renderList();
    await user.click(screen.getByRole("button", { name: "Find any order" }));
  }

  it("not eligible: Cancelled, Not paid, Check in Woo, from orderGate; never the status word beside it", async () => {
    await showAll([
      makeQueueAllRow({ id: "a", orderNumber: "A1", deductionWord: "not-eligible", nativeStatus: "cancelled", internalStatus: "cancelled" }),
      makeQueueAllRow({ id: "b", orderNumber: "B1", deductionWord: "not-eligible", nativeStatus: "on-hold", internalStatus: "pending" }),
      makeQueueAllRow({ id: "c", orderNumber: "C1", deductionWord: "not-eligible", nativeStatus: "shipped", internalStatus: "pending" }),
    ]);
    expect(orderRow("A1")).toHaveTextContent("Cancelled");
    expect(orderRow("A1").textContent!.match(/Cancelled/g)).toHaveLength(1);
    expect(orderRow("B1")).toHaveTextContent("Not paid");
    expect(orderRow("B1")).not.toHaveTextContent("On hold");
    expect(orderRow("C1")).toHaveTextContent("Check in Woo");
    expect(orderRow("C1")).not.toHaveTextContent("Shipped");
  });

  it("'N units' on a Find any order row only when nothing was taken out (state none)", async () => {
    await showAll([
      makeQueueAllRow({ id: "a", orderNumber: "A1", deductionWord: "not-deducted", deduction: makeQueueDeduction({ orderedUnits: 3 }) }),
      makeQueueAllRow({
        id: "b",
        orderNumber: "B1",
        deductionWord: "deducted",
        bucket: "done",
        deduction: makeQueueDeduction({ state: "full", orderedUnits: 3, takenUnits: 3, owedUnits: 0 }),
      }),
      makeQueueAllRow({
        id: "c",
        orderNumber: "C1",
        deductionWord: "partly",
        bucket: "partly",
        deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 3, takenUnits: 1, owedUnits: 2 }),
      }),
    ]);
    expect(orderRow("A1")).toHaveTextContent("3 units");
    expect(orderRow("B1")).not.toHaveTextContent(/\bunits?\b/);
    expect(orderRow("C1")).not.toHaveTextContent(/\bunits?\b/);
    // Find any order rows carry no partly line and no strip.
    expect(orderRow("C1")).not.toHaveTextContent("still to pack");
    expect(stripOf("C1")).toBeNull();
  });
});

// ===========================================================================
// The open-order banner's pill
// ===========================================================================

describe("F3 S1R-a (A4, F8) — the open-order banner: one pill, from the stamped deduction", () => {
  const deduction = (over: Partial<OrderDeduction> = {}): OrderDeduction => ({
    state: "partly",
    reasons: ["owed"],
    orderedUnits: 3,
    takenUnits: 1,
    owedUnits: 2,
    elsewhereUnits: 0,
    elsewhereByProduct: {},
    untrackedLines: 0,
    ...over,
  });
  const selected = (over: Partial<SelectedExternalOrder> = {}): SelectedExternalOrder => ({
    id: "ord-1",
    orderNumber: "9001",
    customerName: "Ada L",
    builtAtLocationId: 1,
    builtCartCount: 1,
    storeName: "Awake",
    status: "processing",
    nativeStatus: "processing",
    deduction: deduction(),
    ...over,
  });
  const bannerPill = () => screen.queryByTestId("order-banner-pill")?.textContent ?? null;

  it.each<[string, Partial<SelectedExternalOrder>, string | null]>([
    [
      "unknown: Couldn't check (over every other fact)",
      { deduction: { ...deduction({ state: "unknown", reasons: ["read-failed"], takenUnits: null, owedUnits: null, elsewhereUnits: null, elsewhereByProduct: null, untrackedLines: 2 }) } },
      "Couldn't check",
    ],
    ["elsewhere units: Some already taken out (over items not set up)", { deduction: deduction({ elsewhereUnits: 2, untrackedLines: 1 }) }, "Some already taken out"],
    ["items not set up only", { deduction: deduction({ untrackedLines: 2 }) }, "2 items not set up"],
    ["one item not set up", { deduction: deduction({ untrackedLines: 1 }) }, "1 item not set up"],
    ["none of them", { deduction: deduction() }, null],
    ["refused: fully taken out", { deduction: deduction({ state: "full", reasons: [], takenUnits: 3, owedUnits: 0, elsewhereUnits: 2, untrackedLines: 1 }) }, null],
    ["refused: cancelled", { nativeStatus: "cancelled", deduction: deduction({ elsewhereUnits: 2 }) }, null],
    ["no deduction (an older selection)", { deduction: undefined }, null],
  ])("%s", (_label, over, expected) => {
    renderList({ selectedOrder: selected(over) });
    expect(bannerPill()).toBe(expected);
    expect(screen.queryAllByTestId("order-banner-pill").length).toBeLessThanOrEqual(1);
    // The banner never says the old "Already taken out" bare.
    expect(screen.queryByText("Already taken out")).toBeNull();
  });
});

// ===========================================================================
// Skew (b): the S1R list renders an S1 server's reply (rollback)
// ===========================================================================

describe("[F3 S1R-a skew (b)] an S1 reply (no counts.unknown, no definitions.unknown, no owedUnits) renders", () => {
  const S1_PARTLY = makeQueueRow({
    id: "p-2",
    orderNumber: "2002",
    bucket: "partly",
    deduction: makeQueueDeduction({ state: "partly", reasons: ["owed", "untracked-lines"], takenUnits: 1, owedUnits: 1, untrackedLines: 1 }),
  });

  beforeEach(() => {
    // S1 counted the unknown row in `partly` (2 here); the client must not.
    queues["to-pack"] = listState({
      data: makeS1ListReply({ orders: [TO_PACK, PARTLY, S1_PARTLY, UNKNOWN], counts: { toPack: 1, partly: 2, older: 5, unknown: 1 } }),
    });
  });

  it("no error state; the folds count the rows (F6 rollback counts), never S1's partly", () => {
    renderList();
    expect(screen.queryByText("Couldn't load the queue")).toBeNull();
    expect(screen.getByRole("button", { name: "Couldn't check (1)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Partly done (2)" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Partly done (3)" })).toBeNull();
    expect(screen.getByRole("button", { name: "Older than a week (5)" })).toBeInTheDocument();
  });

  it("the Couldn't check definition falls back to the client's own copy; the others pass through as sent", () => {
    renderList();
    const unknownFold = screen.getByRole("button", { name: "Couldn't check (1)" });
    expect(unknownFold.nextElementSibling).toHaveTextContent(QUEUE_DEFINITIONS.unknown);
    const s1 = queues["to-pack"].data!.definitions;
    expect(screen.getByRole("button", { name: "Partly done (2)" }).nextElementSibling).toHaveTextContent(s1.partly);
    expect(screen.getByText(s1.toPack)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("undefined");
  });

  it("partly rows read 'Some taken out', with no figure; the pill still names the items not set up", async () => {
    const user = userEvent.setup();
    renderList();
    await openFold(user, "Partly done");
    expect(within(orderRow("2001")).getByText("Some taken out")).toBeInTheDocument();
    expect(orderRow("2001")).not.toHaveTextContent("still to pack");
    expect(within(orderRow("2002")).getByText("Some taken out")).toBeInTheDocument();
    expect(pillsIn(orderRow("2002")).map((el) => el.textContent)).toEqual(["1 item not set up"]);
  });

  it("the unknown row is in Couldn't check, never Partly done, and its strip expands to the client's definition", async () => {
    const user = userEvent.setup();
    renderList();
    await openFold(user, "Couldn't check");
    const partlyPanel = document.getElementById(
      screen.getByRole("button", { name: "Partly done (2)" }).getAttribute("aria-controls")!
    )!;
    expect(partlyPanel).not.toContainElement(orderRow("3001"));
    await user.click(stripOf("3001")!);
    const region = document.getElementById(stripOf("3001")!.getAttribute("aria-controls")!)!;
    expect(region.textContent).toBe(QUEUE_DEFINITIONS.unknown);
  });

  it("control: the S1R reply's own counts win when it sends counts.unknown", () => {
    listWith([TO_PACK, PARTLY, UNKNOWN], { toPack: 7, partly: 4, older: 0, unknown: 3 });
    renderList();
    expect(screen.getByRole("button", { name: "Couldn't check (3)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Partly done (4)" })).toBeInTheDocument();
  });
});
