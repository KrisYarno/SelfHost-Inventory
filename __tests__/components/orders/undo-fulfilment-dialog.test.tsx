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
// FR3 (the UI review's fix round; UF-UCR-1..11, UF-UOC-1..13 as adjudicated):
//   - FR3-1: a row's edits survive a re-read that leaves its line unchanged
//     (the same itemId, maxUnits and locationId); a changed line resets, a
//     vanished one drops;
//   - FR3-2: Confirm reads BUSY_LABEL while the POST is in flight;
//   - FR3-3: once there is a result, it is ALL that shows (no rows, no
//     confirm-time sentences, no manual-leg line), the footer reads Close, and
//     nothing prints twice; a 429 latches nothing: it is said above the rows,
//     Confirm stays, nothing is re-read;
//   - FR3-8: `onSettled` after every outcome but a 429;
//   - FR3-10: the live region from the first render, focus to Close after a
//     result, `onCloseAutoFocus` handed to the content;
//   - FR3-11: the input's and the checkbox's names, select on focus, the
//     phone layout and the sticky footer.
//
// FR4 (fix-delta FD3 + Q/A):
//   - FR4-2 (UF-FD3-2): a changed line resets its quantity, but a row the
//     operator unticked stays unticked (and out of N and the body);
//   - FR4-3 (UF-FD3-5): once there is a result, Close is described by it;
//   - FR4-4 (UF-QA-2): an unknown manual leg is said with no lines and no
//     refusals too, beside "Nothing to undo".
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

import {
  BUSY_LABEL,
  CLOSE,
  DEEP_LINK_LOAD_FAILED,
  QTY_LABEL,
  UndoFulfilmentDialog,
  type UndoFulfilmentHost,
} from "@/components/orders/undo-fulfilment-dialog";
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
  // FR3: new, PENDING KRIS (spelled out so a drift in the constant reads as a failure).
  busy: "Putting back…",
  close: "Close",
  cancel: "Cancel",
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
function renderDialog(
  props: {
    host?: UndoFulfilmentHost;
    open?: boolean;
    onOpenChange?: jest.Mock;
    onDone?: jest.Mock;
    onSettled?: jest.Mock;
    onCloseAutoFocus?: jest.Mock;
  } = {}
) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onOpenChange = props.onOpenChange ?? jest.fn();
  const onDone = props.onDone ?? jest.fn();
  const onSettled = props.onSettled ?? jest.fn();
  const view = render(
    <QueryClientProvider client={client}>
      <UndoFulfilmentDialog
        orderId="ord-1"
        open={props.open ?? true}
        onOpenChange={onOpenChange}
        host={props.host ?? "orders"}
        onDone={onDone}
        onSettled={onSettled}
        {...(props.onCloseAutoFocus ? { onCloseAutoFocus: props.onCloseAutoFocus } : {})}
      />
    </QueryClientProvider>
  );
  return { ...view, onOpenChange, onDone, onSettled };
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
const footer = () => screen.getByTestId("undo-fulfilment-footer");
const footerButton = (name: string) => within(footer()).queryByRole("button", { name });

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

  it("FR4-4 (UF-QA-2): null with NO lines and NO refusals: `Nothing to undo on this order.` AND, beside it, the unknown sentence (units may still be out)", async () => {
    readAnswer = answer(200, makeReply({ lines: [], refused: [], manualLeg: null }));
    renderDialog();
    const nothing = await screen.findByText(C.nothingToUndo);
    const unknown = screen.getByText(C.manualLegUnknown);
    expect(nothing.nextElementSibling).toBe(unknown);
    expect(within(dialog()).queryByRole("button", { name: /^Put back/ })).toBeNull();
    expect(screen.queryByText(C.notPackedAgain)).toBeNull();
    expect(screen.queryByText(C.storeUnchanged)).toBeNull();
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
    const button = confirmButton();
    fireEvent.click(button);
    fireEvent.click(button);
    await act(async () => {});
    expect(posts()).toHaveLength(1);
    // FR3-2: in flight, the same button reads BUSY_LABEL, disabled.
    expect(button).toHaveTextContent(C.busy);
    expect(button).toBeDisabled();
    await act(async () => pending.release(answer(200, { restored: [], ledgerChecked: true })));
    await screen.findByTestId("undo-fulfilment-result");
    expect(posts()).toHaveLength(1);
  });

  it("Cancel closes; while a POST is in flight it is dropped; after the result the same button reads Close and closes", async () => {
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
    // FR3-3: after a result the footer's button is Close (the copy changed; the close is the same).
    expect(footerButton(C.cancel)).toBeNull();
    fireEvent.click(footerButton(C.close)!);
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

  it("done without ledgerChecked (an older server): the sentences plus the no-check sentence, and no store sentence", async () => {
    postAnswer = answer(200, { restored: [{ itemId: "it-1", quantity: 8, locationId: 3 }] });
    readAnswer = answer(200, makeReply({ lines: [single("it-2", "KVP 10mg", 502, 4, 4, "Annex")] }));
    renderDialog();
    await loaded();
    await confirmAndSettle();
    expect(resultSentences()).toEqual([C.putBack(8), C.notPutBack("KVP 10mg", 4), C.noLedgerCheck]);
    expect(screen.queryByText(C.storeUnchanged)).toBeNull();
    // FR3-3: the confirm-time sentences go with the result (M2 kept "not packed again" here).
    expect(screen.queryByText(C.notPackedAgain)).toBeNull();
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
    // (A 429 is not a result: FR3-3, its own suite below.)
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

  it("after an outcome the read is asked again, yet NO row shows: neither the sent line nor what the re-read still lists (FR3-3)", async () => {
    postAnswer = answer(200, { restored: [{ itemId: "it-1", quantity: 8, locationId: 3 }], ledgerChecked: true });
    renderDialog();
    await loaded();
    fireEvent.click(checkboxes()[1]); // send TIRZ only
    readAnswer = answer(200, makeReply({ lines: [single("it-2", "KVP 10mg", 502, 4, 4, "Annex")], generatedAt: "2026-12-07T10:05:00.000Z" }));
    await confirmAndSettle();
    expect(reads().length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/^TIRZ 30mg — /)).toBeNull();
    expect(screen.queryByText(/^KVP 10mg — /)).toBeNull();
    expect(checkboxes()).toHaveLength(0);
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

// ===========================================================================
// FR3 — the UI review's fix round
// ===========================================================================

describe("FR3: the new copy (PENDING KRIS), one exported constant each", () => {
  it("BUSY_LABEL, CLOSE, DEEP_LINK_LOAD_FAILED and QTY_LABEL read exactly as proposed", () => {
    expect(BUSY_LABEL).toBe("Putting back…");
    expect(CLOSE).toBe("Close");
    expect(DEEP_LINK_LOAD_FAILED).toBe("Couldn't load that order. Try again.");
    expect(QTY_LABEL("TIRZ 30mg")).toBe("Units of TIRZ 30mg to put back");
  });
});

describe("FR3-1 (UF-UCR-1): a re-read keeps the edits of every line it leaves unchanged", () => {
  /** A manual refetch of the read (the dialog's own key), answered by `next` and rendered. */
  async function rereadWith(next: UndoFulfilmentReply) {
    const before = reads().length;
    readAnswer = answer(200, next);
    await act(async () => {
      await client.refetchQueries({ queryKey: ["undo-fulfilment", "ord-1"] });
    });
    expect(reads()).toHaveLength(before + 1);
    // react-query tells its observers on a timer: let the dialog render the new reply.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  }

  it("an identical reply with a new generatedAt: the unticked row stays unticked and the typed quantity stays", async () => {
    renderDialog();
    await loaded();
    fireEvent.change(quantities()[0], { target: { value: "5" } });
    fireEvent.click(checkboxes()[1]);
    expect(confirmButton()).toHaveTextContent(C.confirm(5));

    await rereadWith(makeReply({ generatedAt: "2026-12-07T10:05:00.000Z" }));

    expect(quantities()[0].value).toBe("5");
    expect(checkboxes()[0]).toHaveAttribute("data-state", "checked");
    expect(checkboxes()[1]).toHaveAttribute("data-state", "unchecked");
    expect(screen.getByText("TIRZ 30mg — 5 back to Office")).toBeInTheDocument();
    expect(confirmButton()).toHaveTextContent(C.confirm(5));
  });

  // FR4-2 (UF-FD3-2) replaces FR3-1's "ticked, at the new maxUnits" for an
  // UNTICKED row: its quantity resets, its untick stays.
  it("FR4-2: a changed maxUnits resets THAT row's quantity to the new maxUnits, but a row the operator unticked STAYS unticked and N excludes it; the other row keeps its edit", async () => {
    renderDialog();
    await loaded();
    fireEvent.change(quantities()[0], { target: { value: "5" } });
    fireEvent.click(checkboxes()[0]);
    fireEvent.change(quantities()[1], { target: { value: "2" } });
    expect(confirmButton()).toHaveTextContent(C.confirm(2));

    await rereadWith(
      makeReply({
        generatedAt: "2026-12-07T10:05:00.000Z",
        lines: [single("it-1", "TIRZ 30mg", 501, 6), single("it-2", "KVP 10mg", 502, 4, 4, "Annex")],
      })
    );

    expect(checkboxes()[0]).toHaveAttribute("data-state", "unchecked");
    expect(quantities()[0].value).toBe("6");
    expect(quantities()[0]).toBeDisabled();
    expect(screen.getByText("TIRZ 30mg — 6 back to Office")).toBeInTheDocument();
    expect(quantities()[1].value).toBe("2");
    expect(confirmButton()).toHaveTextContent(C.confirm(2));
    // And Confirm leaves it out of the body.
    await confirmAndSettle();
    expect(postedBody().items).toEqual([{ itemId: "it-2", productId: 502, quantity: 2, locationId: 4, expectedUnits: 4 }]);
  });

  it("FR4-2: the reset unticked row is an ordinary row again: ticking it counts it at the new maxUnits", async () => {
    renderDialog();
    await loaded();
    fireEvent.click(checkboxes()[0]);
    await rereadWith(
      makeReply({
        generatedAt: "2026-12-07T10:05:00.000Z",
        lines: [single("it-1", "TIRZ 30mg", 501, 6), single("it-2", "KVP 10mg", 502, 4, 4, "Annex")],
      })
    );
    expect(checkboxes()[0]).toHaveAttribute("data-state", "unchecked");
    expect(confirmButton()).toHaveTextContent(C.confirm(4));
    fireEvent.click(checkboxes()[0]);
    expect(checkboxes()[0]).toHaveAttribute("data-state", "checked");
    expect(quantities()[0].value).toBe("6");
    expect(confirmButton()).toHaveTextContent(C.confirm(10));
  });

  it("FR4-2 control: a TICKED row whose maxUnits changed stays ticked, at the new maxUnits (its typed quantity reset)", async () => {
    renderDialog();
    await loaded();
    fireEvent.change(quantities()[0], { target: { value: "5" } });
    await rereadWith(
      makeReply({
        generatedAt: "2026-12-07T10:05:00.000Z",
        lines: [single("it-1", "TIRZ 30mg", 501, 6), single("it-2", "KVP 10mg", 502, 4, 4, "Annex")],
      })
    );
    expect(checkboxes()[0]).toHaveAttribute("data-state", "checked");
    expect(quantities()[0].value).toBe("6");
    expect(confirmButton()).toHaveTextContent(C.confirm(10));
  });

  it("a changed location resets that row too", async () => {
    renderDialog();
    await loaded();
    fireEvent.change(quantities()[1], { target: { value: "2" } });
    await rereadWith(
      makeReply({
        generatedAt: "2026-12-07T10:05:00.000Z",
        lines: [single("it-1", "TIRZ 30mg", 501, 8), single("it-2", "KVP 10mg", 502, 4, 3, "Office")],
      })
    );
    expect(quantities()[1].value).toBe("4");
    expect(screen.getByText("KVP 10mg — 4 back to Office")).toBeInTheDocument();
  });

  it("FR4-2: a changed location keeps an untick too", async () => {
    renderDialog();
    await loaded();
    fireEvent.change(quantities()[1], { target: { value: "2" } });
    fireEvent.click(checkboxes()[1]);
    await rereadWith(
      makeReply({
        generatedAt: "2026-12-07T10:05:00.000Z",
        lines: [single("it-1", "TIRZ 30mg", 501, 8), single("it-2", "KVP 10mg", 502, 4, 3, "Office")],
      })
    );
    expect(checkboxes()[1]).toHaveAttribute("data-state", "unchecked");
    expect(quantities()[1].value).toBe("4");
    expect(screen.getByText("KVP 10mg — 4 back to Office")).toBeInTheDocument();
    expect(confirmButton()).toHaveTextContent(C.confirm(8));
  });

  it("a line the re-read no longer lists drops; when it comes back it starts from its default", async () => {
    renderDialog();
    await loaded();
    fireEvent.change(quantities()[1], { target: { value: "2" } });
    await rereadWith(makeReply({ generatedAt: "2026-12-07T10:05:00.000Z", lines: [single("it-1", "TIRZ 30mg", 501, 8)] }));
    expect(quantities()).toHaveLength(1);
    await rereadWith(makeReply({ generatedAt: "2026-12-07T10:06:00.000Z" }));
    expect(quantities().map((input) => input.value)).toEqual(["8", "4"]);
  });
});

describe("FR3-2 (UF-UOC-1): the busy label", () => {
  it("while the POST is in flight Confirm reads BUSY_LABEL (disabled); the result replaces it", async () => {
    const pending = held();
    postAnswer = pending.answer;
    renderDialog();
    await loaded();
    fireEvent.click(confirmButton());
    await act(async () => {});
    const busy = within(footer()).getByRole("button", { name: C.busy });
    expect(busy).toBeDisabled();
    expect(within(dialog()).queryByRole("button", { name: /^Put back \d+ units?$/ })).toBeNull();
    await act(async () => pending.release(answer(200, { restored: [], ledgerChecked: true })));
    await screen.findByTestId("undo-fulfilment-result");
    expect(within(dialog()).queryByRole("button", { name: C.busy })).toBeNull();
  });
});

describe("FR3-3 (UF-UOC-2 + UF-UCR-6): once there is a result, it is all that shows", () => {
  it("after `done`: no rows, no refusals, no confirm-time sentences, no manual-leg line, and the footer reads Close", async () => {
    readAnswer = answer(200, makeReply({
      refused: [{ itemId: "r", lineName: "Refused line", reason: "untraceable" }],
      manualLeg: { units: 22 },
    }));
    postAnswer = answer(200, { restored: [{ itemId: "it-1", quantity: 8, locationId: 3 }, { itemId: "it-2", quantity: 4, locationId: 4 }], ledgerChecked: true });
    renderDialog();
    await loaded();
    expect(screen.getByText(C.notPackedAgain)).toBeInTheDocument();
    expect(screen.getByText(C.manualLeg(22))).toBeInTheDocument();
    await confirmAndSettle();

    expect(resultSentences()).toEqual([C.putBack(12)]);
    expect(checkboxes()).toHaveLength(0);
    expect(quantities()).toHaveLength(0);
    expect(screen.queryByTestId("undo-fulfilment-lines")).toBeNull();
    expect(screen.queryByTestId("undo-fulfilment-refused")).toBeNull();
    for (const sentence of [C.notPackedAgain, C.storeUnchanged, C.manualLeg(22), C.manualLegUnknown]) {
      expect(screen.queryByText(sentence)).toBeNull();
    }
    expect(footerButton(C.close)).not.toBeNull();
    expect(footerButton(C.cancel)).toBeNull();
    expect(within(footer()).getAllByRole("button")).toHaveLength(1);
  });

  it("a 409 (the order changed) shows the result only", async () => {
    postAnswer = answer(409, { error: "x", code: "UNDO_LEDGER_MISMATCH" });
    renderDialog();
    await loaded();
    await confirmAndSettle();
    expect(resultSentences()).toEqual([C.mismatch]);
    expect(checkboxes()).toHaveLength(0);
    expect(screen.queryByText(C.notPackedAgain)).toBeNull();
    expect(screen.queryByText(C.storeUnchanged)).toBeNull();
    expect(footerButton(C.close)).not.toBeNull();
  });

  it("cancelled is said ONCE: a 400 ORDER_CANCELLED whose re-read is cancelled too", async () => {
    postAnswer = answer(400, { error: "x", code: "ORDER_CANCELLED" });
    renderDialog();
    await loaded();
    readAnswer = answer(200, makeReply({ cancelled: true, lines: [], refused: [], manualLeg: null, generatedAt: "2026-12-07T10:05:00.000Z" }));
    await confirmAndSettle();
    expect(screen.getAllByText(C.cancelled)).toHaveLength(1);
    expect(resultSentences()).toEqual([C.cancelled]);
  });

  it("session ended is said ONCE: a 401 whose re-read is a 401 too", async () => {
    postAnswer = answer(401, {});
    renderDialog();
    await loaded();
    readAnswer = answer(401, {});
    await confirmAndSettle();
    expect(reads().length).toBeGreaterThanOrEqual(2);
    // The re-read's 401 has landed: its state would print the same sentence.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(client.getQueryState(["undo-fulfilment", "ord-1"])?.status).toBe("error");
    expect(screen.getAllByText(C.sessionEnded)).toHaveLength(1);
    expect(resultSentences()).toEqual([C.sessionEnded]);
  });

  it("a 429 latches nothing: the sentence above the rows, the rows and their edits intact, Confirm still there, no extra read", async () => {
    postAnswer = answer(429, { error: "x" });
    const { onDone, onSettled } = renderDialog();
    await loaded();
    fireEvent.change(quantities()[0], { target: { value: "5" } });
    const before = reads().length;
    fireEvent.click(confirmButton());
    const sentence = await screen.findByText(C.tooManyRequests);
    expect(posts()).toHaveLength(1);

    // Above the rows, in the dialog's body.
    const lines = screen.getByTestId("undo-fulfilment-lines");
    expect(sentence.compareDocumentPosition(lines) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId("undo-fulfilment-result")).toBeNull();
    expect(checkboxes()).toHaveLength(2);
    expect(quantities()[0].value).toBe("5");
    expect(screen.getByText(C.notPackedAgain)).toBeInTheDocument();
    expect(confirmButton()).toHaveTextContent(C.confirm(9));
    expect(confirmButton()).toBeEnabled();
    expect(footerButton(C.cancel)).not.toBeNull();
    await act(async () => {});
    expect(reads()).toHaveLength(before);
    expect(onDone).not.toHaveBeenCalled();
    expect(onSettled).not.toHaveBeenCalled();

    // Confirm again: it sends, and the 429 sentence goes with the result.
    postAnswer = answer(200, { restored: [{ itemId: "it-1", quantity: 5, locationId: 3 }, { itemId: "it-2", quantity: 4, locationId: 4 }], ledgerChecked: true });
    await confirmAndSettle();
    expect(posts()).toHaveLength(2);
    expect(resultSentences()).toEqual([C.putBack(9)]);
    expect(screen.queryByText(C.tooManyRequests)).toBeNull();
  });
});

describe("FR3-8 (UF-UCR-9): onSettled hears every outcome but a 429", () => {
  it.each<[string, Answer, Record<string, unknown>]>([
    ["done", answer(200, { restored: [], ledgerChecked: true }), { kind: "done", restoredByKey: {}, ledgerChecked: true }],
    ["refused (a ledger mismatch)", answer(409, { error: "x", code: "UNDO_LEDGER_MISMATCH" }), { kind: "refused", code: "UNDO_LEDGER_MISMATCH", status: 409 }],
    ["unknown", answer(500, {}), { kind: "unknown" }],
    ["session-ended", answer(401, {}), { kind: "session-ended" }],
  ])("%s: once, with the outcome", async (_label, reply, expected) => {
    postAnswer = reply;
    const { onSettled, onDone } = renderDialog();
    await loaded();
    await confirmAndSettle();
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith(expected);
    if (expected.kind === "done") {
      // onDone stays as it was, and comes first.
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(onDone.mock.invocationCallOrder[0]).toBeLessThan(onSettled.mock.invocationCallOrder[0]);
    } else {
      expect(onDone).not.toHaveBeenCalled();
    }
  });
});

describe("FR3-10 (UF-UOC-3 + UF-UOC-4): the live region, focus to Close, and the host's focus return", () => {
  const live = () => within(dialog()).getByTestId("undo-fulfilment-live");

  it("the polite status region is there from the first render (while the read loads), empty; after an outcome it holds the result", async () => {
    const pending = held();
    readAnswer = pending.answer;
    renderDialog();
    await screen.findByTestId("undo-fulfilment-loading");
    expect(live()).toHaveAttribute("role", "status");
    expect(live()).toHaveAttribute("aria-live", "polite");
    expect(live()).toBeEmptyDOMElement();
    await act(async () => pending.release(answer(200, makeReply())));
    await loaded();
    expect(live()).toBeEmptyDOMElement();

    readAnswer = answer(200, makeReply());
    postAnswer = answer(200, { restored: [{ itemId: "it-1", quantity: 8, locationId: 3 }, { itemId: "it-2", quantity: 4, locationId: 4 }], ledgerChecked: true });
    await confirmAndSettle();
    expect(live()).toContainElement(result());
    expect(live()).toHaveTextContent(C.putBack(12));
  });

  it("FR4-3 (UF-FD3-5): once there is a result, Close is described by it (its aria-describedby resolves to the result's text); before, the button has none", async () => {
    renderDialog();
    await loaded();
    expect(footerButton(C.cancel)).not.toHaveAttribute("aria-describedby");
    readAnswer = answer(200, makeReply());
    postAnswer = answer(200, { restored: [{ itemId: "it-1", quantity: 8, locationId: 3 }, { itemId: "it-2", quantity: 4, locationId: 4 }], ledgerChecked: true });
    await confirmAndSettle();
    const close = footerButton(C.close)!;
    const describedBy = close.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toBe(result());
    expect(close).toHaveAccessibleDescription(C.putBack(12));
  });

  it("FR4-3: a result of several sentences describes Close with all of them", async () => {
    postAnswer = answer(200, { restored: [{ itemId: "it-1", quantity: 8, locationId: 3 }], ledgerChecked: false });
    renderDialog();
    await loaded();
    await confirmAndSettle();
    expect(resultSentences()).toEqual([C.putBack(8), C.notPutBack("KVP 10mg", 4), C.noLedgerCheck]);
    const close = footerButton(C.close)!;
    expect(document.getElementById(close.getAttribute("aria-describedby")!)).toBe(result());
    for (const sentence of resultSentences()) {
      expect(close).toHaveAccessibleDescription(new RegExp(sentence!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
  });

  it("focus lands on Close once there is a result (from Confirm, which the result takes away)", async () => {
    postAnswer = answer(409, { error: "x", code: "UNDO_LEDGER_MISMATCH" });
    renderDialog();
    await loaded();
    // Radix focuses the footer's first button on open; the operator is on Confirm when they tap it.
    act(() => confirmButton().focus());
    expect(confirmButton()).toHaveFocus();
    await confirmAndSettle();
    await waitFor(() => expect(footerButton(C.close)).toHaveFocus());
  });

  it("the host's onCloseAutoFocus is the content's: closing the dialog calls it", async () => {
    const onCloseAutoFocus = jest.fn();
    let open = true;
    const onOpenChange = jest.fn((next: boolean) => {
      open = next;
    });
    const view = renderDialog({ onCloseAutoFocus, onOpenChange });
    await loaded();
    fireEvent.click(footerButton(C.cancel)!);
    expect(open).toBe(false);
    view.rerender(
      <QueryClientProvider client={client}>
        <UndoFulfilmentDialog orderId="ord-1" open={open} onOpenChange={onOpenChange} host="orders" onCloseAutoFocus={onCloseAutoFocus} />
      </QueryClientProvider>
    );
    await waitFor(() => expect(onCloseAutoFocus).toHaveBeenCalledTimes(1));
  });
});

describe("FR3-11 (UF-UOC-5..7): the row's names, its input, the phone layout and the footer", () => {
  it("each input is named QTY_LABEL(line)", async () => {
    renderDialog();
    await loaded();
    expect(within(dialog()).getByRole("spinbutton", { name: "Units of TIRZ 30mg to put back" })).toBe(quantities()[0]);
    expect(within(dialog()).getByRole("spinbutton", { name: "Units of KVP 10mg to put back" })).toBe(quantities()[1]);
  });

  it("each checkbox is named `{line} — {location}`, with no number in it, and the name does not follow the quantity", async () => {
    readAnswer = answer(200, makeReply({ lines: [single("it-1", "Widget", 501, 8)] }));
    renderDialog();
    await loaded();
    const box = within(dialog()).getByRole("checkbox", { name: "Widget — Office" });
    expect(box.getAttribute("aria-label")).not.toMatch(/\d/);
    fireEvent.change(quantities()[0], { target: { value: "3" } });
    expect(within(dialog()).getByRole("checkbox", { name: "Widget — Office" })).toBe(box);
    expect(box.getAttribute("aria-label")).not.toMatch(/\d/);
  });

  it("an input selects its text on focus", async () => {
    renderDialog();
    await loaded();
    const select = jest.spyOn(HTMLInputElement.prototype, "select");
    try {
      fireEvent.focus(quantities()[1]);
      expect(select).toHaveBeenCalledTimes(1);
      expect(select.mock.contexts[0]).toBe(quantities()[1]);
    } finally {
      select.mockRestore();
    }
  });

  it("the row's text breaks words and stands first below `sm`; the footer is sticky at the bottom on the dialog's background", async () => {
    renderDialog();
    await loaded();
    const text = screen.getByText("TIRZ 30mg — 8 back to Office");
    expect(text).toHaveClass("break-words", "order-first", "sm:order-none");
    expect(text.parentElement).toHaveClass("flex-col", "sm:flex-row");
    expect(footer()).toHaveClass("sticky", "bottom-0", "bg-background");
  });
});
