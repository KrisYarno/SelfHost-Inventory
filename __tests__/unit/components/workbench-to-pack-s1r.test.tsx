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
// F3 S1R-a FR1: the strip expands to a per-reason "what happened + what to
// do" (OC-2), never the fold's definition or the row's line, and its
// accessible name carries the order number; Find any order hides the status
// word only when it repeats the answer word (OC-4); no "0 units" (CR-5); line
// 1 wraps (OC-5); the banner's "N items not set up" counts the build's open
// skipped lines, not `untrackedLines` (CR-6 = OC-3).
//
// The queue hooks are mocked at the module edge, as in
// workbench-to-pack-list.test.tsx; every reply comes from the shared builder.

import * as React from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { QueueAllReply, QueueListReply, QueueRow } from "@/types/workbench-queue";
import type { SelectedExternalOrder, UnmappedExternalItem } from "@/types/workbench";
import type { OrderDeduction } from "@/lib/reconciliation/order-deduction-state";
import type { ExternalOrder } from "@/types/external-orders";
import type { ProductWithQuantity } from "@/types/product";
import { QUEUE_DEFINITIONS, STRIP_TEXT, partlyLine } from "@/lib/workbench/to-pack-copy";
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

// The page alert (rendered beside the banner in one FR1 pin) reads the session.
jest.mock("next-auth/react", () => ({
  useSession: jest.fn(() => ({ data: { user: { isAdmin: true } } })),
}));
jest.mock("@/components/products/product-map-dialog", () => ({ ProductMapDialog: () => null }));
jest.mock("sonner", () => ({
  toast: { error: jest.fn(), warning: jest.fn(), success: jest.fn(), message: jest.fn(), info: jest.fn() },
}));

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

jest.mock("@/hooks/use-to-pack-companies", () => ({
  useToPackCompanies: () => ({ ready: true, companies: null, list: [], loadFailed: false, chosen: [], setChosen: () => undefined }),
}));

import { ToPackList } from "@/components/workbench/to-pack-list";
import { UnmappedItemsAlert } from "@/components/workbench/unmapped-items-alert";
import { useWorkbench } from "@/hooks/use-workbench";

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
const stripRegion = (n: string) => document.getElementById(stripOf(n)!.getAttribute("aria-controls")!)!;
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
  act(() => {
    useWorkbench.getState().clearOrder();
  });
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
    expect(screen.getAllByText("Why is this here?")).toHaveLength(2);
  });

  it("[FR1 OC-2] its accessible name carries the order number (not N identical buttons); the visible label stays", async () => {
    const user = userEvent.setup();
    renderList();
    await openFold(user, "Couldn't check");
    await openFold(user, "Partly done");
    expect(stripOf("2001")).toHaveAccessibleName("Why is this here? Order #2001");
    expect(stripOf("3001")).toHaveAccessibleName("Why is this here? Order #3001");
    expect(stripOf("2001")).toHaveTextContent(/^Why is this here\?$/);
    expect(screen.queryAllByRole("button", { name: "Why is this here?" })).toHaveLength(0);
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

  it("[FR1 OC-2] a partly row's strip expands to what happened and what to do, NOT the definition or the row's line; and closes again", async () => {
    // Before FR1 it expanded to the Partly done definition plus the row's
    // line: both already on screen (OC-2).
    const user = userEvent.setup();
    renderList();
    await openFold(user, "Partly done");
    const strip = stripOf("2001")!;
    const region = stripRegion("2001");
    await user.click(strip);
    expect(strip).toHaveAttribute("aria-expanded", "true");
    expect(region).toBeVisible();
    expect(region.textContent).toBe(STRIP_TEXT.owed);
    expect(region).not.toHaveTextContent(FIXTURE_DEFINITIONS.partly);
    expect(region).not.toHaveTextContent("Some taken out · 3 still to pack");
    await user.click(strip);
    expect(strip).toHaveAttribute("aria-expanded", "false");
    expect(region).not.toBeVisible();
  });

  it("[FR1 OC-2] a Couldn't check row's strip expands to its own sentence, NOT the Couldn't check definition", async () => {
    const user = userEvent.setup();
    renderList();
    await openFold(user, "Couldn't check");
    await user.click(stripOf("3001")!);
    expect(stripRegion("3001").textContent).toBe(STRIP_TEXT.unknown);
    expect(stripRegion("3001")).not.toHaveTextContent(FIXTURE_DEFINITIONS.unknown);
  });

  it("[FR1 OC-2] each partly reason gets its own text; none repeats the fold definition or the row's line", async () => {
    const user = userEvent.setup();
    const UNTRACKED_ONLY = makeQueueRow({
      id: "p-u",
      orderNumber: "2101",
      bucket: "partly",
      deduction: makeQueueDeduction({ state: "partly", reasons: ["untracked-lines"], takenUnits: 2, owedUnits: 0, untrackedLines: 1 }),
    });
    const BOTH = makeQueueRow({
      id: "p-b",
      orderNumber: "2201",
      bucket: "partly",
      deduction: makeQueueDeduction({ state: "partly", reasons: ["owed", "untracked-lines"], takenUnits: 1, owedUnits: 1, untrackedLines: 2 }),
    });
    listWith([PARTLY, UNTRACKED_ONLY, BOTH, UNKNOWN]);
    renderList();
    await openFold(user, "Couldn't check");
    await openFold(user, "Partly done");
    const expected: Record<string, string> = {
      "2001": STRIP_TEXT.owed,
      "2101": STRIP_TEXT.untracked,
      // FR2 (Q/A Info), REVERSED: 2 items not set up read the singular
      // `STRIP_TEXT.untracked` here; now the owed strip and the plural.
      "2201": `${STRIP_TEXT.owed} ${STRIP_TEXT.untrackedMany}`,
      "3001": STRIP_TEXT.unknown,
    };
    const rows: Record<string, QueueRow> = { "2001": PARTLY, "2101": UNTRACKED_ONLY, "2201": BOTH, "3001": UNKNOWN };
    for (const [n, text] of Object.entries(expected)) {
      await user.click(stripOf(n)!);
      const region = stripRegion(n);
      expect(region.textContent).toBe(text);
      for (const definition of Object.values(FIXTURE_DEFINITIONS)) expect(region).not.toHaveTextContent(definition);
      if (rows[n].bucket === "partly") expect(region).not.toHaveTextContent(partlyLine(rows[n].deduction));
    }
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

describe("F3 S1R-a FR1 (CR-5) — never '0 units'", () => {
  const zero = (id: string, orderNumber: string) =>
    makeQueueRow({ id, orderNumber, deduction: makeQueueDeduction({ orderedUnits: 0, untrackedLines: 0 }) });

  it("To pack and Older rows with orderedUnits 0 print no unit figure; 1 still prints '1 unit'", async () => {
    const user = userEvent.setup();
    listWith([zero("a", "A1"), makeQueueRow({ id: "b", orderNumber: "B1", deduction: makeQueueDeduction({ orderedUnits: 1 }) })]);
    queues.older = listState({ data: makeQueueListReply({ orders: [zero("o", "O1")] }) });
    renderList();
    await openFold(user, "Older than a week");
    expect(orderRow("A1")).not.toHaveTextContent(/\bunits?\b/);
    expect(orderRow("O1")).not.toHaveTextContent(/\bunits?\b/);
    expect(orderRow("B1")).toHaveTextContent("1 unit");
    expect(document.body).not.toHaveTextContent(/\b0 units?\b/);
  });

  it("a Find any order row (state none) with orderedUnits 0 prints no unit figure", async () => {
    const user = userEvent.setup();
    allQueue = allStateOf({
      data: pagesOf(
        makeQueueAllReply({
          orders: [makeQueueAllRow({ id: "a", orderNumber: "A1", deductionWord: "not-deducted", deduction: makeQueueDeduction({ orderedUnits: 0 }) })],
        })
      ),
    });
    renderList();
    await user.click(screen.getByRole("button", { name: "Find any order" }));
    expect(orderRow("A1")).not.toHaveTextContent(/\bunits?\b/);
  });
});

describe("F3 S1R-a (A4, F8) — Find any order: one answer word, the status word unless it IS the answer", () => {
  async function showAll(rows: QueueAllReply["orders"]) {
    const user = userEvent.setup();
    allQueue = allStateOf({ data: pagesOf(makeQueueAllReply({ orders: rows })) });
    renderList();
    await user.click(screen.getByRole("button", { name: "Find any order" }));
  }

  it("[FR1 OC-4] not eligible: Cancelled, Not paid, Check in Woo, from orderGate; the status word hidden ONLY when it repeats the answer", async () => {
    // Before FR1 the status word was hidden whenever the answer came from the
    // gate, so "Check in Woo" lost the word Woo shows ("Shipped"): OC-4.
    await showAll([
      makeQueueAllRow({ id: "a", orderNumber: "A1", deductionWord: "not-eligible", nativeStatus: "cancelled", internalStatus: "cancelled" }),
      makeQueueAllRow({ id: "b", orderNumber: "B1", deductionWord: "not-eligible", nativeStatus: "on-hold", internalStatus: "pending" }),
      makeQueueAllRow({ id: "c", orderNumber: "C1", deductionWord: "not-eligible", nativeStatus: "shipped", internalStatus: "pending" }),
      makeQueueAllRow({ id: "d", orderNumber: "D1", deductionWord: "not-eligible", nativeStatus: "refunded", internalStatus: "cancelled" }),
    ]);
    // "Cancelled" alone for a native cancelled order: never "Cancelled · Cancelled".
    expect(orderRow("A1")).toHaveTextContent("Cancelled");
    expect(orderRow("A1").textContent!.match(/Cancelled/g)).toHaveLength(1);
    // "Not paid" plus "On hold".
    expect(orderRow("B1")).toHaveTextContent("Not paid");
    expect(orderRow("B1")).toHaveTextContent("On hold");
    // "Check in Woo" plus "Shipped".
    expect(orderRow("C1")).toHaveTextContent("Check in Woo");
    expect(orderRow("C1")).toHaveTextContent("Shipped");
    // "Cancelled" plus "Refunded".
    expect(orderRow("D1")).toHaveTextContent("Cancelled");
    expect(orderRow("D1")).toHaveTextContent("Refunded");
  });

  it("[FR2 QA-5] a deductionWord this client does not know prints no answer word: never 'undefined', never an inherited member", async () => {
    // Before FR2, "corrected-later" printed "undefined" and "constructor" the
    // Object constructor's source text (forward skew: a newer server's word).
    await showAll([
      makeQueueAllRow({ id: "a", orderNumber: "A1", deductionWord: "corrected-later" as never }),
      makeQueueAllRow({ id: "b", orderNumber: "B1", deductionWord: "undefined" as never }),
      makeQueueAllRow({ id: "c", orderNumber: "C1", deductionWord: "constructor" as never }),
      makeQueueAllRow({ id: "d", orderNumber: "D1", deductionWord: "toString" as never }),
      makeQueueAllRow({ id: "e", orderNumber: "E1", deductionWord: "deducted", bucket: "done" }),
    ]);
    for (const n of ["A1", "B1", "C1", "D1"]) {
      const row = orderRow(n);
      expect(within(row).queryByTestId("to-pack-answer-word")).toBeNull();
      expect(row).not.toHaveTextContent(/undefined|function|native code|\[object/i);
    }
    // Control: a known word still prints.
    expect(within(orderRow("E1")).getByTestId("to-pack-answer-word")).toHaveTextContent(/^Done$/);
  });

  it("[FR1 OC-5] line 1 wraps; a long before-linking answer word has no nowrap; 'Open' stays at the right, on the first line", async () => {
    await showAll([
      makeQueueAllRow({
        id: "a",
        orderNumber: "A1",
        customerName: "Bartholomew Featherstonehaugh-Cholmondeley",
        nativeStatus: "completed",
        deductionWord: "not-deducted",
        beforeLinking: true,
      }),
    ]);
    const row = orderRow("A1");
    const answer = within(row).getByTestId("to-pack-answer-word");
    expect(answer).toHaveTextContent("Nothing taken out (before order linking)");
    const line1 = answer.parentElement!;
    expect(line1).toHaveClass("flex", "flex-wrap");
    for (let el: HTMLElement | null = answer; el && el !== row; el = el.parentElement) {
      expect(el).not.toHaveClass("whitespace-nowrap");
    }
    expect(answer).not.toHaveClass("shrink-0");
    // "Open" is the row button's last child, beside the text column, pinned to its top line.
    const action = within(row).getByTestId("to-pack-row-action");
    expect(action).toHaveTextContent("Open");
    expect(action.parentElement).toBe(row);
    expect(row.lastElementChild).toBe(action);
    expect(action).toHaveClass("self-start", "shrink-0");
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
    // F3 S1R-a FR2: the build's stamps (mechanical).
    builtLinesByProduct: {},
    builtFacts: null,
    storeName: "Awake",
    status: "processing",
    nativeStatus: "processing",
    deduction: deduction(),
    ...over,
  });
  const bannerPill = () => screen.queryByTestId("order-banner-pill")?.textContent ?? null;

  // The build's skipped lines (the store's list, the one the page alert renders).
  const NOT_SET_UP: UnmappedExternalItem = { name: "Mystery 5mg", quantity: 1, externalProductId: "wc-1", class: "unmapped" };
  const LINKED_TO_NOTHING: UnmappedExternalItem = { name: "Orphan 10mg", quantity: 2, externalProductId: "wc-2", class: "link-without-product" };
  const BUNDLE: UnmappedExternalItem = { name: "Kit", quantity: 1, externalProductId: "wc-3", isBundle: true, class: "bundle" };
  const UNAVAILABLE: UnmappedExternalItem = { name: "Rack", quantity: 1, class: "unavailable" };
  const OUT_OF_STOCK: UnmappedExternalItem = { name: "Vial", quantity: 1, class: "out-of-stock" };

  it.each<[string, Partial<SelectedExternalOrder>, UnmappedExternalItem[], string | null]>([
    [
      "unknown: Couldn't check (over every other fact)",
      { deduction: { ...deduction({ state: "unknown", reasons: ["read-failed"], takenUnits: null, owedUnits: null, elsewhereUnits: null, elsewhereByProduct: null, untrackedLines: 2 }) } },
      [NOT_SET_UP, NOT_SET_UP],
      "Couldn't check",
    ],
    ["elsewhere units: Some already taken out (over items not set up)", { deduction: deduction({ elsewhereUnits: 2, untrackedLines: 1 }) }, [NOT_SET_UP], "Some already taken out"],
    ["[FR1 CR-6] two open lines not set up (one unmapped, one linked to nothing)", { deduction: deduction({ untrackedLines: 2 }) }, [NOT_SET_UP, LINKED_TO_NOTHING], "2 items not set up"],
    ["[FR1 CR-6] one open line not set up", { deduction: deduction({ untrackedLines: 1 }) }, [NOT_SET_UP], "1 item not set up"],
    [
      "[FR1 CR-6] counts the build's open lines, not untrackedLines (3 on the deduction, 1 open)",
      { deduction: deduction({ untrackedLines: 3 }) },
      [NOT_SET_UP],
      "1 item not set up",
    ],
    [
      "[FR1 CR-6] untrackedLines without an open line not set up (fulfilled): no pill",
      { deduction: deduction({ untrackedLines: 2 }) },
      [],
      null,
    ],
    [
      "[FR1 CR-6] the other skipped classes are not 'not set up'",
      { deduction: deduction({ untrackedLines: 0 }) },
      [BUNDLE, UNAVAILABLE, OUT_OF_STOCK],
      null,
    ],
    ["none of them", { deduction: deduction() }, [], null],
    ["refused: fully taken out", { deduction: deduction({ state: "full", reasons: [], takenUnits: 3, owedUnits: 0, elsewhereUnits: 2, untrackedLines: 1 }) }, [NOT_SET_UP], null],
    ["refused: cancelled", { nativeStatus: "cancelled", deduction: deduction({ elsewhereUnits: 2 }) }, [NOT_SET_UP], null],
    ["no deduction (an older selection)", { deduction: undefined }, [NOT_SET_UP], null],
  ])("%s", (_label, over, skipped, expected) => {
    act(() => {
      useWorkbench.setState({ unmappedExternalItems: skipped });
    });
    renderList({ selectedOrder: selected(over) });
    expect(bannerPill()).toBe(expected);
    expect(screen.queryAllByTestId("order-banner-pill").length).toBeLessThanOrEqual(1);
    // The banner never says the old "Already taken out" bare.
    expect(screen.queryByText("Already taken out")).toBeNull();
  });

  it("[FR1 CR-6 = OC-3] a FULFILLED unmapped line, built by the real store: no banner pill, and the alert stays empty", () => {
    type ExternalItem = NonNullable<ExternalOrder["items"]>[number];
    const item = (over: Partial<ExternalItem>) =>
      ({
        id: "it-0",
        orderId: "ord-1",
        externalItemId: null,
        externalProductId: "wc-0",
        externalVariantId: null,
        name: "Item",
        variantName: null,
        sku: null,
        quantity: 1,
        fulfilledQty: 0,
        price: 10,
        productLinkId: null,
        isMapped: false,
        ...over,
      }) as unknown as ExternalItem;
    const order = {
      id: "ord-1",
      companyId: "co-1",
      integrationId: "int-1",
      externalId: "9001",
      orderNumber: "9001",
      nativeStatus: "processing",
      internalStatus: "processing",
      total: 1,
      customerName: "Ada L",
      items: [
        item({
          id: "it-cart",
          name: "Widget",
          quantity: 2,
          isMapped: true,
          productLinkId: "pl-1",
          productLink: { id: "pl-1", internalProductId: 501, internalProduct: { id: 501 } } as never,
        }),
        // Never mapped, and already fulfilled in the store: the server still counts it in untrackedLines.
        item({ id: "it-unmapped", name: "Mystery 5mg", quantity: 1, fulfilledQty: 1, externalProductId: "wc-101" }),
      ],
    } as unknown as ExternalOrder;
    const products = [{ id: 501, name: "Widget", currentQuantity: 10 }] as unknown as ProductWithQuantity[];
    act(() => {
      useWorkbench.getState().selectExternalOrder(order, products, 1, deduction({ untrackedLines: 1 }));
    });
    const state = useWorkbench.getState();
    expect(state.selectedExternalOrder!.deduction!.untrackedLines).toBe(1);
    expect(state.unmappedExternalItems).toEqual([]);

    renderList({ selectedOrder: state.selectedExternalOrder });
    expect(bannerPill()).toBeNull();
    expect(screen.queryByText(/not set up/)).toBeNull();

    const { container } = render(<UnmappedItemsAlert items={state.unmappedExternalItems} integrationId="int-1" />);
    expect(container).toBeEmptyDOMElement();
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

  it("the unknown row is in Couldn't check, never Partly done, and its strip expands to the client's own text (FR1 OC-2)", async () => {
    const user = userEvent.setup();
    renderList();
    await openFold(user, "Couldn't check");
    const partlyPanel = document.getElementById(
      screen.getByRole("button", { name: "Partly done (2)" }).getAttribute("aria-controls")!
    )!;
    expect(partlyPanel).not.toContainElement(orderRow("3001"));
    await user.click(stripOf("3001")!);
    expect(stripRegion("3001").textContent).toBe(STRIP_TEXT.unknown);
  });

  it("[FR1 OC-2] an S1 partly row (no owedUnits) strip: 'Open it to see what's left', whatever the reasons", async () => {
    const user = userEvent.setup();
    renderList();
    await openFold(user, "Partly done");
    await user.click(stripOf("2001")!);
    await user.click(stripOf("2002")!);
    expect(stripRegion("2001").textContent).toBe(STRIP_TEXT.noFigure);
    expect(stripRegion("2002").textContent).toBe(STRIP_TEXT.noFigure);
  });

  it("control: the S1R reply's own counts win when it sends counts.unknown", () => {
    listWith([TO_PACK, PARTLY, UNKNOWN], { toPack: 7, partly: 4, older: 0, unknown: 3 });
    renderList();
    expect(screen.getByRole("button", { name: "Couldn't check (3)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Partly done (4)" })).toBeInTheDocument();
  });
});
