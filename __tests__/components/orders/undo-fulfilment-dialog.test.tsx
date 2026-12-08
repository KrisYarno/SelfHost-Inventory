/** @jest-environment jsdom */
//
// Undo fulfilment M2 (plan 2026-12-07-undo-fulfilment REV 1.4: U-2, U-3, U-4,
// U-5, U-7, K-5, K-6, K-7 as amended by UF-OCR-8, FR1 UF-CR-1 and UF-OCC-6)
// — THE DIALOG every host uses.
//
//   - each read state (loading, couldn't load + Try again, session ended, too
//     many requests), and a 404 read is "couldn't load", never "nothing to undo";
//   - cancelled shows ONLY its sentence (K-5); nothing to undo;
//   - one row per line: ticked, at maxUnits, "{line} — {units} back to
//     {location}"; a bundle's components below it; the quantity clamped to
//     1..maxUnits; unticking changes N; N = 0 disables Confirm;
//   - each refusal sentence, the manual leg (K-7), the two always-lines;
//   - the body: one item per ticked row, `expectedUnits` = the maxUnits shown,
//     a bundle sends its first component's productId, the host's notes;
//   - N and the result's total in INVENTORY units (a bundle row counts its
//     bundles x the sum of perBundle);
//   - every outcome sentence, "Not put back" per (line, location), the
//     no-ledger-check sentence, and a re-read after EVERY outcome;
//   - more than 100 ticked rows is refused before any POST.
//
// A REAL QueryClient, the real hooks, over a fetch stub. Copy is asserted
// byte-for-byte.

import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

jest.mock("@/hooks/use-csrf", () => ({
  ...jest.requireActual("@/hooks/use-csrf"),
  useCSRF: () => ({ token: "tok-1", isLoading: false, error: null, refreshToken: async () => {} }),
}));

import { UndoFulfilmentDialog, type UndoFulfilmentHost } from "@/components/orders/undo-fulfilment-dialog";
import type { UndoFulfilmentReply, UndoLine, UndoRefusalReason } from "@/types/undo-fulfilment";

// ---------------------------------------------------------------------------
// Copy, verbatim from the plan
// ---------------------------------------------------------------------------

const C = {
  readFailed: "Couldn't load what was taken out. Try again.",
  tryAgain: "Try again",
  sessionEnded: "Your session has ended. Sign in again to continue.",
  tooManyRequests: "Too many requests. Wait a moment and try again.",
  cancelled: "This order is cancelled. Put its stock back with Adjust → Add.",
  nothingToUndo: "Nothing to undo on this order.",
  notPackedAgain: "These lines will show as not packed again.",
  storeUnchanged: "The store's order status isn't changed.",
  manualLeg: (n: number) => `Also taken out for this order outside the fulfilment, not put back here: ${n} units.`,
  manualLegUnknown: "Other take-outs for this order couldn't be counted.",
  confirm: (n: number) => `Put back ${n} units`,
  putBack: (n: number) => `Put back ${n} units.`,
  notPutBack: (line: string, n: number) => `Not put back: ${line} (${n})`,
  nothingPutBack: "Nothing was put back. It may already have been undone.",
  noLedgerCheck: "This server didn't check the undo against the stock record. Check the order's stock.",
  mismatch: "The order changed while this was open. Nothing was put back. Check it again.",
  tooLarge: "This order is too large to undo here. Adjust its stock by hand.",
  notAvailable: "That order isn't available.",
  unknown: "Couldn't tell whether it went through. Check the order before trying again.",
};

const REFUSALS: Array<[UndoRefusalReason, string]> = [
  ["split-location", "Taken out at more than one place — adjust by hand"],
  ["unmapped", "Not linked to a product — adjust by hand"],
  ["untraceable", "Can't trace where it was taken out — adjust by hand"],
  ["deleted-product", "The product was deleted"],
  ["bundle-snapshot", "The bundle's contents weren't recorded — adjust by hand"],
  ["too-large", "This order is too large to undo here. Adjust its stock by hand."],
];

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const single = (itemId: string, lineName: string, productId: number, maxUnits: number, locationId = 3, locationName = "Office"): UndoLine => ({
  itemId,
  lineName,
  productId,
  productName: lineName,
  components: null,
  locationId,
  locationName,
  maxUnits,
  isBundle: false,
});

/** A bundle of 3 boxes; each box holds 2 of product 701 and 1 of 702 (3 inventory units per box). */
const BUNDLE: UndoLine = {
  itemId: "it-b",
  lineName: "Gift box",
  productId: null,
  productName: null,
  components: [
    { productId: 701, productName: "Widget A", units: 6, perBundle: 2 },
    { productId: 702, productName: "Widget B", units: 3, perBundle: 1 },
  ],
  locationId: 3,
  locationName: "Office",
  maxUnits: 3,
  isBundle: true,
};

function makeReply(over: Partial<UndoFulfilmentReply> = {}): UndoFulfilmentReply {
  return {
    scope: "ok",
    generatedAt: "2026-12-07T10:00:00.000Z",
    orderId: "ord-1",
    orderNumber: "1041",
    storeName: "Awake",
    cancelled: false,
    lines: [single("it-1", "TIRZ 30mg", 501, 8), single("it-2", "KVP 10mg", 502, 4, 4, "Annex")],
    refused: [],
    manualLeg: { units: 0 },
    ...over,
  };
}

// ---------------------------------------------------------------------------
// The fetch stub
// ---------------------------------------------------------------------------

type Answer = () => Promise<Response>;
const answer = (status: number, body: unknown): Answer => async () =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;
const notJson = (status: number): Answer => async () =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      throw new SyntaxError("Unexpected token <");
    },
  }) as unknown as Response;
const networkError: Answer = async () => {
  throw new TypeError("Failed to fetch");
};
const held = (): { answer: Answer; release: (a: Answer) => void } => {
  let release: (a: Answer) => void = () => {};
  const promise = new Promise<Response>((resolve) => {
    release = (a) => void a().then(resolve);
  });
  return { answer: () => promise, release: (a) => release(a) };
};

let readAnswer: Answer;
let postAnswer: Answer;
let fetchMock: jest.Mock;

const reads = () => fetchMock.mock.calls.filter(([u, init]) => String(u) === "/api/orders/ord-1/undo-fulfilment" && !(init as RequestInit)?.method);
const posts = () => fetchMock.mock.calls.filter(([u, init]) => String(u) === "/api/orders/ord-1/unfulfill" && (init as RequestInit)?.method === "POST");
const postedBody = (index = 0) => JSON.parse(String((posts()[index][1] as RequestInit).body));

beforeEach(() => {
  readAnswer = answer(200, makeReply());
  postAnswer = answer(200, { success: true, restored: [], skipped: [], newOrderStatus: "", ledgerChecked: true });
  fetchMock = jest.fn(async (url: unknown, init?: RequestInit) => {
    if (String(url) === "/api/orders/ord-1/undo-fulfilment") return readAnswer();
    if (String(url) === "/api/orders/ord-1/unfulfill" && init?.method === "POST") return postAnswer();
    throw new Error(`unexpected fetch ${String(url)}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

let client: QueryClient;
function renderDialog(props: { host?: UndoFulfilmentHost; open?: boolean; onOpenChange?: jest.Mock; onDone?: jest.Mock } = {}) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onOpenChange = props.onOpenChange ?? jest.fn();
  const onDone = props.onDone ?? jest.fn();
  const view = render(
    <QueryClientProvider client={client}>
      <UndoFulfilmentDialog
        orderId="ord-1"
        open={props.open ?? true}
        onOpenChange={onOpenChange}
        host={props.host ?? "orders"}
        onDone={onDone}
      />
    </QueryClientProvider>
  );
  return { ...view, onOpenChange, onDone };
}

afterEach(() => {
  client?.clear();
});

const dialog = () => screen.getByRole("dialog");
const confirmButton = () => within(dialog()).getByRole("button", { name: /^Put back \d+ units?$/ });
const checkboxes = () => within(dialog()).queryAllByRole("checkbox");
const quantities = () => within(dialog()).queryAllByRole("spinbutton") as HTMLInputElement[];
const result = () => screen.getByTestId("undo-fulfilment-result");
const resultSentences = () => Array.from(result().querySelectorAll("p")).map((p) => p.textContent);

async function loaded() {
  await waitFor(() => expect(screen.queryByTestId("undo-fulfilment-loading")).toBeNull());
}

async function confirmAndSettle() {
  const before = reads().length;
  fireEvent.click(confirmButton());
  await screen.findByTestId("undo-fulfilment-result");
  // the read is asked again after EVERY outcome
  await waitFor(() => expect(reads().length).toBeGreaterThan(before));
  await loaded();
}

// ---------------------------------------------------------------------------

describe("the read's states", () => {
  it("closed: renders nothing and reads nothing", async () => {
    renderDialog({ open: false });
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loading: a skeleton, under the plain title", async () => {
    const pending = held();
    readAnswer = pending.answer;
    renderDialog();
    expect(await screen.findByTestId("undo-fulfilment-loading")).toBeInTheDocument();
    expect(within(dialog()).getByRole("heading")).toHaveTextContent(/^Undo fulfilment$/);
    expect(checkboxes()).toHaveLength(0);
    await act(async () => pending.release(answer(200, makeReply())));
  });

  it("the title: `Undo fulfilment — #{orderNumber}` and the store's name", async () => {
    renderDialog();
    await loaded();
    const heading = within(dialog()).getByRole("heading");
    expect(heading.textContent).toContain("Undo fulfilment — #1041");
    expect(within(heading).getByTitle("Awake")).toBeInTheDocument();
  });

  it("unavailable (a 500): `Couldn't load…` with Try again, which reads again", async () => {
    readAnswer = answer(500, {});
    renderDialog();
    expect(await screen.findByText(C.readFailed)).toBeInTheDocument();
    readAnswer = answer(200, makeReply());
    fireEvent.click(within(dialog()).getByRole("button", { name: C.tryAgain }));
    await waitFor(() => expect(checkboxes()).toHaveLength(2));
    expect(reads()).toHaveLength(2);
  });

  it("a 404 read (an older server, or the order is gone) is `Couldn't load…` — NEVER `Nothing to undo`", async () => {
    readAnswer = answer(404, { error: "Order not found", code: "NOT_FOUND" });
    renderDialog();
    expect(await screen.findByText(C.readFailed)).toBeInTheDocument();
    expect(screen.queryByText(C.nothingToUndo)).toBeNull();
    expect(within(dialog()).queryByRole("button", { name: /^Put back/ })).toBeNull();
  });

  it("a 200 that fails the guard is `Couldn't load…`", async () => {
    readAnswer = answer(200, { lines: [] });
    renderDialog();
    expect(await screen.findByText(C.readFailed)).toBeInTheDocument();
    expect(screen.queryByText(C.nothingToUndo)).toBeNull();
  });

  it.each([401, 403])("%s: the house session-ended sentence, no Try again", async (status) => {
    readAnswer = answer(status, {});
    renderDialog();
    expect(await screen.findByText(C.sessionEnded)).toBeInTheDocument();
    expect(within(dialog()).queryByRole("button", { name: C.tryAgain })).toBeNull();
  });

  it("429: `Too many requests…`", async () => {
    readAnswer = answer(429, {});
    renderDialog();
    expect(await screen.findByText(C.tooManyRequests)).toBeInTheDocument();
  });
});

describe("cancelled (K-5) and nothing to undo", () => {
  it("cancelled: ONLY the cancelled sentence — no lines, no refusals, no manual leg, no always-lines, no Confirm", async () => {
    readAnswer = answer(200, makeReply({ cancelled: true, lines: [], refused: [], manualLeg: null }));
    renderDialog();
    expect(await screen.findByText(C.cancelled)).toBeInTheDocument();
    expect(checkboxes()).toHaveLength(0);
    expect(within(dialog()).queryByRole("button", { name: /^Put back/ })).toBeNull();
    for (const sentence of [C.notPackedAgain, C.storeUnchanged, C.manualLegUnknown, C.nothingToUndo]) {
      expect(screen.queryByText(sentence)).toBeNull();
    }
  });

  it("no lines and no refusals: `Nothing to undo on this order.`, no Confirm, no always-lines", async () => {
    readAnswer = answer(200, makeReply({ lines: [], refused: [], manualLeg: { units: 0 } }));
    renderDialog();
    expect(await screen.findByText(C.nothingToUndo)).toBeInTheDocument();
    expect(within(dialog()).queryByRole("button", { name: /^Put back/ })).toBeNull();
    expect(screen.queryByText(C.notPackedAgain)).toBeNull();
    expect(screen.queryByText(C.storeUnchanged)).toBeNull();
  });
});

describe("the rows", () => {
  it("one row per line: ticked, at maxUnits, `{line} — {units} back to {location}`; Confirm counts them all", async () => {
    renderDialog();
    await loaded();
    expect(checkboxes()).toHaveLength(2);
    for (const box of checkboxes()) expect(box).toHaveAttribute("data-state", "checked");
    expect(quantities().map((input) => input.value)).toEqual(["8", "4"]);
    expect(quantities().map((input) => [input.min, input.max])).toEqual([["1", "8"], ["1", "4"]]);
    for (const input of quantities()) expect(input).toHaveClass("min-h-[44px]");
    expect(screen.getByText("TIRZ 30mg — 8 back to Office")).toBeInTheDocument();
    expect(screen.getByText("KVP 10mg — 4 back to Annex")).toBeInTheDocument();
    expect(confirmButton()).toHaveTextContent(C.confirm(12));
    expect(confirmButton()).toBeEnabled();
  });

  it("the quantity is clamped to 1..maxUnits, and the row's text and N follow it", async () => {
    renderDialog();
    await loaded();
    const [first] = quantities();
    fireEvent.change(first, { target: { value: "99" } });
    expect(first.value).toBe("8");
    fireEvent.change(first, { target: { value: "0" } });
    expect(first.value).toBe("1");
    fireEvent.change(first, { target: { value: "-3" } });
    expect(first.value).toBe("1");
    fireEvent.change(first, { target: { value: "2.7" } });
    expect(first.value).toBe("2");
    expect(screen.getByText("TIRZ 30mg — 2 back to Office")).toBeInTheDocument();
    expect(confirmButton()).toHaveTextContent(C.confirm(6));
  });

  it("an emptied quantity disables Confirm until a number is typed", async () => {
    renderDialog();
    await loaded();
    const [first] = quantities();
    fireEvent.change(first, { target: { value: "" } });
    expect(first.value).toBe("");
    expect(confirmButton()).toBeDisabled();
    fireEvent.change(first, { target: { value: "3" } });
    expect(confirmButton()).toBeEnabled();
    expect(confirmButton()).toHaveTextContent(C.confirm(7));
  });

  it("unticking changes N; N = 0 disables Confirm", async () => {
    renderDialog();
    await loaded();
    fireEvent.click(checkboxes()[1]);
    expect(checkboxes()[1]).toHaveAttribute("data-state", "unchecked");
    expect(confirmButton()).toHaveTextContent(C.confirm(8));
    fireEvent.click(checkboxes()[0]);
    expect(confirmButton()).toHaveTextContent(C.confirm(0));
    expect(confirmButton()).toBeDisabled();
    fireEvent.click(confirmButton());
    await act(async () => {});
    expect(posts()).toHaveLength(0);
  });

  it("a bundle row: its own text in BUNDLES, its components below, and N in INVENTORY units", async () => {
    readAnswer = answer(200, makeReply({ lines: [single("it-1", "TIRZ 30mg", 501, 8), BUNDLE] }));
    renderDialog();
    await loaded();
    expect(screen.getByText("Gift box — 3 back to Office")).toBeInTheDocument();
    expect(screen.getByText("Widget A ×6")).toBeInTheDocument();
    expect(screen.getByText("Widget B ×3")).toBeInTheDocument();
    // 8 singles + 3 boxes x (2 + 1)
    expect(confirmButton()).toHaveTextContent(C.confirm(17));

    fireEvent.change(quantities()[1], { target: { value: "1" } });
    expect(screen.getByText("Gift box — 1 back to Office")).toBeInTheDocument();
    expect(screen.getByText("Widget A ×2")).toBeInTheDocument();
    expect(screen.getByText("Widget B ×1")).toBeInTheDocument();
    expect(confirmButton()).toHaveTextContent(C.confirm(11));
  });

  it("each refusal: its line name and its sentence, byte-for-byte, never selectable", async () => {
    readAnswer = answer(200, makeReply({
      lines: [],
      refused: REFUSALS.map(([reason], index) => ({ itemId: `r-${index}`, lineName: `Line ${index}`, reason })),
    }));
    renderDialog();
    await loaded();
    const list = screen.getByTestId("undo-fulfilment-refused");
    REFUSALS.forEach(([, sentence], index) => {
      const row = within(list).getByText(`Line ${index}`).closest("li")!;
      expect(within(row).getByText(sentence).textContent).toBe(sentence);
    });
    expect(checkboxes()).toHaveLength(0);
    expect(within(dialog()).queryByRole("button", { name: /^Put back/ })).toBeNull();
    // refusals only: not "nothing to undo", and no always-lines (they ride with lines)
    expect(screen.queryByText(C.nothingToUndo)).toBeNull();
    expect(screen.queryByText(C.notPackedAgain)).toBeNull();
  });
});

describe("the manual leg (K-7) and the always-lines (U-3, K-6)", () => {
  it("units > 0: `Also taken out … {units} units.`", async () => {
    readAnswer = answer(200, makeReply({ manualLeg: { units: 22 } }));
    renderDialog();
    expect(await screen.findByText(C.manualLeg(22))).toBeInTheDocument();
    expect(screen.queryByText(C.manualLegUnknown)).toBeNull();
  });

  it("null with lines: `Other take-outs for this order couldn't be counted.`", async () => {
    readAnswer = answer(200, makeReply({ manualLeg: null }));
    renderDialog();
    expect(await screen.findByText(C.manualLegUnknown)).toBeInTheDocument();
  });

  it("null with only refusals: the unknown sentence too", async () => {
    readAnswer = answer(200, makeReply({ lines: [], refused: [{ itemId: "r", lineName: "R", reason: "untraceable" }], manualLeg: null }));
    renderDialog();
    expect(await screen.findByText(C.manualLegUnknown)).toBeInTheDocument();
  });

  it("0: no manual-leg line at all", async () => {
    renderDialog();
    await loaded();
    expect(screen.queryByText(/Also taken out for this order/)).toBeNull();
    expect(screen.queryByText(C.manualLegUnknown)).toBeNull();
  });

  it("with lines: both always-lines", async () => {
    renderDialog();
    await loaded();
    expect(screen.getByText(C.notPackedAgain)).toBeInTheDocument();
    expect(screen.getByText(C.storeUnchanged)).toBeInTheDocument();
  });
});

describe("the body", () => {
  it("one item per ticked row, expectedUnits = the maxUnits SHOWN, the host's notes, expect: 'ledger'", async () => {
    renderDialog();
    await loaded();
    fireEvent.change(quantities()[0], { target: { value: "5" } });
    await confirmAndSettle();
    expect(posts()).toHaveLength(1);
    expect(postedBody()).toEqual({
      items: [
        { itemId: "it-1", productId: 501, quantity: 5, locationId: 3, expectedUnits: 8 },
        { itemId: "it-2", productId: 502, quantity: 4, locationId: 4, expectedUnits: 4 },
      ],
      notes: "Undone from the Orders page",
      expect: "ledger",
    });
  });

  it("an unticked row is not sent", async () => {
    renderDialog();
    await loaded();
    fireEvent.click(checkboxes()[0]);
    await confirmAndSettle();
    expect(postedBody().items).toEqual([{ itemId: "it-2", productId: 502, quantity: 4, locationId: 4, expectedUnits: 4 }]);
  });

  it("a bundle sends its FIRST component's productId, its bundles, its location and expectedUnits", async () => {
    readAnswer = answer(200, makeReply({ lines: [BUNDLE] }));
    renderDialog();
    await loaded();
    fireEvent.change(quantities()[0], { target: { value: "2" } });
    await confirmAndSettle();
    expect(postedBody().items).toEqual([{ itemId: "it-b", productId: 701, quantity: 2, locationId: 3, expectedUnits: 3 }]);
  });

  it("host='workbench' sends `Undone from the workbench`", async () => {
    renderDialog({ host: "workbench" });
    await loaded();
    await confirmAndSettle();
    expect(postedBody().notes).toBe("Undone from the workbench");
  });

  it("more than 100 ticked rows: refused with the too-large sentence BEFORE any POST, Confirm disabled", async () => {
    const lines = Array.from({ length: 101 }, (_, i) => single(`it-${i}`, `Line ${i}`, 1000 + i, 1));
    readAnswer = answer(200, makeReply({ lines }));
    renderDialog();
    await loaded();
    expect(screen.getByText(C.tooLarge)).toBeInTheDocument();
    expect(confirmButton()).toBeDisabled();
    fireEvent.click(confirmButton());
    await act(async () => {});
    expect(posts()).toHaveLength(0);

    fireEvent.click(checkboxes()[0]);
    expect(screen.queryByText(C.tooLarge)).toBeNull();
    expect(confirmButton()).toBeEnabled();
    expect(confirmButton()).toHaveTextContent(C.confirm(100));
  });

  it("one tap, one POST: a double tap while the first is in flight sends once", async () => {
    const pending = held();
    postAnswer = pending.answer;
    renderDialog();
    await loaded();
    fireEvent.click(confirmButton());
    fireEvent.click(confirmButton());
    await act(async () => {});
    expect(posts()).toHaveLength(1);
    expect(confirmButton()).toBeDisabled();
    await act(async () => pending.release(answer(200, { restored: [], ledgerChecked: true })));
    await screen.findByTestId("undo-fulfilment-result");
    expect(posts()).toHaveLength(1);
  });

  it("Cancel closes; while a POST is in flight it is dropped", async () => {
    const pending = held();
    postAnswer = pending.answer;
    const { onOpenChange } = renderDialog();
    await loaded();
    fireEvent.click(confirmButton());
    await act(async () => {});
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).not.toHaveBeenCalled();
    await act(async () => pending.release(answer(200, { restored: [], ledgerChecked: true })));
    await screen.findByTestId("undo-fulfilment-result");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("the outcomes (the result replaces the confirm area; the read is asked again after each)", () => {
  const restoredAll = [
    { itemId: "it-1", productId: 501, quantity: 8, locationId: 3, inventoryLogId: 1 },
    { itemId: "it-2", productId: 502, quantity: 4, locationId: 4, inventoryLogId: 2 },
  ];

  it("done, everything restored: `Put back {N} units.` only; onDone gets the outcome", async () => {
    postAnswer = answer(200, { success: true, restored: restoredAll, ledgerChecked: true });
    const { onDone } = renderDialog();
    await loaded();
    await confirmAndSettle();
    expect(resultSentences()).toEqual([C.putBack(12)]);
    expect(within(dialog()).queryByRole("button", { name: /^Put back \d+ units$/ })).toBeNull();
    expect(onDone).toHaveBeenCalledWith({
      kind: "done",
      restoredByKey: { "it-1|3": 8, "it-2|4": 4 },
      ledgerChecked: true,
    });
  });

  it("done, partly restored: one `Not put back` row per (line, location) short of what was sent", async () => {
    postAnswer = answer(200, {
      restored: [{ itemId: "it-1", productId: 501, quantity: 5, locationId: 3, inventoryLogId: 1 }],
      ledgerChecked: true,
    });
    renderDialog();
    await loaded();
    await confirmAndSettle();
    expect(resultSentences()).toEqual([C.putBack(5), C.notPutBack("TIRZ 30mg", 3), C.notPutBack("KVP 10mg", 4)]);
  });

  it("done without ledgerChecked (an older server): the sentences plus the no-check sentence, which replaces the store sentence", async () => {
    postAnswer = answer(200, { restored: [{ itemId: "it-1", quantity: 8, locationId: 3 }] });
    readAnswer = answer(200, makeReply({ lines: [single("it-2", "KVP 10mg", 502, 4, 4, "Annex")] }));
    renderDialog();
    await loaded();
    await confirmAndSettle();
    expect(resultSentences()).toEqual([C.putBack(8), C.notPutBack("KVP 10mg", 4), C.noLedgerCheck]);
    expect(screen.queryByText(C.storeUnchanged)).toBeNull();
    expect(screen.getByText(C.notPackedAgain)).toBeInTheDocument();
  });

  it("done with nothing restored: ONLY `Nothing was put back. It may already have been undone.`", async () => {
    postAnswer = answer(200, { restored: [] });
    renderDialog();
    await loaded();
    await confirmAndSettle();
    expect(resultSentences()).toEqual([C.nothingPutBack]);
  });

  it("restoredTotal counts INVENTORY units: a restored bundle entry x its Σ perBundle", async () => {
    readAnswer = answer(200, makeReply({ lines: [BUNDLE] }));
    postAnswer = answer(200, {
      restored: [{ itemId: "it-b", quantity: 2, locationId: 3, isBundle: true, componentIds: [701, 702] }],
      ledgerChecked: true,
    });
    renderDialog();
    await loaded();
    await confirmAndSettle();
    // 2 of the 3 boxes came back: 6 inventory units; the row's own count stays in boxes
    expect(resultSentences()).toEqual([C.putBack(6), C.notPutBack("Gift box", 1)]);
  });

  it.each<[string, Answer, string]>([
    ["409 UNDO_LEDGER_MISMATCH", answer(409, { error: "x", code: "UNDO_LEDGER_MISMATCH" }), C.mismatch],
    ["400 ORDER_CANCELLED", answer(400, { error: "x", code: "ORDER_CANCELLED" }), C.cancelled],
    ["409 UNDO_TOO_LARGE", answer(409, { error: "x", code: "UNDO_TOO_LARGE" }), C.tooLarge],
    ["400 TOO_MANY_KEYS", answer(400, { error: "x", code: "TOO_MANY_KEYS" }), C.tooLarge],
    ["400 VALIDATION_ERROR (the 100-item cap)", answer(400, { error: "At most 100 items", code: "VALIDATION_ERROR" }), C.tooLarge],
    ["404 with no code", answer(404, { error: "Order not found" }), C.notAvailable],
    ["404 NOT_FOUND", answer(404, { error: "Resource not found", code: "NOT_FOUND" }), C.notAvailable],
    ["409 ORDER_GONE", answer(409, { error: "order ord-1 no longer exists", code: "ORDER_GONE" }), C.notAvailable],
    ["429", answer(429, { error: "x" }), C.tooManyRequests],
    ["401", answer(401, {}), C.sessionEnded],
    ["403", answer(403, {}), C.sessionEnded],
    ["500", answer(500, { error: "Internal server error" }), C.unknown],
    ["a network error", networkError, C.unknown],
    ["a 200 with a lost body", notJson(200), C.unknown],
  ])("%s → its sentence, byte-for-byte, and a re-read", async (_name, reply, sentence) => {
    postAnswer = reply;
    const { onDone } = renderDialog();
    await loaded();
    await confirmAndSettle();
    expect(resultSentences()).toEqual([sentence]);
    expect(within(dialog()).queryByRole("button", { name: /^Put back \d+ units$/ })).toBeNull();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("after an outcome the rows are the order as it NOW stands (the re-read's lines)", async () => {
    postAnswer = answer(200, { restored: [{ itemId: "it-1", quantity: 8, locationId: 3 }], ledgerChecked: true });
    renderDialog();
    await loaded();
    fireEvent.click(checkboxes()[1]); // send TIRZ only
    readAnswer = answer(200, makeReply({ lines: [single("it-2", "KVP 10mg", 502, 4, 4, "Annex")], generatedAt: "2026-12-07T10:05:00.000Z" }));
    await confirmAndSettle();
    await waitFor(() => expect(screen.queryByText(/^TIRZ 30mg — /)).toBeNull());
    expect(screen.getByText("KVP 10mg — 4 back to Annex")).toBeInTheDocument();
    expect(resultSentences()).toEqual([C.putBack(8)]);
  });
});

describe("one unit reads \"unit\" (the approved copy, inflected for one)", () => {
  it("the confirm, the result and the manual-leg line say 1 unit", async () => {
    readAnswer = answer(200, makeReply({ lines: [single("it-1", "THYMO 10mg", 501, 1)], manualLeg: { units: 1 } }));
    postAnswer = answer(200, {
      success: true,
      restored: [{ itemId: "it-1", quantity: 1, locationId: 3 }],
      skipped: [],
      newOrderStatus: "",
      ledgerChecked: true,
    });
    renderDialog();
    await loaded();
    expect(confirmButton()).toHaveTextContent(/^Put back 1 unit$/);
    expect(within(dialog()).getByText("Also taken out for this order outside the fulfilment, not put back here: 1 unit.")).toBeInTheDocument();
    await confirmAndSettle();
    expect(within(dialog()).getByText("Put back 1 unit.")).toBeInTheDocument();
  });
});
