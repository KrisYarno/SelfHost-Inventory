/** @jest-environment jsdom */
//
// Facelift F3 S1R-a (spec §15.7 "a string-to-gating-field table"; plan A3) —
// EVERY STRING NAMES THE FIELD THAT SHOWS IT, AND A NULL OR ABSENT FIELD NEVER
// SHOWS ITS STRING.
//
// The table below is data: one row per string the To pack screen and the
// opened order show from a fact. Each row names its field, renders the real
// component once with the field set (the string shows) and once per way the
// field can be missing or off (the string does not). "Absent" is the rollback
// skew's shape (an S1 server sends no `owedUnits`, no `counts.unknown`, no
// `definitions.unknown`); "null" is the owner's "couldn't say".
//
// The list strings render `ToPackList` (queue hooks mocked at the module edge);
// the opened order's render `OrderList` over the real zustand store.

import * as React from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import type { QueueAllReply, QueueListReply, QueueRow } from "@/types/workbench-queue";
import type { OrderItem, SelectedExternalOrder, UnmappedExternalItem } from "@/types/workbench";
import type { OrderDeduction } from "@/lib/reconciliation/order-deduction-state";
import type { ProductWithQuantity } from "@/types/product";
import {
  makeQueueAllReply,
  makeQueueAllRow,
  makeQueueDeduction,
  makeQueueListReply,
  makeQueueRow,
} from "../../fixtures/workbench-queue";

jest.mock("sonner", () => ({
  toast: { error: jest.fn(), warning: jest.fn(), success: jest.fn(), message: jest.fn(), info: jest.fn() },
}));

// ---------------------------------------------------------------------------
// The queue hooks (the list suite's harness, reduced)
// ---------------------------------------------------------------------------

type ListState = {
  data: QueueListReply | undefined;
  isLoading: boolean;
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  fetchStatus: "idle";
  sessionEnded: boolean;
  refetch: jest.Mock;
};
const listState = (data?: QueueListReply): ListState => ({
  data,
  isLoading: false,
  isPending: data === undefined,
  isError: false,
  isFetching: false,
  fetchStatus: "idle",
  sessionEnded: false,
  refetch: jest.fn(),
});
const allState = (pages?: QueueAllReply[]) => ({
  ...listState(),
  data: pages ? { pages, pageParams: pages.map(() => null) } : undefined,
  isPending: pages === undefined,
  fetchNextPage: jest.fn(),
  hasNextPage: false,
});

let toPackData: QueueListReply | undefined;
let allPages: QueueAllReply[] | undefined;

jest.mock("@/hooks/use-workbench-queue", () => ({
  SESSION_ENDED_SENTENCE: jest.requireActual("@/hooks/use-workbench-queue").SESSION_ENDED_SENTENCE,
  useWorkbenchQueue: ({ view, enabled }: { view: string; enabled: boolean }) =>
    enabled && view === "to-pack" ? listState(toPackData) : listState(),
  useWorkbenchQueueAll: ({ enabled }: { enabled: boolean }) => (enabled ? allState(allPages) : allState()),
}));

jest.mock("@/hooks/use-to-pack-companies", () => ({
  useToPackCompanies: () => ({ ready: true, companies: null, list: [], loadFailed: false, chosen: [], setChosen: () => undefined }),
}));

import { ToPackList } from "@/components/workbench/to-pack-list";
import { OrderList } from "@/components/workbench/order-list";
import { useWorkbench } from "@/hooks/use-workbench";

// ---------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------

const NOW = new Date("2026-11-24T12:00:00.000Z");

function renderList(selectedOrder: SelectedExternalOrder | null = null) {
  render(
    <ToPackList
      selectedOrder={selectedOrder}
      onClear={jest.fn()}
      onOrderSelected={jest.fn()}
      opening={null}
      openError={null}
      onRetryOpen={jest.fn()}
      noLocation={false}
      locationList={{ isLoading: false, loadFailed: false, count: 1 }}
      stockLoading={false}
      stockFailed={false}
      onRetryStock={jest.fn()}
    />
  );
}

/** Renders a list reply and opens every fold, so every row is on screen. */
function list(orders: QueueRow[], over: Partial<QueueListReply> = {}) {
  toPackData = makeQueueListReply({ orders, ...over });
  renderList();
  for (const fold of screen.queryAllByRole("button", { name: /^(Couldn't check|Partly done) \(/ })) {
    act(() => fold.click());
  }
}

/** Renders one Find any order page. */
function findAny(rows: QueueAllReply["orders"]) {
  toPackData = makeQueueListReply({ orders: [] });
  allPages = [makeQueueAllReply({ orders: rows })];
  renderList();
  act(() => screen.getByRole("button", { name: "Find any order" }).click());
}

/** A deduction with one field removed: the rollback skew's shape. */
function without<T extends object>(value: T, key: string): T {
  const copy = { ...value } as Record<string, unknown>;
  delete copy[key];
  return copy as unknown as T;
}

const partlyRow = (deduction: Partial<QueueRow["deduction"]>) =>
  makeQueueRow({
    id: "p",
    orderNumber: "2001",
    bucket: "partly",
    deduction: { ...makeQueueDeduction({ state: "partly", reasons: ["owed"], takenUnits: 1, owedUnits: 3 }), ...deduction },
  });
const toPackRow = (over: Partial<QueueRow> = {}) => makeQueueRow({ id: "t", orderNumber: "1001", ...over });

const orderDeduction = (over: Partial<OrderDeduction> = {}): OrderDeduction => ({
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
const selected = (deduction: OrderDeduction | undefined): SelectedExternalOrder => ({
  id: "ord-1",
  orderNumber: "9001",
  builtAtLocationId: 1,
  builtCartCount: 1,
  // F3 S1R-a FR2: the build's stamps (mechanical). `cart()` holds the build's
  // one line of product 501. FR3 (QA2-1): the built facts are the deduction's,
  // as `selectExternalOrder` stamps them, so the same facts are never
  // "changed" and an order with known facts keeps its instruction.
  builtLinesByProduct: { 501: 1 },
  builtFacts:
    deduction && deduction.state !== "unknown"
      ? { takenUnits: deduction.takenUnits, elsewhereUnits: deduction.elsewhereUnits, owedUnits: deduction.owedUnits }
      : null,
  status: "processing",
  nativeStatus: "processing",
  deduction,
});

/** The opened order's banner, with the build's skipped lines in the store (FR1 CR-6). */
function banner(deduction: OrderDeduction | undefined, skipped: UnmappedExternalItem[]) {
  act(() => {
    useWorkbench.setState({ unmappedExternalItems: skipped });
  });
  renderList(selected(deduction));
}
const NOT_SET_UP: UnmappedExternalItem = { name: "Mystery 5mg", quantity: 1, externalProductId: "wc-1", class: "unmapped" };
const LINKED_TO_NOTHING: UnmappedExternalItem = { name: "Orphan 10mg", quantity: 1, externalProductId: "wc-2", class: "link-without-product" };
const BUNDLE_LINE: UnmappedExternalItem = { name: "Kit", quantity: 1, isBundle: true, class: "bundle" };

/** The opened order's cart: one store-order line of product 501, cart 3 (`null`: no neededQuantity). */
function cart(deduction: OrderDeduction | undefined, neededQuantity: number | null = 3) {
  const item: OrderItem = {
    product: { id: 501, name: "Widget", currentQuantity: 10 } as unknown as ProductWithQuantity,
    quantity: 3,
    fulfillmentItemId: "l-1",
    source: "wc-order",
    ...(neededQuantity !== null ? { neededQuantity } : {}),
  };
  act(() => {
    useWorkbench.setState({
      orderSource: "wc-order",
      orderItems: [item],
      unmappedExternalItems: [],
      selectedExternalOrder: selected(deduction),
    });
  });
  render(<OrderList />);
}

// ---------------------------------------------------------------------------
// THE TABLE
// ---------------------------------------------------------------------------

type GatingRow = {
  /** The string, exactly as the screen shows it (or a pattern for its figure). */
  text: string | RegExp;
  /** The one field that shows it. */
  field: string;
  shown: () => void;
  /** Every way the field can be null, absent or off: the string never shows. */
  hidden: Array<[string, () => void]>;
  /** Where to look (default: the whole document). */
  scope?: () => HTMLElement;
};

const TABLE: GatingRow[] = [
  // -- The list rows --
  {
    text: "Some taken out · 3 still to pack",
    field: "deduction.owedUnits",
    shown: () => list([partlyRow({})]),
    hidden: [
      ["owedUnits null", () => list([partlyRow({ owedUnits: null })])],
      ["owedUnits absent (an S1 server)", () => list([{ ...partlyRow({}), deduction: without(partlyRow({}).deduction, "owedUnits") }])],
    ],
  },
  {
    text: /still to pack · 2 items not set up/,
    field: "deduction.untrackedLines (the partly line's tail)",
    shown: () => list([partlyRow({ reasons: ["owed", "untracked-lines"], untrackedLines: 2 })]),
    hidden: [
      ["untrackedLines 0", () => list([partlyRow({ reasons: ["owed"], untrackedLines: 0 })])],
      ["untrackedLines null", () => list([partlyRow({ reasons: ["owed"], untrackedLines: null as never })])],
      ["untrackedLines absent", () => list([{ ...partlyRow({}), deduction: without(partlyRow({}).deduction, "untrackedLines") }])],
    ],
  },
  {
    text: "Everything the app can count is out. 1 item isn't set up, so the app can't tell if this order is finished.",
    field: "deduction.untrackedLines (reasons exactly untracked-lines)",
    shown: () => list([partlyRow({ reasons: ["untracked-lines"], owedUnits: 0, untrackedLines: 1 })]),
    hidden: [
      ["untrackedLines 0", () => list([partlyRow({ reasons: ["untracked-lines"], owedUnits: 0, untrackedLines: 0 })])],
      ["owedUnits absent (an S1 server)", () =>
        list([{ ...partlyRow({}), deduction: without(partlyRow({ reasons: ["untracked-lines"], untrackedLines: 1 }).deduction, "owedUnits") }])],
    ],
  },
  {
    text: "4 units",
    field: "deduction.orderedUnits (while untrackedLines is 0, FV-2)",
    shown: () => list([toPackRow({ deduction: makeQueueDeduction({ orderedUnits: 4 }) })]),
    hidden: [
      ["orderedUnits null", () => list([toPackRow({ deduction: { ...makeQueueDeduction({ orderedUnits: 4 }), orderedUnits: null as never } })])],
      ["orderedUnits absent", () => list([toPackRow({ deduction: without(makeQueueDeduction({ orderedUnits: 4 }), "orderedUnits") })])],
      ["an item not set up (FV-2)", () => list([toPackRow({ deduction: makeQueueDeduction({ orderedUnits: 4, untrackedLines: 1 }) })])],
    ],
  },
  {
    text: "1 item not set up",
    field: "deduction.untrackedLines (the row's pill)",
    shown: () => list([toPackRow({ deduction: makeQueueDeduction({ untrackedLines: 1 }) })]),
    hidden: [
      ["untrackedLines 0", () => list([toPackRow({ deduction: makeQueueDeduction({ untrackedLines: 0 }) })])],
      ["untrackedLines null", () => list([toPackRow({ deduction: { ...makeQueueDeduction(), untrackedLines: null as never } })])],
      ["untrackedLines absent", () => list([toPackRow({ deduction: without(makeQueueDeduction(), "untrackedLines") })])],
    ],
  },
  {
    text: "Couldn't check",
    field: "bucket === 'unknown' (the row's pill)",
    scope: () => screen.getByRole("button", { name: /^#3001/ }),
    shown: () =>
      list([toPackRow({ id: "u", orderNumber: "3001", bucket: "unknown", deduction: makeQueueDeduction({ state: "unknown", reasons: ["match-error"], takenUnits: null, elsewhereUnits: null }) })]),
    hidden: [
      ["bucket partly", () =>
        list([toPackRow({ id: "u", orderNumber: "3001", bucket: "partly", deduction: makeQueueDeduction({ state: "partly", reasons: ["owed"], takenUnits: 1 }) })])],
      ["bucket to-pack", () => list([toPackRow({ id: "u", orderNumber: "3001" })])],
    ],
  },
  {
    text: "3 h ago",
    field: "createdAt",
    shown: () => list([toPackRow({ createdAt: "2026-11-24T09:00:00.000Z" })]),
    hidden: [["createdAt not a date", () => list([toPackRow({ createdAt: "not a date" })])]],
  },
  {
    text: "Ada Lovelace",
    field: "customerName",
    shown: () => list([toPackRow({ customerName: "Ada Lovelace" })]),
    hidden: [["customerName null", () => list([toPackRow({ customerName: null })])]],
  },
  {
    text: "Nothing taken out (before order linking)",
    field: "beforeLinking",
    shown: () => findAny([makeQueueAllRow({ deductionWord: "not-deducted", beforeLinking: true })]),
    hidden: [["beforeLinking false", () => findAny([makeQueueAllRow({ deductionWord: "not-deducted", beforeLinking: false })])]],
  },
  // -- The folds --
  {
    text: "Couldn't check (5)",
    field: "counts.unknown",
    shown: () =>
      list([toPackRow({ id: "u", orderNumber: "3001", bucket: "unknown", deduction: makeQueueDeduction({ state: "unknown", reasons: ["match-error"], takenUnits: null, elsewhereUnits: null }) })], {
        counts: { toPack: 0, partly: 0, older: 0, unknown: 5 },
      }),
    hidden: [
      ["counts.unknown absent (the rows count: 1)", () =>
        list([toPackRow({ id: "u", orderNumber: "3001", bucket: "unknown", deduction: makeQueueDeduction({ state: "unknown", reasons: ["match-error"], takenUnits: null, elsewhereUnits: null }) })], {
          counts: { toPack: 0, partly: 0, older: 0 } as never,
        })],
      ["counts.unknown null (the rows count: 1)", () =>
        list([toPackRow({ id: "u", orderNumber: "3001", bucket: "unknown", deduction: makeQueueDeduction({ state: "unknown", reasons: ["match-error"], takenUnits: null, elsewhereUnits: null }) })], {
          counts: { toPack: 0, partly: 0, older: 0, unknown: null as never },
        })],
    ],
  },
  {
    text: "SERVER-SENT UNKNOWN DEFINITION",
    field: "definitions.unknown",
    shown: () =>
      list([toPackRow({ id: "u", orderNumber: "3001", bucket: "unknown", deduction: makeQueueDeduction({ state: "unknown", reasons: ["match-error"], takenUnits: null, elsewhereUnits: null }) })], {
        definitions: { ...makeQueueListReply().definitions, unknown: "SERVER-SENT UNKNOWN DEFINITION" },
      }),
    hidden: [
      ["definitions.unknown absent (the client's copy instead)", () =>
        list([toPackRow({ id: "u", orderNumber: "3001", bucket: "unknown", deduction: makeQueueDeduction({ state: "unknown", reasons: ["match-error"], takenUnits: null, elsewhereUnits: null }) })], {
          definitions: without(makeQueueListReply().definitions, "unknown"),
        })],
    ],
  },
  // -- The open-order banner --
  {
    text: "Couldn't check",
    field: "selectedOrder.deduction.state === 'unknown' (the banner pill)",
    scope: () => screen.getByTestId("order-banner-pill"),
    shown: () =>
      renderList(selected(orderDeduction({ state: "unknown", reasons: ["read-failed"], takenUnits: null, owedUnits: null, elsewhereUnits: null, elsewhereByProduct: null }))),
    hidden: [],
  },
  {
    text: "Some already taken out",
    field: "selectedOrder.deduction.elsewhereUnits (the banner pill)",
    shown: () => renderList(selected(orderDeduction({ elsewhereUnits: 2 }))),
    hidden: [
      ["elsewhereUnits 0", () => renderList(selected(orderDeduction({ elsewhereUnits: 0 })))],
      ["elsewhereUnits null", () => renderList(selected(orderDeduction({ elsewhereUnits: null })))],
      ["no deduction", () => renderList(selected(undefined))],
    ],
  },
  {
    // FR1 CR-6 (= OC-3): no longer `deduction.untrackedLines`, which also counts
    // lines already fulfilled; the alert lists only the open ones.
    text: "2 items not set up",
    field: "the build's open skipped lines of class unmapped or link-without-product (the banner pill)",
    shown: () => banner(orderDeduction({ untrackedLines: 2 }), [NOT_SET_UP, LINKED_TO_NOTHING]),
    hidden: [
      ["no such open line, though untrackedLines is 2 (fulfilled)", () => banner(orderDeduction({ untrackedLines: 2 }), [])],
      ["only other classes (a bundle)", () => banner(orderDeduction({ untrackedLines: 0 }), [BUNDLE_LINE, BUNDLE_LINE])],
      ["no deduction", () => banner(undefined, [NOT_SET_UP, LINKED_TO_NOTHING])],
    ],
  },
  // -- The opened order's cart --
  {
    text: "Some stock was already taken out for this order. The cart may still list it. Check each item before packing.",
    field: "deduction.elsewhereUnits (the band)",
    shown: () => cart(orderDeduction({ elsewhereUnits: 1 })),
    hidden: [
      ["elsewhereUnits 0", () => cart(orderDeduction({ elsewhereUnits: 0 }))],
      ["elsewhereUnits null", () => cart(orderDeduction({ elsewhereUnits: null }))],
      ["no deduction", () => cart(undefined)],
    ],
  },
  {
    text: "Couldn't check what was already taken out for this order.",
    field: "deduction.state === 'unknown' (the band)",
    shown: () =>
      cart(orderDeduction({ state: "unknown", reasons: ["read-failed"], takenUnits: null, owedUnits: null, elsewhereUnits: null, elsewhereByProduct: null })),
    hidden: [
      ["state partly", () => cart(orderDeduction())],
      ["no deduction", () => cart(undefined)],
    ],
  },
  {
    // Any figure: a note for a product with nothing covered ("0 already ...") is a leak too.
    text: /already covered for this order/,
    field: "deduction.elsewhereByProduct[p] (the row note)",
    scope: () => document.body,
    shown: () => cart(orderDeduction({ elsewhereUnits: 1, elsewhereByProduct: { 501: 1 } })),
    hidden: [
      ["elsewhereByProduct null", () => cart(orderDeduction({ elsewhereUnits: 1, elsewhereByProduct: null }))],
      ["the product absent from it", () => cart(orderDeduction({ elsewhereUnits: 1, elsewhereByProduct: { 777: 1 } }))],
      ["the product at 0", () => cart(orderDeduction({ elsewhereUnits: 1, elsewhereByProduct: { 501: 0 } }))],
    ],
  },
  {
    text: "· lower this to 2",
    field: "neededQuantity (the row note's instruction)",
    shown: () => cart(orderDeduction({ elsewhereUnits: 1, elsewhereByProduct: { 501: 1 } }), 3),
    hidden: [["neededQuantity absent", () => cart(orderDeduction({ elsewhereUnits: 1, elsewhereByProduct: { 501: 1 } }), null)]],
  },
];

// ---------------------------------------------------------------------------
// The pins
// ---------------------------------------------------------------------------

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  toPackData = undefined;
  allPages = undefined;
  act(() => {
    useWorkbench.getState().clearOrder();
  });
  localStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
});

/** True when `text` shows inside the scope (substring for a string). */
function shows(text: string | RegExp, scope: () => HTMLElement): boolean {
  let root: HTMLElement;
  try {
    root = scope();
  } catch {
    return false;
  }
  const content = root.textContent ?? "";
  if (typeof text === "string") return content.includes(text);
  // A pattern is tried against every element's own text, so `^` anchors work.
  return [root, ...Array.from(root.querySelectorAll("*"))].some((el) => text.test(el.textContent ?? ""));
}

describe("[F3 S1R-a A3] the string-to-gating-field table: every string names its field", () => {
  it("names a field for every string, and at least one way to be off for each but the unknown banner pill", () => {
    for (const row of TABLE) {
      expect(row.field).toMatch(/\S/);
      if (!/state === 'unknown' \(the banner pill\)/.test(row.field)) expect(row.hidden.length).toBeGreaterThan(0);
    }
  });

  describe.each(TABLE.map((row) => [`${String(row.text)} <- ${row.field}`, row] as const))("%s", (_label, row) => {
    const scope = row.scope ?? (() => document.body);

    it("shows when its field is set", () => {
      row.shown();
      expect(shows(row.text, scope)).toBe(true);
    });

    if (row.hidden.length > 0) {
      it.each(row.hidden)("never shows when %s", (_how, render) => {
        render();
        expect(shows(row.text, scope)).toBe(false);
        // Nothing prints a missing value either.
        expect(document.body.textContent).not.toMatch(/undefined|NaN|\bnull\b/);
        cleanup();
      });
    }
  });
});

describe("[F3 S1R-a A3] the unknown banner pill: no deduction, no pill", () => {
  it("a selection with no deduction shows no banner pill at all", () => {
    renderList(selected(undefined));
    expect(screen.queryByTestId("order-banner-pill")).toBeNull();
    expect(within(document.body).queryByText("Couldn't check")).toBeNull();
  });
});
