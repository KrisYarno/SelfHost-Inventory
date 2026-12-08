/** @jest-environment jsdom */
//
// Facelift F3 S1, plan REV 4 M3-3 (G1-9, G1-10, G1-19, OC-3, OC-9) — TO PACK,
// the store-order list the workbench lands on. It replaces the old
// search-first selector (`wc-order-selector.tsx`, deleted), and that
// selector's suite moves here ONE FOR ONE (the first five describes below,
// named after the old ones). Its sixth case, the `noLocationSentence` ladder,
// moved with the function in M1-2 (`__tests__/unit/lib/locations/
// no-location-sentence.test.ts`).
//
//   F0-1  "here" means the location the stock will leave from: the rows wait
//         for this location's stock;
//   FR1-1 (e), FR2-6, FR2-5, F1-9  the rows' gates and their label ladder,
//         moved verbatim, and the stock-failed line with its Retry (now named
//         "Retry loading stock", OC-9).
//
// Then the list itself: the banner that replaces it, the bounded region, the
// rows, the folds, every state, the search fall-through, Show all and the
// open error under its row.
//
// The queue hooks are mocked at the module edge with typed states (the hooks
// have their own suite, `__tests__/unit/hooks/use-workbench-queue.test.tsx`);
// every reply comes from the shared fixture builder.
//
// F3 S1R-a (spec §15.1 to §15.3; plan A4, F8, FV-2): the rows read "Open";
// line 2 is the store, "N units" (`orderedUnits`, only with every item set
// up) and the age ("3 h ago"); the folds are Couldn't check, Partly done and
// Older than a week, each with its definition showing; Show all is "Find any
// order", one answer word per row. The S1R-a structure's own pins (the strip,
// the pills, the banner pill, the skew) are in workbench-to-pack-s1r.test.tsx.

import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import type { QueueAllReply, QueueListReply } from "@/types/workbench-queue";
import type { SelectedExternalOrder } from "@/types/workbench";
import {
  FIXTURE_DEFINITIONS,
  makeNoMembershipsListReply,
  makeQueueAllReply,
  makeQueueAllRow,
  makeQueueDeduction,
  makeQueueListReply,
  makeQueueRow,
} from "../../fixtures/workbench-queue";
import { dropsAutoMinHeight, shrinkBlockers, shrinkableChildren, utilityOf } from "../../support/flex-shrink";

// ---------------------------------------------------------------------------
// The queue hooks, as typed states per view
// ---------------------------------------------------------------------------

// F3 S1 FR1: the hooks also hand over `isPending`, `fetchStatus` and
// `sessionEnded`. As react-query's: a query with no data and no error is
// pending unless a case says otherwise, and it is idle unless it is fetching.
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
  // F3 S1 FR1: the session-ended sentence is the hook module's copy, used as is.
  SESSION_ENDED_SENTENCE: jest.requireActual("@/hooks/use-workbench-queue").SESSION_ENDED_SENTENCE,
  // A disabled query with nothing cached reads as idle, as react-query's does.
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

import { ToPackList, formatAge } from "@/components/workbench/to-pack-list";

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/** One To pack order, as the old selector's fixture: #9001 for Ada L. */
const ROW_9001 = makeQueueRow({ id: "ord-1", orderNumber: "9001", customerName: "Ada L" });

type Props = React.ComponentProps<typeof ToPackList>;
const LOADED_LIST = { isLoading: false, loadFailed: false, count: 2 };

function renderList(over: Partial<Props> = {}) {
  const props: Props = {
    selectedOrder: null,
    onClear: jest.fn(),
    onOrderSelected: jest.fn(),
    opening: null,
    openError: null,
    onRetryOpen: jest.fn(),
    noLocation: false,
    locationList: LOADED_LIST,
    stockLoading: false,
    stockFailed: false,
    onRetryStock: jest.fn(),
    ...over,
  };
  const view = render(<ToPackList {...props} />);
  return { ...props, rerender: (next: Partial<Props>) => view.rerender(<ToPackList {...props} {...next} />) };
}

const orderRow = (n = "9001") => screen.getByRole("button", { name: new RegExp(`^#${n}`) });
const region = () => screen.getByTestId("to-pack-region");

beforeEach(() => {
  queues = {
    "to-pack": listState({ data: makeQueueListReply({ orders: [ROW_9001] }) }),
    older: listState(),
  };
  allQueue = allStateOf();
  queueCalls = [];
  allCalls = [];
});

afterEach(() => {
  jest.useRealTimers();
});

// ===========================================================================
// MIGRATED one for one from workbench-wc-order-selector.test.tsx (OC-9)
// ===========================================================================

// Facelift F0-1 (plan 2026-11-17-facelift-f0, fold (e), OC1-1) — "here" must
// mean the location the stock will leave from. While the page's products are
// loading, or are the PREVIOUS location's rows shown as placeholder data, a
// selection would build "in stock here" from somewhere else.
describe("F0-1 — order rows wait for this location's stock", () => {
  it("while stock is loading, the rows are disabled and read 'Loading stock…'", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const { onOrderSelected } = renderList({ stockLoading: true });

    expect(orderRow()).toBeDisabled();
    expect(orderRow()).toHaveTextContent("Loading stock…");
    expect(orderRow()).not.toHaveTextContent("Open");

    await user.click(orderRow());
    expect(onOrderSelected).not.toHaveBeenCalled();
  });

  it("once the stock is here, the rows are live, read 'Open', and a tap names the order by id and number", async () => {
    const user = userEvent.setup();
    const { onOrderSelected } = renderList();

    expect(orderRow()).toBeEnabled();
    expect(orderRow()).toHaveTextContent("Open");
    expect(orderRow()).not.toHaveTextContent("Loading stock…");

    await user.click(orderRow());
    expect(onOrderSelected).toHaveBeenCalledTimes(1);
    expect(onOrderSelected).toHaveBeenCalledWith("ord-1", "9001");
  });
});

// Facelift F0 FR1-1 (e): the products read FAILED, so there is no stock to
// build from, and "Loading stock…" would be untrue.
describe("FR1-1 (e) — order rows when the stock read failed", () => {
  it("the rows are disabled and read `Stock couldn't be loaded — try again shortly.`", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const { onOrderSelected } = renderList({ stockFailed: true });

    expect(orderRow()).toBeDisabled();
    expect(orderRow()).toHaveTextContent("Stock couldn't be loaded — try again shortly.");
    expect(orderRow()).not.toHaveTextContent("Open");
    expect(orderRow()).not.toHaveTextContent("Loading stock…");

    await user.click(orderRow());
    expect(onOrderSelected).not.toHaveBeenCalled();
  });
});

// Facelift F0 FR2-6 (REV 7, QA-3): with no location there is no "here" and no
// stock read in flight. F1-9's loaded-list sentence: `Choose a location first.`
describe("FR2-6 — order rows with no location selected", () => {
  it("the rows are disabled and read `Choose a location first.`", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    // What the page's products query reports with no location: not arrived.
    // The no-location sentence wins over both stock sentences.
    const { onOrderSelected } = renderList({ noLocation: true, stockLoading: true, stockFailed: false });

    expect(orderRow()).toBeDisabled();
    expect(orderRow()).toHaveTextContent("Choose a location first.");
    expect(orderRow()).not.toHaveTextContent("Loading stock…");
    expect(orderRow()).not.toHaveTextContent("Open");

    await user.click(orderRow());
    expect(onOrderSelected).not.toHaveBeenCalled();
  });

  it("`noLocation` alone disables the rows (whatever the stock flags say)", () => {
    renderList({ noLocation: true });

    expect(orderRow()).toBeDisabled();
    expect(orderRow()).toHaveTextContent("Choose a location first.");
  });

  it("over a failed stock read too, the location comes first", () => {
    renderList({ noLocation: true, stockFailed: true });

    expect(orderRow()).toBeDisabled();
    expect(orderRow()).toHaveTextContent("Choose a location first.");
    expect(orderRow()).not.toHaveTextContent("Stock couldn't be loaded");
  });
});

// Facelift F0 FR2-5 (REV 7, QA-2; ruling (a)): the stock-failed sentence gets a
// Retry. The sentence lives inside each (disabled) row, where a button cannot
// go, so the stock-failed state gets ONE line above the rows. F3 S1 (OC-9): the
// Retry is named for what it retries, beside the queue's and the open's.
describe("FR2-5 — the stock-failed line and its Retry", () => {
  const SENTENCE = "Stock couldn't be loaded — try again shortly.";
  /** The line: the sentence NOT inside a row's button. */
  const lineSentences = () => screen.queryAllByText(SENTENCE).filter((el) => el.closest("button") === null);

  it("stock failed: ONE line above the rows — the sentence, then Retry — and the rows keep their label", async () => {
    const user = userEvent.setup();
    const { onRetryStock } = renderList({ stockFailed: true });

    expect(lineSentences()).toHaveLength(1);
    const retry = screen.getByRole("button", { name: "Retry loading stock" });
    expect(screen.getAllByRole("button", { name: "Retry loading stock" })).toHaveLength(1);
    expect(retry).toHaveClass("min-h-[44px]");
    // The line sits above the rows, sentence first.
    const line = lineSentences()[0];
    expect(line.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(retry.compareDocumentPosition(orderRow()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The row is as built: disabled, with the sentence as its label.
    expect(orderRow()).toBeDisabled();
    expect(orderRow()).toHaveTextContent(SENTENCE);

    await user.click(retry);
    expect(onRetryStock).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Partial<Props>]>([
    ["stock loading", { stockLoading: true }],
    ["stock here", {}],
    ["no location", { noLocation: true, stockFailed: true }],
  ])("no line and no Retry when %s", (_label, over) => {
    renderList(over);
    expect(lineSentences()).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Retry loading stock" })).toBeNull();
  });
});

// Facelift F1-9 (plan 2026-11-18-facelift-f1, F0 FD2-3; G1-18): with no
// location, the rows say WHY — the location chip's own states, first match wins.
describe("F1-9 — the order rows' location states", () => {
  type List = { isLoading: boolean; loadFailed: boolean; count: number };

  it.each<[string, List, string]>([
    ["loading", { isLoading: true, loadFailed: false, count: 0 }, "Loading locations…"],
    // A retry of a failed read is loading: the first match wins.
    ["loading over a failed read", { isLoading: true, loadFailed: true, count: 0 }, "Loading locations…"],
    ["failed, nothing loaded", { isLoading: false, loadFailed: true, count: 0 }, "Couldn't load locations."],
    ["zero locations", { isLoading: false, loadFailed: false, count: 0 }, "No locations configured."],
    ["loaded, none selected", { isLoading: false, loadFailed: false, count: 2 }, "Choose a location first."],
    // A failed refresh over a LOADED list keeps the list, as the chip does.
    ["a failed refresh over a loaded list", { isLoading: false, loadFailed: true, count: 2 }, "Choose a location first."],
  ])("%s: the rows are disabled and read the state's sentence", (_label, list, sentence) => {
    renderList({ noLocation: true, locationList: list });
    expect(orderRow()).toBeDisabled();
    expect(orderRow()).toHaveTextContent(sentence);
    for (const other of [
      "Loading locations…",
      "Couldn't load locations.",
      "No locations configured.",
      "Choose a location first.",
      "Choose a location at the top of the page.",
      "Loading stock…",
      "Open",
    ].filter((s) => s !== sentence)) {
      expect(orderRow()).not.toHaveTextContent(other);
    }
  });

  it("with a location, the list's state is not read: the rows read the stock state", () => {
    renderList({ locationList: { isLoading: true, loadFailed: false, count: 0 } });
    expect(orderRow()).toBeEnabled();
    expect(orderRow()).toHaveTextContent("Open");
    expect(orderRow()).not.toHaveTextContent("Loading locations…");
  });
});

// ===========================================================================
// NEW (plan M3-3)
// ===========================================================================

describe("M3-3 (G1-10) — the selected order's banner REPLACES the list", () => {
  const SELECTED: SelectedExternalOrder = {
    id: "ord-1",
    orderNumber: "9001",
    customerName: "Ada L",
    total: 12.5,
    builtAtLocationId: 1,
    builtCartCount: 1,
    // F3 S1R-a FR2: the build's stamps (mechanical).
    builtLinesByProduct: {},
    builtFacts: null,
    storeName: "Advanced Research Pep",
  };

  it("the number, the store's name, the customer and an X that clears — and no rows, no search, no reads", async () => {
    const user = userEvent.setup();
    const { onClear, onOrderSelected } = renderList({ selectedOrder: SELECTED });

    expect(screen.getByText("#9001")).toBeInTheDocument();
    expect(screen.getByTitle("Advanced Research Pep")).toBeInTheDocument();
    expect(screen.getByText("Ada L")).toBeInTheDocument();
    // The total is not the packer's business here.
    expect(screen.queryByText("$12.50")).toBeNull();
    expect(screen.queryByRole("button", { name: /Select|Open$/ })).toBeNull();
    expect(screen.queryByPlaceholderText("Search order number")).toBeNull();
    expect(screen.queryByTestId("to-pack-region")).toBeNull();
    // Behind the banner the queue is not read.
    expect(queueCalls.every((call) => !call.enabled)).toBe(true);

    await user.click(screen.getByRole("button", { name: "Clear selected order" }));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onOrderSelected).not.toHaveBeenCalled();
  });

  it("no WOO chip anywhere", () => {
    renderList({ selectedOrder: SELECTED });
    expect(screen.queryByText("WOO")).toBeNull();
  });
});

describe("M3-3 (G1-9, OC-3) — the list scrolls inside a bounded region", () => {
  // F3 PANEL-1 (plan REV 1.1): on the desktop panel the region is no longer
  // capped at 40vh. The list root is a flex column in the panel's height chain
  // and the region is its only child that shrinks, so it fills the free space
  // and scrolls, down to a 12rem floor (G1-1); it is the list's only scroller.
  // jsdom has no layout: these pin the structure the browser measures.
  const scrollersUnder = (root: Element) =>
    Array.from(root.querySelectorAll("*")).filter((el) =>
      el.getAttribute("class")?.split(/\s+/).some((c) => /(^|:)overflow(-y)?-(auto|scroll)$/.test(c)),
    );
  // CR-5 (FD1-1/FD1-5): in the flex column only the region may shrink. Any
  // other direct child of the list root that loses its automatic minimum
  // height (an explicit min-h, a non-visible overflow, truncate, line-clamp,
  // contain, an inline style: see __tests__/support/flex-shrink.ts) could be
  // squeezed below its content, so the header, search or Find any order would
  // clip instead of staying whole.
  const shrinkableSiblingsOfRegion = (root: Element) => shrinkableChildren(root, region());

  it("phone 55dvh; the desktop panel fills the free space (no cap, a 12rem floor); the header, search and Find any order sit above it", () => {
    renderList();
    expect(region()).toHaveClass("max-h-[55dvh]", "overflow-y-auto", "md:max-h-none", "md:min-h-48");
    expect(region()).not.toHaveClass("md:max-h-[40vh]");
    const listRoot = region().parentElement as HTMLElement;
    expect(listRoot).toHaveClass("space-y-2", "md:flex", "md:min-h-0", "md:flex-col");
    expect(scrollersUnder(listRoot)).toEqual([region()]);
    // The header row, the search and the region.
    expect(listRoot.children).toHaveLength(3);
    expect(shrinkableSiblingsOfRegion(listRoot)).toEqual([]);
    // FD1-4: the region is the one child that must stay shrinkable.
    // (FD2-1: per class, any variant; jest-dom's multi-class `not.toHaveClass` passes unless ALL are present.)
    expect(shrinkBlockers(region())).toEqual([]);
    expect(region()).toContainElement(orderRow());
    for (const above of [
      screen.getByPlaceholderText("Search order number"),
      screen.getByRole("button", { name: "Find any order" }),
      screen.getByText("1 to pack"),
    ]) {
      expect(region()).not.toContainElement(above);
      expect(above.compareDocumentPosition(region()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("PANEL-1: with every fold open, the stock-failed line and the truncated line showing, the region is still the list's only scroller", async () => {
    const user = userEvent.setup();
    queues["to-pack"] = listState({
      data: makeQueueListReply({
        orders: [
          ROW_9001,
          makeQueueRow({
            id: "p-1",
            orderNumber: "8001",
            bucket: "partly",
            deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 3, takenUnits: 1 }),
          }),
          makeQueueRow({
            id: "u-1",
            orderNumber: "8002",
            bucket: "unknown",
            deduction: makeQueueDeduction({ state: "unknown", reasons: ["match-error"], orderedUnits: 3, takenUnits: null, elsewhereUnits: null }),
          }),
        ],
        counts: { toPack: 1, partly: 1, older: 1, unknown: 1 },
        truncated: true,
      }),
    });
    queues.older = listState({
      data: makeQueueListReply({ orders: [makeQueueRow({ id: "o-1", orderNumber: "7001", bucket: "to-pack" })] }),
    });
    renderList({ stockFailed: true });
    for (const name of ["Couldn't check (1)", "Partly done (1)", "Older than a week (1)"]) {
      await user.click(screen.getByRole("button", { name }));
    }
    expect(orderRow("8001")).toBeInTheDocument();
    expect(orderRow("8002")).toBeInTheDocument();
    expect(orderRow("7001")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry loading stock" })).toBeInTheDocument();
    const listRoot = region().parentElement as HTMLElement;
    expect(scrollersUnder(listRoot)).toEqual([region()]);
    // The header row, the search, the stock-failed line, the truncated line and the region.
    expect(listRoot.children).toHaveLength(5);
    expect(shrinkableSiblingsOfRegion(listRoot)).toEqual([]);
    for (const row of ["8001", "8002", "7001"]) expect(region()).toContainElement(orderRow(row));
  });
});

describe("PANEL-1 FD1-1 — the shrink check catches every way a class drops a flex item's automatic minimum height", () => {
  it.each([
    "min-h-0", "md:min-h-0", "md:!min-h-0", "min-h-[44px]", "min-h-px", "md:min-h-[0px]", "max-lg:min-h-11",
    "overflow-hidden", "overflow-y-auto", "md:overflow-x-clip", "overflow-scroll",
    "truncate", "md:truncate", "line-clamp-2", "contain-strict",
    "[overflow:hidden]", "md:[min-height:0]", "data-[state=active]:overflow-hidden", "[contain:strict]", "[&:hover]:truncate",
  ])("flags %s", (token) => {
    expect(dropsAutoMinHeight(utilityOf(token))).toBe(true);
  });

  it.each(["flex", "md:flex", "shrink-0", "flex-1", "basis-48", "h-10", "max-h-[55dvh]", "md:max-h-none", "overflow-visible", "line-clamp-none", "space-y-2", "data-[state=active]:flex"])(
    "passes %s",
    (token) => {
      expect(dropsAutoMinHeight(utilityOf(token))).toBe(false);
    },
  );

  it("an inline style counts; the allowed child never does", () => {
    const root = document.createElement("div");
    const keep = document.createElement("div");
    keep.className = "overflow-y-auto md:min-h-48";
    const styled = document.createElement("p");
    styled.setAttribute("style", "min-height: 0");
    const plain = document.createElement("p");
    plain.className = "text-xs text-muted-foreground";
    root.append(plain, styled, keep);
    expect(shrinkableChildren(root, keep)).toEqual([styled]);
  });

  it("FD2-3: a child-targeting variant on the root reaches every child, so the root is reported", () => {
    for (const rootClass of ["space-y-2 md:flex md:*:min-h-0", "flex [&>*]:overflow-hidden", "md:*:truncate"]) {
      const root = document.createElement("div");
      root.className = rootClass;
      const keep = document.createElement("div");
      const plain = document.createElement("p");
      root.append(plain, keep);
      expect(shrinkableChildren(root, keep)).toEqual([root]);
    }
    const root = document.createElement("div");
    root.className = "space-y-2 md:flex md:min-h-0 md:flex-col *:text-xs";
    root.append(document.createElement("p"));
    expect(shrinkableChildren(root, document.createElement("div"))).toEqual([]);
  });

  it("FD2-1: the region's shrink blockers are read per class, under any variant", () => {
    const el = document.createElement("div");
    for (const cls of ["md:shrink-0", "shrink-0", "lg:flex-none", "md:!shrink-0", "flex-shrink-0", "[flex-shrink:0]"]) {
      el.className = `overflow-y-auto md:min-h-48 ${cls}`;
      expect(shrinkBlockers(el)).toEqual([cls]);
    }
    el.className = "max-h-[55dvh] space-y-1 overflow-y-auto md:max-h-none md:min-h-48 shrink";
    expect(shrinkBlockers(el)).toEqual([]);
  });
});

describe("M3-3 — the header: the count and the server's definition", () => {
  it("'N to pack', with the definition passed through as its help", () => {
    queues["to-pack"] = listState({
      data: makeQueueListReply({
        orders: [ROW_9001, makeQueueRow({ id: "ord-2", orderNumber: "9002" })],
        counts: { toPack: 7, partly: 0, older: 3, unknown: 0 },
      }),
    });
    renderList();
    expect(screen.getByText("7 to pack")).toBeInTheDocument();
    expect(screen.getByText(FIXTURE_DEFINITIONS.toPack)).toBeInTheDocument();
  });
});

describe("M3-3 — a row", () => {
  it("number and customer (muted), then the store, 'N units' (orderedUnits) and the age; no status word for Processing", () => {
    jest.useFakeTimers({ now: new Date("2026-11-24T12:00:00.000Z") });
    queues["to-pack"] = listState({
      data: makeQueueListReply({
        orders: [
          makeQueueRow({
            id: "ord-1",
            orderNumber: "9001",
            store: { integrationId: "int-1", name: "Awake" },
            createdAt: "2026-11-24T09:00:00.000Z",
            lineCount: 3,
            // F3 S1R-a (plan F8 amendment 2): "N units" is the owner's
            // orderedUnits, never unitCount (which double-counts a WPC parent).
            unitCount: 9,
            deduction: makeQueueDeduction({ orderedUnits: 7 }),
            customerName: "Ada L",
          }),
        ],
      }),
    });
    renderList();
    const row = orderRow();
    expect(within(row).getByTitle("Awake")).toBeInTheDocument();
    expect(row).toHaveTextContent("7 units");
    expect(row).not.toHaveTextContent("9 units");
    expect(row).not.toHaveTextContent(/lines?\b/);
    expect(row).toHaveTextContent("3 h ago");
    expect(within(row).getByText("Ada L")).toHaveClass("text-muted-foreground");
    expect(row).not.toHaveTextContent("Processing");
    expect(row).toHaveClass("min-h-[44px]");
  });

  it("the status word when it is not Processing or Completed in Woo; an item not set up drops the units and shows the pill (FV-2)", () => {
    queues["to-pack"] = listState({
      data: makeQueueListReply({
        orders: [
          makeQueueRow({
            id: "a",
            orderNumber: "A1",
            nativeStatus: "out-delivery",
            deduction: makeQueueDeduction({ orderedUnits: 4, untrackedLines: 2 }),
          }),
          makeQueueRow({ id: "b", orderNumber: "B1", nativeStatus: "completed", deduction: makeQueueDeduction({ orderedUnits: 1 }) }),
        ],
      }),
    });
    renderList();
    expect(orderRow("A1")).toHaveTextContent("Out for delivery");
    expect(orderRow("A1")).toHaveTextContent("2 items not set up");
    expect(orderRow("A1")).not.toHaveTextContent(/\bunits?\b/);
    // F3 S1R-a (plan F8): on the main list "Completed in Woo" is not news.
    expect(orderRow("B1")).not.toHaveTextContent("Completed in Woo");
    expect(orderRow("B1")).toHaveTextContent("1 unit");
    expect(orderRow("B1")).not.toHaveTextContent("not set up");
  });

  it("the open in flight: its row reads 'Opening…', the others 'Open'", () => {
    queues["to-pack"] = listState({
      data: makeQueueListReply({ orders: [ROW_9001, makeQueueRow({ id: "ord-2", orderNumber: "9002" })] }),
    });
    renderList({ opening: { orderId: "ord-2", orderNumber: "9002" } });
    expect(orderRow("9002")).toHaveTextContent("Opening…");
    expect(orderRow("9002")).toHaveAttribute("aria-busy", "true");
    expect(orderRow("9001")).toHaveTextContent("Open");
    expect(orderRow("9001")).not.toHaveTextContent("Opening…");
  });
});

describe("M3-3 — formatAge (pure; F3 S1R-a plan F8's forms)", () => {
  const NOW = new Date("2026-11-24T12:00:00.000Z");
  it.each<[string, string]>([
    ["2026-11-24T12:00:00.000Z", "just now"],
    ["2026-11-24T11:59:01.000Z", "just now"],
    ["2026-11-24T12:05:00.000Z", "just now"], // in the future: a clock skew
    ["2026-11-24T11:59:00.000Z", "1 min ago"],
    ["2026-11-24T11:01:00.000Z", "59 min ago"],
    ["2026-11-24T11:00:00.000Z", "1 h ago"],
    ["2026-11-23T12:00:01.000Z", "23 h ago"],
    ["2026-11-23T12:00:00.000Z", "1 day ago"],
    ["2026-11-22T12:00:01.000Z", "1 day ago"],
    ["2026-11-22T12:00:00.000Z", "2 days ago"],
    ["2026-11-17T12:00:00.000Z", "7 days ago"],
    ["not a date", ""],
  ])("%s -> %j", (createdAt, expected) => {
    expect(formatAge(createdAt, NOW)).toBe(expected);
  });
});

describe("M3-3 — the folds", () => {
  const PARTLY_ROW = makeQueueRow({
    id: "p-1",
    orderNumber: "8001",
    bucket: "partly",
    deduction: makeQueueDeduction({ state: "partly", reasons: ["owed", "untracked-lines"], orderedUnits: 5, takenUnits: 2, untrackedLines: 1 }),
  });
  const UNKNOWN_ROW = makeQueueRow({
    id: "u-1",
    orderNumber: "8002",
    bucket: "unknown",
    deduction: makeQueueDeduction({ state: "unknown", reasons: ["match-error"], orderedUnits: 3, takenUnits: null, elsewhereUnits: null }),
  });

  beforeEach(() => {
    queues["to-pack"] = listState({
      data: makeQueueListReply({
        orders: [ROW_9001, PARTLY_ROW, UNKNOWN_ROW],
        counts: { toPack: 1, partly: 1, older: 4, unknown: 1 },
      }),
    });
  });

  it("Partly done (N): collapsed, `aria-expanded` and `hidden`, its definition showing; open, its row says what is still to pack", async () => {
    const user = userEvent.setup();
    renderList();
    const toggle = screen.getByRole("button", { name: "Partly done (1)" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const panel = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(panel).not.toBeVisible();
    // F3 S1R-a (plan F8): the definition shows without expanding, between the
    // fold's button and its region, outside the button's name.
    expect(toggle.nextElementSibling).toHaveTextContent(FIXTURE_DEFINITIONS.partly);
    expect(toggle.nextElementSibling).toBeVisible();
    expect(toggle.nextElementSibling!.nextElementSibling).toBe(panel);
    expect(screen.queryByRole("button", { name: /#8001/ })).toBeNull();
    // The main list holds only the To pack rows.
    expect(within(region()).getAllByRole("button", { name: /Open$/ })).toHaveLength(1);

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel).toBeVisible();
    // owed 3 (5 ordered, 2 taken) and one item not set up: the line names both,
    // so the row has no pill of its own.
    expect(orderRow("8001")).toHaveTextContent("Some taken out · 3 still to pack · 1 item not set up");
    expect(within(orderRow("8001")).queryByTestId("to-pack-row-pill")).toBeNull();
    // F3 S1R-a (spec §15.1): the unknown row is never in Partly done.
    expect(within(panel).queryByRole("button", { name: /#8002/ })).toBeNull();
  });

  it("[FR2 FD1-4, superseded by F3 S1R-a] a Partly row with units taken out outside its lines: its line is the owed line, and no list row says 'taken out' elsewhere", async () => {
    const user = userEvent.setup();
    const ELSEWHERE_ROW = makeQueueRow({
      id: "p-2",
      orderNumber: "8003",
      bucket: "partly",
      deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 3, takenUnits: 0, elsewhereUnits: 2 }),
    });
    queues["to-pack"] = listState({
      data: makeQueueListReply({ orders: [ROW_9001, PARTLY_ROW, ELSEWHERE_ROW], counts: { toPack: 1, partly: 2, older: 0, unknown: 0 } }),
    });
    renderList();
    await user.click(screen.getByRole("button", { name: "Partly done (2)" }));
    expect(within(orderRow("8003")).getByText("Some taken out · 3 still to pack")).toBeInTheDocument();
    // Spec §15.2: NO "Already taken out" pill on list rows; the band says it once the order is open.
    expect(orderRow("8003")).not.toHaveTextContent(/already taken out|outside its lines/i);
    expect(within(orderRow("8003")).queryByTestId("to-pack-row-pill")).toBeNull();
  });

  it("Couldn't check (N): its own fold, before Partly done, its count in a warning tone and its definition showing", async () => {
    const user = userEvent.setup();
    renderList();
    const toggle = screen.getByRole("button", { name: "Couldn't check (1)" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // FR1 OC-6: the cart's amber, not the bare text-warning-foreground (near-black in light mode).
    expect(screen.getByTestId("unknown-fold-count")).toHaveClass("text-amber-700", "dark:text-amber-400");
    expect(screen.getByTestId("unknown-fold-count")).not.toHaveClass("text-warning-foreground");
    expect(screen.getByTestId("unknown-fold-count")).toHaveTextContent("(1)");
    expect(toggle.nextElementSibling).toHaveTextContent(FIXTURE_DEFINITIONS.unknown);
    expect(toggle.nextElementSibling).toBeVisible();
    const partly = screen.getByRole("button", { name: "Partly done (1)" });
    expect(toggle.compareDocumentPosition(partly) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(toggle);
    const panel = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(panel).toBeVisible();
    // An unknown row: store · age, the pill, and no row line.
    expect(orderRow("8002")).toHaveTextContent("Couldn't check");
    expect(orderRow("8002")).not.toHaveTextContent(/Some taken out|still to pack|\bunits?\b/);
  });

  it("Older than a week (N): its read is enabled on the FIRST expand only, and stays enabled", async () => {
    const user = userEvent.setup();
    renderList();
    const toggle = screen.getByRole("button", { name: "Older than a week (4)" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(queueCalls.filter((c) => c.view === "older").every((c) => !c.enabled)).toBe(true);

    queues.older = listState({
      data: makeQueueListReply({ orders: [makeQueueRow({ id: "o-1", orderNumber: "7001", bucket: "to-pack" })] }),
    });
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(queueCalls.filter((c) => c.view === "older").at(-1)!.enabled).toBe(true);
    expect(orderRow("7001")).toBeInTheDocument();
    expect(screen.getByText(FIXTURE_DEFINITIONS.older)).toBeVisible();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(queueCalls.filter((c) => c.view === "older").at(-1)!.enabled).toBe(true);
  });

  it("older, empty: 'Nothing older to pack'", async () => {
    const user = userEvent.setup();
    queues.older = listState({ data: makeQueueListReply({ orders: [] }) });
    renderList();
    await user.click(screen.getByRole("button", { name: "Older than a week (4)" }));
    expect(screen.getByText("Nothing older to pack")).toBeVisible();
  });
});

describe("M3-3 — the states", () => {
  it("loading: skeleton rows, no 'Nothing to pack'", () => {
    queues["to-pack"] = listState({ isLoading: true, isFetching: true });
    renderList();
    expect(region().querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);
    expect(screen.queryByText(/Nothing to pack/)).toBeNull();
  });

  it("empty: 'Nothing to pack from the last 7 days' (§15.2), with Find any order above", () => {
    queues["to-pack"] = listState({ data: makeQueueListReply({ orders: [], counts: { toPack: 0, partly: 0, older: 0, unknown: 0 } }) });
    renderList();
    expect(screen.getByText("Nothing to pack from the last 7 days")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Find any order" })).toBeInTheDocument();
    expect(screen.getByText("0 to pack")).toBeInTheDocument();
  });

  it("error with no data (I5): 'Couldn't load the queue' and 'Retry loading the queue', never an empty list", async () => {
    const user = userEvent.setup();
    queues["to-pack"] = listState({ isError: true });
    renderList();
    expect(screen.getByText("Couldn't load the queue")).toBeInTheDocument();
    expect(screen.queryByText(/Nothing to pack/)).toBeNull();
    expect(screen.queryByText(/to pack$/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Retry loading the queue" }));
    expect(queues["to-pack"].refetch).toHaveBeenCalledTimes(1);
  });

  it("error with data: the rows stay, with 'Queue as of HH:MM · couldn't refresh' from generatedAt", () => {
    const reply = makeQueueListReply({ orders: [ROW_9001] });
    queues["to-pack"] = listState({ data: reply, isError: true });
    renderList();
    const time = new Date(reply.generatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    expect(screen.getByText(`Queue as of ${time} · couldn't refresh`)).toBeInTheDocument();
    expect(orderRow()).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Retry loading the queue" })).toBeNull();
  });

  it("no memberships: the house note, no counts", () => {
    queues["to-pack"] = listState({ data: makeNoMembershipsListReply() });
    renderList();
    expect(screen.getByText("You aren't a member of any store yet. Ask an admin to add you.")).toBeInTheDocument();
    expect(screen.queryByText(/to pack$/)).toBeNull();
    expect(screen.queryByText(/Nothing to pack/)).toBeNull();
  });

  it("truncated: the lower-bound line", () => {
    queues["to-pack"] = listState({
      data: makeQueueListReply({ orders: [ROW_9001], truncated: true, countsAreLowerBounds: true }),
    });
    renderList();
    expect(screen.getByText("Showing the newest 1,000 orders; counts are at least these numbers")).toBeInTheDocument();
  });

  it("not truncated: no such line", () => {
    renderList();
    expect(screen.queryByText(/Showing the newest 1,000 orders/)).toBeNull();
  });

  it("OC-9: the three Retry buttons have distinct names", () => {
    queues["to-pack"] = listState({ isError: true });
    renderList({
      stockFailed: true,
      openError: { orderId: "gone", orderNumber: "9100", message: "Couldn't open #9100" },
    });
    const names = screen
      .getAllByRole("button")
      .map((b) => b.textContent ?? "")
      .filter((t) => t.startsWith("Retry"));
    expect(names.sort()).toEqual(["Retry loading stock", "Retry loading the queue", "Retry opening #9100"].sort());
  });
});

describe("F3 S1 FR1 (CR1-6) — a read with nothing to show is never a blank region", () => {
  it("paused (offline) before the first read: 'Waiting for a connection…', no skeleton, no failure", () => {
    queues["to-pack"] = listState({ isPending: true, fetchStatus: "paused" });
    renderList();
    expect(within(region()).getByText("Waiting for a connection…")).toBeInTheDocument();
    expect(region().querySelectorAll(".animate-pulse")).toHaveLength(0);
    expect(screen.queryByText("Couldn't load the queue")).toBeNull();
  });

  it("paused after a failure (no data): still 'Waiting for a connection…', not the failure", () => {
    queues["to-pack"] = listState({ isError: true, fetchStatus: "paused" });
    renderList();
    expect(screen.getByText("Waiting for a connection…")).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load the queue")).toBeNull();
  });

  it("pending and idle (isLoading false): the skeleton, never nothing", () => {
    queues["to-pack"] = listState({ isPending: true, isLoading: false, fetchStatus: "idle" });
    renderList();
    expect(region().querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);
    expect(region().textContent).toBe("");
  });

  it("the Older fold, opened while offline: waiting, not blank", async () => {
    const user = userEvent.setup();
    queues["to-pack"] = listState({ data: makeQueueListReply({ orders: [ROW_9001], counts: { toPack: 1, partly: 0, older: 2, unknown: 0 } }) });
    queues.older = listState({ isPending: true, fetchStatus: "paused" });
    renderList();
    await user.click(screen.getByRole("button", { name: "Older than a week (2)" }));
    expect(screen.getByText("Waiting for a connection…")).toBeVisible();
  });

  it("Show all, offline: waiting, not blank", async () => {
    const user = userEvent.setup();
    allQueue = allStateOf({ isPending: true, fetchStatus: "paused" });
    renderList();
    await user.click(screen.getByRole("button", { name: "Find any order" }));
    expect(within(region()).getByText("Waiting for a connection…")).toBeInTheDocument();
  });

  it("Show all, pending: the skeleton", async () => {
    const user = userEvent.setup();
    allQueue = allStateOf({ isPending: true, isFetching: true, isLoading: true });
    renderList();
    await user.click(screen.getByRole("button", { name: "Find any order" }));
    expect(region().querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);
  });
});

describe("F3 S1 FR1 (OC-5) — the session ended (a 401 or 403 on the list read)", () => {
  const SESSION_ENDED = "Your session has ended. Sign in again to continue.";

  it("rows on screen: the sentence IN PLACE OF the stale line", () => {
    const reply = makeQueueListReply({ orders: [ROW_9001] });
    queues["to-pack"] = listState({ data: reply, isError: true, sessionEnded: true });
    renderList();
    expect(screen.getByText(SESSION_ENDED)).toBeInTheDocument();
    expect(screen.queryByText(/couldn't refresh/)).toBeNull();
    expect(orderRow()).toBeInTheDocument();
    // F3 PANEL-1 (FD2-2): over rows it is a direct child of the list's flex
    // column and keeps its content height; only the region shrinks.
    const listRoot = region().parentElement as HTMLElement;
    expect(screen.getByText(SESSION_ENDED).parentElement).toBe(listRoot);
    expect(shrinkableChildren(listRoot, region())).toEqual([]);
  });

  it("nothing loaded: the sentence in place of the failure, and no Retry (a retry cannot work)", () => {
    queues["to-pack"] = listState({ isError: true, sessionEnded: true });
    renderList();
    expect(within(region()).getByText(SESSION_ENDED)).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load the queue")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry loading the queue" })).toBeNull();
  });

  it("a failure that is not the session keeps its own line (control)", () => {
    const reply = makeQueueListReply({ orders: [ROW_9001] });
    queues["to-pack"] = listState({ data: reply, isError: true, sessionEnded: false });
    renderList();
    expect(screen.queryByText(SESSION_ENDED)).toBeNull();
    expect(screen.getByText(/couldn't refresh/)).toBeInTheDocument();
  });

  it("Show all and the Older fold say it the same way", async () => {
    const user = userEvent.setup();
    queues["to-pack"] = listState({ data: makeQueueListReply({ orders: [ROW_9001], counts: { toPack: 1, partly: 0, older: 1, unknown: 0 } }) });
    queues.older = listState({ isError: true, sessionEnded: true });
    renderList();
    await user.click(screen.getByRole("button", { name: "Older than a week (1)" }));
    expect(screen.getByText(SESSION_ENDED)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retry loading the queue" })).toBeNull();

    allQueue = allStateOf({ isError: true, sessionEnded: true });
    await user.click(screen.getByRole("button", { name: "Find any order" }));
    expect(within(region()).getByText(SESSION_ENDED)).toBeInTheDocument();
  });

  it("an open error that cannot be retried shows its sentence with no Retry", () => {
    renderList({
      openError: { orderId: "ord-1", orderNumber: "9001", message: SESSION_ENDED, canRetry: false },
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(SESSION_ENDED);
    expect(within(alert).queryByRole("button")).toBeNull();
  });
});

describe("M3-3 (G2s-9) — the search", () => {
  const PARTLY_ROW = makeQueueRow({
    id: "p-1",
    orderNumber: "8001",
    bucket: "partly",
    deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], orderedUnits: 2, takenUnits: 1 }),
  });

  /** Type, then let the 300 ms debounce pass. */
  const typeSearch = (text: string) => {
    fireEvent.change(screen.getByPlaceholderText("Search order number"), { target: { value: text } });
    act(() => {
      jest.advanceTimersByTime(300);
    });
  };

  beforeEach(() => {
    jest.useFakeTimers();
    queues["to-pack"] = listState({
      data: makeQueueListReply({
        orders: [ROW_9001, makeQueueRow({ id: "ord-2", orderNumber: "9002" }), PARTLY_ROW],
        counts: { toPack: 2, partly: 1, older: 0, unknown: 0 },
      }),
    });
  });

  it("filters the loaded rows by order number after 300 ms, with no new read", () => {
    renderList();
    fireEvent.change(screen.getByPlaceholderText("Search order number"), { target: { value: "9002" } });
    // Not yet: the debounce holds the list for 300 ms.
    expect(screen.getByRole("button", { name: /#9001/ })).toBeInTheDocument();
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(screen.queryByRole("button", { name: /#9001/ })).toBeNull();
    expect(orderRow("9002")).toBeInTheDocument();
    // The To pack read never carries the search (no key churn), and nothing fell through.
    expect(allCalls.every((c) => !c.enabled)).toBe(true);
  });

  it("a hit inside Partly auto-expands it", () => {
    renderList();
    const toggle = screen.getByRole("button", { name: "Partly done (1)" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    typeSearch("8001");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(orderRow("8001")).toBeVisible();
  });

  it("no hit in To pack: falls through to view=all with the search, under 'Found in all orders'", () => {
    allQueue = allStateOf({
      data: pagesOf(
        makeQueueAllReply({
          orders: [makeQueueAllRow({ id: "x-1", orderNumber: "5555", nativeStatus: "completed", deductionWord: "deducted" })],
        })
      ),
    });
    renderList();
    typeSearch("5555");
    expect(allCalls.at(-1)).toEqual({ search: "5555", enabled: true });
    expect(screen.getByText("Found in all orders")).toBeInTheDocument();
    expect(orderRow("5555")).toHaveTextContent("Done");
    expect(orderRow("5555")).toHaveTextContent("Completed in Woo");
  });

  it("no hit anywhere: 'No order matches \"<text>\"'", () => {
    allQueue = allStateOf({ data: pagesOf(makeQueueAllReply({ orders: [] })) });
    renderList();
    typeSearch("nope");
    expect(screen.getByText('No order matches "nope"')).toBeInTheDocument();
  });

  it("clearing the search puts the To pack rows back", () => {
    allQueue = allStateOf({ data: pagesOf(makeQueueAllReply({ orders: [] })) });
    renderList();
    typeSearch("nope");
    typeSearch("");
    expect(orderRow("9001")).toBeInTheDocument();
    expect(screen.queryByText("Found in all orders")).toBeNull();
  });
});

describe("M3-3 — Show all (F3 S1R-a: Find any order)", () => {
  it("toggles 'Find any order' <-> 'Back to To pack', and shows each row's status word and ONE answer word", async () => {
    const user = userEvent.setup();
    allQueue = allStateOf({
      data: pagesOf(
        makeQueueAllReply({
          orders: [
            makeQueueAllRow({ id: "a", orderNumber: "A1", deductionWord: "deducted" }),
            makeQueueAllRow({ id: "b", orderNumber: "B1", deductionWord: "partly" }),
            makeQueueAllRow({ id: "c", orderNumber: "C1", deductionWord: "not-deducted", beforeLinking: true }),
            makeQueueAllRow({ id: "d", orderNumber: "D1", deductionWord: "not-deducted" }),
            makeQueueAllRow({ id: "e", orderNumber: "E1", deductionWord: "unknown" }),
            makeQueueAllRow({ id: "f", orderNumber: "F1", deductionWord: "not-eligible", nativeStatus: "refunded" }),
          ],
        })
      ),
    });
    renderList();
    await user.click(screen.getByRole("button", { name: "Find any order" }));
    expect(allCalls.at(-1)).toEqual({ search: "", enabled: true });
    expect(screen.getByRole("button", { name: "Back to To pack" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /#9001/ })).toBeNull();

    expect(orderRow("A1")).toHaveTextContent("Done");
    expect(orderRow("A1")).toHaveTextContent("Processing");
    expect(orderRow("B1")).toHaveTextContent("Partly done");
    expect(orderRow("C1")).toHaveTextContent("Nothing taken out (before order linking)");
    expect(orderRow("D1")).toHaveTextContent("Nothing taken out");
    expect(orderRow("D1")).not.toHaveTextContent("before order linking");
    expect(orderRow("E1")).toHaveTextContent("Couldn't check");
    // not-eligible: the answer word comes from the status gate (refunded is
    // cancelled). [FR1 OC-4, REVERSED] the status word shows unless it would
    // REPEAT the answer word: "Refunded" is news beside "Cancelled" (it was
    // hidden before FR1).
    expect(orderRow("F1")).toHaveTextContent("Cancelled");
    expect(orderRow("F1")).toHaveTextContent("Refunded");
    expect(orderRow("F1").textContent!.match(/Cancelled/g)).toHaveLength(1);
    expect(orderRow("F1")).not.toHaveTextContent(/Done|Nothing taken out|Partly done|Couldn't check/);
    // Every row opens; the gates apply at the cart.
    expect(orderRow("F1")).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Back to To pack" }));
    expect(orderRow("9001")).toBeInTheDocument();
  });

  it("'Load more' pages", async () => {
    const user = userEvent.setup();
    allQueue = allStateOf({
      data: pagesOf(makeQueueAllReply({ orders: [makeQueueAllRow({ id: "a", orderNumber: "A1" })], hasMore: true, nextCursor: "a" })),
      hasNextPage: true,
    });
    renderList();
    await user.click(screen.getByRole("button", { name: "Find any order" }));
    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(allQueue.fetchNextPage).toHaveBeenCalledTimes(1);
  });
});

describe("M3-3 (R2-8) — the open error sits under its row, outside the row's button", () => {
  it("the message and 'Retry opening #N', which calls onRetryOpen", async () => {
    const user = userEvent.setup();
    queues["to-pack"] = listState({
      data: makeQueueListReply({ orders: [ROW_9001, makeQueueRow({ id: "ord-2", orderNumber: "9002" })] }),
    });
    const { onRetryOpen } = renderList({
      openError: { orderId: "ord-2", orderNumber: "9002", message: "Couldn't open #9002" },
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Couldn't open #9002");
    expect(alert.closest("button")).toBeNull();
    expect(orderRow("9002")).not.toContainElement(alert);
    // Under THAT row: after it, and before the next one.
    expect(orderRow("9002").compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    await user.click(within(alert).getByRole("button", { name: "Retry opening #9002" }));
    expect(onRetryOpen).toHaveBeenCalledTimes(1);
  });

  it("a row no longer on screen still gets its error, once, at the top of the list", () => {
    renderList({ openError: { orderId: "gone", orderNumber: "9100", message: "This order isn't available to you" } });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent("This order isn't available to you");
    expect(region()).toContainElement(screen.getByRole("alert"));
  });

  it("no error, no alert", () => {
    renderList();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("[FR2 FD1-5] the cart refusal cannot be retried either: its sentence, no Retry", () => {
    const CART_IN_THE_WAY = "Clear or complete the cart before opening an order.";
    renderList({
      openError: { orderId: "ord-1", orderNumber: "9001", message: CART_IN_THE_WAY, canRetry: false },
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(CART_IN_THE_WAY);
    expect(within(alert).queryByRole("button")).toBeNull();
  });
});

// ===========================================================================
// Undo fulfilment M3 (plan 2026-12-07-undo-fulfilment U-7, UF-G1R-3): THE
// THREADING. The list hands `onUndoFulfilmentDone` to the banner's Order
// details panel exactly as it hands `onRecheckOrderFacts`, so a done undo from
// the panel's dialog reaches the page's rebuild with the order's id. The real
// panel and dialog, over a fetch stub (only these cases mount reads, so only
// they render with a query client).
// ===========================================================================

describe("[M3, U-7] the banner's Order details panel gets onUndoFulfilmentDone", () => {
  // The queue hooks' module is mocked above; the panel's and the dialog's reads take their clock from it.
  const queueModule = jest.requireMock("@/hooks/use-workbench-queue") as Record<string, unknown>;

  const SELECTED: SelectedExternalOrder = {
    id: "ord-1",
    orderNumber: "9001",
    customerName: "Ada L",
    builtAtLocationId: 1,
    builtCartCount: 1,
    builtLinesByProduct: {},
    builtFacts: null,
    storeName: "Advanced Research Pep",
  };
  const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
  const EXPLAIN = {
    scope: "ok",
    generatedAt: "2026-12-07T10:00:00.000Z",
    orderId: "ord-1",
    truncated: false,
    movements: [
      {
        batchId: "b-fulfil",
        at: "2026-12-07T09:00:00.000Z",
        path: "fulfil",
        pathSource: "recorded",
        products: [{ productId: 501, name: "Widget 10mg", out: 3, back: 0 }],
        movedBy: { username: "packer1" },
        movedByUnavailable: null,
      },
    ],
  };
  const UNDO_READ = {
    scope: "ok",
    generatedAt: "2026-12-07T10:00:00.000Z",
    orderId: "ord-1",
    orderNumber: "9001",
    storeName: "Advanced Research Pep",
    cancelled: false,
    lines: [
      { itemId: "l-1", lineName: "Widget 10mg", productId: 501, productName: "Widget 10mg", components: null, locationId: 1, locationName: "Main", maxUnits: 3, isBundle: false },
    ],
    refused: [],
    manualLeg: { units: 0 },
  };

  let fetchMock: jest.Mock;
  let meta: HTMLMetaElement;
  const savedFetch = global.fetch;
  beforeEach(() => {
    queueModule.QUEUE_READ_TIMEOUT_MS = 15_000;
    meta = document.createElement("meta");
    meta.name = "csrf-token";
    meta.content = "tok-1";
    document.head.appendChild(meta);
    fetchMock = jest.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u === "/api/workbench/explain?orderId=ord-1") return json(EXPLAIN);
      if (u === "/api/orders/ord-1/undo-fulfilment") return json(UNDO_READ);
      if (u === "/api/orders/ord-1/unfulfill" && init?.method === "POST") {
        return json({ success: true, restored: [{ itemId: "l-1", productId: 501, quantity: 3, locationId: 1 }], skipped: [], ledgerChecked: true });
      }
      throw new Error(`unexpected fetch ${u}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    delete queueModule.QUEUE_READ_TIMEOUT_MS;
    meta.remove();
    global.fetch = savedFetch;
  });

  function renderWithClient(over: Partial<Props>) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const props: Props = {
      selectedOrder: SELECTED,
      onClear: jest.fn(),
      onOrderSelected: jest.fn(),
      opening: null,
      openError: null,
      onRetryOpen: jest.fn(),
      noLocation: false,
      locationList: LOADED_LIST,
      stockLoading: false,
      stockFailed: false,
      onRetryStock: jest.fn(),
      onRecheckOrderFacts: jest.fn(async () => true),
      ...over,
    };
    render(
      <QueryClientProvider client={client}>
        <ToPackList {...props} />
      </QueryClientProvider>
    );
    return props;
  }

  it("a done undo from the panel's dialog calls it ONCE with the order's id", async () => {
    const user = userEvent.setup();
    const onUndoFulfilmentDone = jest.fn(async (_orderId: string) => undefined);
    renderWithClient({ onUndoFulfilmentDone });

    await user.click(screen.getByRole("button", { name: "Details" }));
    const undo = await screen.findByRole("button", { name: "Undo fulfilment…" });
    await user.click(undo);
    const confirm = await screen.findByRole("button", { name: "Put back 3 units" });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(onUndoFulfilmentDone).toHaveBeenCalledTimes(1));
    expect(onUndoFulfilmentDone).toHaveBeenCalledWith("ord-1");
    const posts = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String((posts[0][1] as RequestInit).body)).notes).toBe("Undone from the workbench");
  });

  it("without it, the panel offers no 'Undo fulfilment…' (nothing would rebuild the cart)", async () => {
    const user = userEvent.setup();
    renderWithClient({});
    await user.click(screen.getByRole("button", { name: "Details" }));
    await screen.findByText(/completing the order/);
    expect(screen.queryByRole("button", { name: "Undo fulfilment…" })).toBeNull();
  });
});
