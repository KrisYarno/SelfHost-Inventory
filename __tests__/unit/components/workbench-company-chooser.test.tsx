/** @jest-environment jsdom */
//
// Facelift F3 S1R-a2 (spec §15.10, approved by Kris 2026-12-02 with its copy;
// plan A2-5 to A2-7, REV 2.1 FV-1, FV-4, FV-7, FV-9, FV-12) — EACH USER
// CHOOSES WHICH OF THEIR COMPANIES THE TO PACK SCREEN SHOWS.
//
//   1. `CompanyChooser` alone (presentational): nothing with fewer than 2
//      memberships; a "Companies" button opening one checkbox per company in
//      the list's order; the last checked box disabled, with its
//      `aria-description`; each change reports the new ids and closes the menu.
//   2. `showingLine` (pure): every form of the scope line.
//   3. `ToPackList` UN-MOCKED: the real `useToPackCompanies`, the real queue
//      hooks and a real QueryClient, with only `fetch`, `next-auth/react` and
//      localStorage standing in (FV-1). No queue read before the session has
//      loaded, and the FIRST To pack read already carries the saved choice; a
//      read without it is never made. Then the control's placement, the lines
//      in place (between the stale line and the region; never over Find any
//      order or the fall-through), and a change of choice never showing
//      another choice's rows (FV-7).
//
// The Radix menu needs the pointer shims of the existing menu suites
// (`__tests__/components/products/product-actions-menu.test.tsx`, FV-9).
//
// F3 S1R-a2 FR1, still un-mocked: a saved choice that lost EVERY company says
// "Couldn't apply ..." with 2 or more memberships, sends no `companies=`, and
// a choice clears it (CR-1); the button and "Couldn't load your companies."
// hide over the search fall-through (CR-4); the button goes when the session
// has no user key (OC-5, with the real hook); the chevron is `aria-hidden`
// and the header text takes `basis-48` only beside the button (CR-7 (5), (4)).
// The gates only a stubbed hook can isolate (OC-5's `canChoose` alone, the
// empty-choice belt) are in `workbench-company-chooser-gates.test.tsx`.
//
// F3 S1R-a2 FR2, still un-mocked and with a COLD list cache: a line drawn
// from a filtered read's echo waits until the company list has loaded or
// failed, so a lost choice never flashes "Couldn't apply ..." first (QA-2,
// FD1-2, FD1-3); the button stays through an unauthenticated session after a
// signed-in one (the latch, QA-1). The real next-auth provider's transitions
// (a failed or stalled session read) are in
// `workbench-company-session.test.tsx`.

import * as React from "react";
import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

jest.mock("next-auth/react", () => ({ useSession: jest.fn() }));

import { useSession } from "next-auth/react";
import { CompanyChooser } from "@/components/workbench/company-chooser";
import { ToPackList } from "@/components/workbench/to-pack-list";
import { useToPackCompanies } from "@/hooks/use-to-pack-companies";
import { showingLine } from "@/lib/workbench/to-pack-copy";
import type { QueueListReply } from "@/types/workbench-queue";
import {
  makeA1ListReply,
  makeNoMembershipsListReply,
  makeQueueAllReply,
  makeQueueListReply,
  makeQueueRow,
} from "../../fixtures/workbench-queue";
import { shrinkableChildren } from "../../support/flex-shrink";

// ---------------------------------------------------------------------------
// Radix's menu in jsdom (the recipe of product-actions-menu.test.tsx)
// ---------------------------------------------------------------------------

class PointerEvent extends MouseEvent {
  pointerType: string;
  pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerType = init.pointerType ?? "";
    this.pointerId = init.pointerId ?? 0;
  }
}

beforeAll(() => {
  Object.defineProperty(window, "PointerEvent", { value: PointerEvent, configurable: true, writable: true });
  Element.prototype.hasPointerCapture = jest.fn(() => false) as never;
  Element.prototype.setPointerCapture = jest.fn() as never;
  Element.prototype.releasePointerCapture = jest.fn() as never;
  Element.prototype.scrollIntoView = jest.fn() as never;
});
afterAll(() => {
  delete (window as unknown as { PointerEvent?: unknown }).PointerEvent;
});

// VERBATIM (spec §15.10, plan A2-6, A2-7, FV-9).
const COMPANIES = "Companies";
const LAST_STAYS = "At least one company stays chosen.";
const NOT_APPLIED = "Couldn't apply your company choice. Showing all of them.";
const NOT_LOADED = "Couldn't load your companies.";

const ADVANCED = { id: "co-a", name: "Advanced Research Pep" };
const AWAKE = { id: "co-b", name: "Awake" };
const CEDAR = { id: "co-c", name: "Cedar" };

const companiesButton = () => screen.queryByRole("button", { name: COMPANIES });
const boxes = () => within(screen.getByRole("menu")).getAllByRole("menuitemcheckbox");

// ===========================================================================
// 1. CompanyChooser alone
// ===========================================================================

describe("[A2-6] CompanyChooser: props only", () => {
  function setup(companies: Array<{ id: string; name: string }>, chosen: string[]) {
    const onChange = jest.fn();
    render(<CompanyChooser companies={companies} chosen={chosen} onChange={onChange} />);
    return onChange;
  }

  it.each([
    ["no membership", []],
    ["one membership", [ADVANCED]],
  ])("%s: nothing to choose, so nothing renders", (_label, companies) => {
    const { container } = render(<CompanyChooser companies={companies} chosen={companies.map((c) => c.id)} onChange={jest.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("two or more: a Companies button opening one checkbox per company, in the list's order, checked when chosen", async () => {
    const user = userEvent.setup();
    setup([ADVANCED, AWAKE, CEDAR], ["co-a", "co-c"]);
    expect(companiesButton()).toHaveAttribute("aria-haspopup", "menu");
    await user.click(companiesButton()!);
    expect(boxes().map((box) => box.textContent)).toEqual(["Advanced Research Pep", "Awake", "Cedar"]);
    expect(boxes().map((box) => box.getAttribute("aria-checked"))).toEqual(["true", "false", "true"]);
    // Two checked: neither is the last.
    for (const box of boxes()) expect(box).not.toHaveAttribute("aria-disabled");
  });

  it("the last checked box is disabled, with its aria-description, and a press on it changes nothing", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onChange = setup([ADVANCED, AWAKE], ["co-b"]);
    await user.click(companiesButton()!);
    const [advanced, awake] = boxes();
    expect(awake).toHaveAttribute("aria-checked", "true");
    expect(awake).toHaveAttribute("aria-disabled", "true");
    expect(awake).toHaveAttribute("aria-description", LAST_STAYS);
    expect(advanced).not.toHaveAttribute("aria-disabled");
    expect(advanced).not.toHaveAttribute("aria-description");
    await user.click(awake);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("unchecking reports the rest, in the list's order, and the menu closes (one change, one read)", async () => {
    const user = userEvent.setup();
    const onChange = setup([ADVANCED, AWAKE, CEDAR], ["co-c", "co-a", "co-b"]);
    await user.click(companiesButton()!);
    await user.click(boxes()[1]);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["co-a", "co-c"]);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("checking adds it, in the list's order", async () => {
    const user = userEvent.setup();
    const onChange = setup([ADVANCED, AWAKE, CEDAR], ["co-c"]);
    await user.click(companiesButton()!);
    await user.click(boxes()[0]);
    expect(onChange).toHaveBeenCalledWith(["co-a", "co-c"]);
  });

  it("[FR1 CR-7 (5)] the chevron is decoration: aria-hidden, so the button's name is 'Companies' alone", () => {
    setup([ADVANCED, AWAKE], ["co-a"]);
    const chevron = companiesButton()!.querySelector("svg");
    expect(chevron).not.toBeNull();
    expect(chevron).toHaveAttribute("aria-hidden", "true");
  });
});

// ===========================================================================
// 2. showingLine, every form
// ===========================================================================

describe("[A2-7, FV-4] showingLine", () => {
  const LIST = [ADVANCED, AWAKE, CEDAR];

  it("one company, named: 'Showing {name} only.'", () => {
    expect(showingLine({ ids: ["co-b"], of: 3 }, true, LIST)).toBe("Showing Awake only.");
  });

  it("several, named: 'Showing {k} of {of} companies: {names}.', names in the LIST's order", () => {
    expect(showingLine({ ids: ["co-c", "co-a"], of: 3 }, true, LIST)).toBe(
      "Showing 2 of 3 companies: Advanced Research Pep, Cedar."
    );
  });

  it("an echoed id the list does not name (or no list): 'Showing {k} of your {of} companies.'", () => {
    expect(showingLine({ ids: ["co-a", "co-z"], of: 3 }, true, LIST)).toBe("Showing 2 of your 3 companies.");
    expect(showingLine({ ids: ["co-b"], of: 2 }, true, [])).toBe("Showing 1 of your 2 companies.");
  });

  it("FV-4: every membership echoed is NOTHING to say", () => {
    expect(showingLine({ ids: ["co-a", "co-b", "co-c"], of: 3 }, true, LIST)).toBeNull();
    expect(showingLine({ ids: ["co-a"], of: 1 }, true, [ADVANCED])).toBeNull();
  });

  it("a read that SENT a choice and got no echo (null, or absent from an older server): couldn't apply", () => {
    expect(showingLine(null, true, LIST)).toBe(NOT_APPLIED);
    expect(showingLine(undefined, true, LIST)).toBe(NOT_APPLIED);
  });

  it("no choice sent and no echo: nothing", () => {
    expect(showingLine(null, false, LIST)).toBeNull();
    expect(showingLine(undefined, false, LIST)).toBeNull();
  });

  it("[FR1 CR-1] a saved choice that lost every company (none sent) and no echo: couldn't apply", () => {
    expect(showingLine(null, false, LIST, true)).toBe(NOT_APPLIED);
    expect(showingLine(undefined, false, LIST, true)).toBe(NOT_APPLIED);
    expect(showingLine(null, false, LIST, false)).toBeNull();
  });

  it("[FR1 CR-1] `lost` never changes a line drawn from an echo", () => {
    expect(showingLine({ ids: ["co-b"], of: 3 }, false, LIST, true)).toBe("Showing Awake only.");
    expect(showingLine({ ids: ["co-a", "co-b", "co-c"], of: 3 }, false, LIST, true)).toBeNull();
  });
});

// ===========================================================================
// 3. ToPackList, un-mocked
// ===========================================================================

type Session = { data: unknown; status: "loading" | "authenticated" | "unauthenticated" };
const signedIn = (id: number): Session => ({ data: { user: { id, isAdmin: false } }, status: "authenticated" });
const LOADING: Session = { data: null, status: "loading" };
const KEY = (id: number) => `workbench.toPack.companies.${id}`;

type Answer = () => Promise<Response>;
const ok = (body: unknown): Answer => async () => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const refused = (status: number): Answer => async () =>
  ({ ok: false, status, json: async () => ({ error: "busy", code: "QUEUE_UNAVAILABLE" }) }) as unknown as Response;
const never: Answer = () => new Promise<Response>(() => undefined);

const companiesBody = (...rows: Array<{ id: string; name: string }>) => ({
  companies: rows.map((row) => ({ ...row, slug: row.id, createdAt: "2026-01-01", updatedAt: "2026-01-01" })),
});

/** One To pack row per company, so a narrowed reply is visible. */
const ROW_OF: Record<string, ReturnType<typeof makeQueueRow>> = {
  "co-a": makeQueueRow({ id: "a-1", orderNumber: "1001" }),
  "co-b": makeQueueRow({ id: "b-1", orderNumber: "2001" }),
  "co-c": makeQueueRow({ id: "c-1", orderNumber: "3001" }),
};

let session: Session;
let memberships: string[];
let companiesAnswers: Answer[];
/** A case's own answer for the queue; the default is `serverReply`. */
let queueAnswer: ((url: URL) => Answer) | null;
let fetchMock: jest.Mock;
let client: QueryClient;

/** The server's rule (A2-2), small: the memberships that exactly match, else all of them, echoed. */
function serverReply(url: URL): QueueListReply {
  const raw = url.searchParams.get("companies");
  const applied = raw === null ? [] : memberships.filter((id) => raw.split(",").includes(id)).sort();
  const scope = applied.length > 0 ? applied : memberships;
  const orders = url.searchParams.get("view") === "older" ? [] : scope.map((id) => ROW_OF[id]).filter(Boolean);
  return makeQueueListReply({
    orders,
    companyFilter: applied.length > 0 ? { ids: applied, of: memberships.length } : null,
  });
}

const queueCalls = () =>
  fetchMock.mock.calls
    .map(([u]) => new URL(String(u), "http://x"))
    .filter((url) => url.pathname === "/api/workbench/queue");
const listCalls = (view: string) => queueCalls().filter((url) => url.searchParams.get("view") === view);

beforeEach(() => {
  localStorage.clear();
  session = signedIn(7);
  (useSession as jest.Mock).mockImplementation(() => session);
  memberships = ["co-a", "co-b"];
  companiesAnswers = [ok(companiesBody(ADVANCED, AWAKE))];
  queueAnswer = null;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fetchMock = jest.fn(async (input: unknown) => {
    const url = new URL(String(input), "http://x");
    if (url.pathname === "/api/companies/user") {
      return (companiesAnswers.length > 1 ? companiesAnswers.shift()! : companiesAnswers[0])();
    }
    if (url.pathname === "/api/workbench/queue") {
      if (queueAnswer !== null) return queueAnswer(url)();
      if (url.searchParams.get("view") === "all") return ok(makeQueueAllReply({ orders: [] }))();
      return ok(serverReply(url))();
    }
    throw new Error(`unexpected fetch: ${url.pathname}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  client.clear();
});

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
  const tree = () => (
    <QueryClientProvider client={client}>
      <ToPackList {...props} />
    </QueryClientProvider>
  );
  const view = render(tree());
  return { rerender: () => view.rerender(tree()) };
}

const region = () => screen.getByTestId("to-pack-region");
const scopeLine = () => screen.queryByTestId("to-pack-scope-line");
const skeletons = () => region().querySelectorAll(".animate-pulse");
const save = (ids: string[] | null) => localStorage.setItem(KEY(7), JSON.stringify(ids));

describe("[FV-1] un-mocked: no queue read before the session has loaded; the FIRST To pack read carries the saved choice", () => {
  it("loading: 0 queue requests and the skeleton; authenticated: the first request carries companies=, and none ever goes without it", async () => {
    save(["co-b"]);
    session = LOADING;
    const { rerender } = renderList();
    await act(async () => {});
    expect(queueCalls()).toHaveLength(0);
    expect(skeletons().length).toBeGreaterThan(0);

    session = signedIn(7);
    rerender();
    await waitFor(() => expect(queueCalls().length).toBeGreaterThan(0));
    const [first] = queueCalls();
    expect(first.searchParams.get("view")).toBe("to-pack");
    expect(first.searchParams.get("companies")).toBe("co-b");

    // The company list lands, the choice is intersected again (same ids, same key): still nothing without it.
    await screen.findByText("Showing Awake only.");
    expect(screen.getByText("#2001")).toBeInTheDocument();
    expect(screen.queryByText("#1001")).toBeNull();
    expect(queueCalls().every((url) => url.searchParams.get("companies") === "co-b")).toBe(true);
  });

  it("with the company list still loading, the saved choice already rides the first read (the server intersects)", async () => {
    save(["co-b"]);
    companiesAnswers = [never];
    renderList();
    await waitFor(() => expect(listCalls("to-pack").length).toBe(1));
    expect(listCalls("to-pack")[0].searchParams.get("companies")).toBe("co-b");
  });

  it("nothing saved: the first read is today's, with no companies param", async () => {
    renderList();
    await waitFor(() => expect(listCalls("to-pack").length).toBe(1));
    expect(listCalls("to-pack")[0].search).toBe("?view=to-pack");
  });
});

describe("[A2-6, FV-9] the Companies button in the header row", () => {
  it("after Find any order, outside the header text, once the list holds 2 or more memberships", async () => {
    renderList();
    await screen.findByRole("button", { name: COMPANIES });
    const findAny = screen.getByRole("button", { name: "Find any order" });
    const button = companiesButton()!;
    expect(findAny.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Outside the header text's block (OC-2b), and the row may wrap at 390 px.
    const headerText = screen.getByText("2 to pack").parentElement!;
    expect(headerText.contains(button)).toBe(false);
    expect(headerText.parentElement!.className).toContain("flex-wrap");
  });

  it("hidden with one membership", async () => {
    memberships = ["co-a"];
    companiesAnswers = [ok(companiesBody(ADVANCED))];
    renderList();
    await screen.findByText("#1001");
    await act(async () => {});
    expect(companiesButton()).toBeNull();
  });

  it("hidden while Find any order is on, and back with To pack", async () => {
    const user = userEvent.setup();
    renderList();
    await screen.findByRole("button", { name: COMPANIES });
    await user.click(screen.getByRole("button", { name: "Find any order" }));
    expect(companiesButton()).toBeNull();
    await user.click(screen.getByRole("button", { name: "Back to To pack" }));
    expect(companiesButton()).not.toBeNull();
  });

  it("a change saves the ids, reads the new choice, and never shows another choice's rows meanwhile (FV-7)", async () => {
    const user = userEvent.setup();
    renderList();
    await screen.findByText("#2001");
    expect(screen.getByText("#1001")).toBeInTheDocument();

    // The next read hangs, so what shows meanwhile is visible.
    queueAnswer = () => never;
    await user.click(companiesButton()!);
    await user.click(within(screen.getByRole("menu")).getByRole("menuitemcheckbox", { name: "Awake" }));
    expect(localStorage.getItem(KEY(7))).toBe(JSON.stringify(["co-a"]));
    await waitFor(() => expect(listCalls("to-pack").at(-1)!.searchParams.get("companies")).toBe("co-a"));
    expect(screen.queryByText("#2001")).toBeNull();
    expect(screen.queryByText("#1001")).toBeNull();
    expect(skeletons().length).toBeGreaterThan(0);
  });

  it("both list reads carry the same choice: the Older fold reads with it too", async () => {
    const user = userEvent.setup();
    save(["co-b"]);
    renderList();
    await screen.findByText("Showing Awake only.");
    await user.click(screen.getByRole("button", { name: /^Older than a week/ }));
    await waitFor(() => expect(listCalls("older")).toHaveLength(1));
    expect(listCalls("older")[0].searchParams.get("companies")).toBe("co-b");
  });
});

describe("[A2-7, FV-9, FV-12] the lines, from the To pack read's echo", () => {
  it("named, one: 'Showing Awake only.', between the stale line and the region", async () => {
    save(["co-b"]);
    renderList();
    const line = await screen.findByText("Showing Awake only.");
    expect(line).toBe(scopeLine());
    expect(line.compareDocumentPosition(region()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // A refresh fails over the rows on screen: the stale line comes first, then the scope line.
    queueAnswer = () => refused(503);
    await act(async () => {
      await client.refetchQueries({ queryKey: ["workbench-queue", "to-pack"] });
    });
    const stale = await screen.findByText(/couldn't refresh/);
    expect(stale.compareDocumentPosition(scopeLine()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(scopeLine()).toHaveTextContent("Showing Awake only.");
    // F3 PANEL-1 CR-5 (FD1-2): the stale and scope lines are direct children of
    // the list's flex column and keep their content height; only the region shrinks.
    const listRoot = region().parentElement as HTMLElement;
    expect(stale.parentElement).toBe(listRoot);
    expect(scopeLine()!.parentElement).toBe(listRoot);
    expect(shrinkableChildren(listRoot, region())).toEqual([]);
  });

  it("named, several: names in the list's order", async () => {
    memberships = ["co-a", "co-b", "co-c"];
    companiesAnswers = [ok(companiesBody(ADVANCED, AWAKE, CEDAR))];
    save(["co-c", "co-a"]);
    renderList();
    await screen.findByText("Showing 2 of 3 companies: Advanced Research Pep, Cedar.");
  });

  it("the list failed: the unnamed fallback, and 'Couldn't load your companies.' under the header row (no Retry)", async () => {
    companiesAnswers = [refused(500)];
    save(["co-b"]);
    renderList();
    await screen.findByText("Showing 1 of your 2 companies.");
    const notLoaded = await screen.findByText(NOT_LOADED);
    // Directly under the header row: the row holding Find any order comes right before it.
    expect(notLoaded.previousElementSibling!.contains(screen.getByRole("button", { name: "Find any order" }))).toBe(true);
    expect(within(notLoaded.parentElement!).queryByRole("button", { name: /retry/i })).toBeNull();
    // F3 PANEL-1 CR-5 (FD1-2): the "Couldn't load" and scope lines keep their content height too.
    expect(notLoaded.parentElement).toBe(region().parentElement);
    expect(scopeLine()!.parentElement).toBe(region().parentElement);
    expect(shrinkableChildren(region().parentElement!, region())).toEqual([]);
    // The choice still went out: the server checks it.
    expect(listCalls("to-pack")[0].searchParams.get("companies")).toBe("co-b");
  });

  it("the list failed with NOTHING saved: no 'Couldn't load your companies.' (OC-11)", async () => {
    companiesAnswers = [refused(500)];
    renderList();
    await screen.findByText("#1001");
    await act(async () => {});
    expect(screen.queryByText(NOT_LOADED)).toBeNull();
    expect(scopeLine()).toBeNull();
  });

  it("FV-4: an echo of every membership says nothing (the list failed, so the saved pair was sent as is)", async () => {
    companiesAnswers = [refused(500)];
    save(["co-a", "co-b"]);
    renderList();
    await screen.findByText("#1001");
    await act(async () => {});
    expect(listCalls("to-pack")[0].searchParams.get("companies")).toBe("co-a,co-b");
    expect(scopeLine()).toBeNull();
  });

  // FR2 (QA-2): the company list used to hang here (`never`) with the line
  // showing at once; the line now waits for the list to settle, so the list
  // is held, then fails (the saved id still rides: still a choice SENT).
  it("a choice sent and an echo of null (nothing matched): couldn't apply, once the company list has settled", async () => {
    let failList: () => void = () => undefined;
    companiesAnswers = [
      () =>
        new Promise<Response>((resolve) => {
          failList = () => resolve({ ok: false, status: 500, json: async () => ({}) } as unknown as Response);
        }),
    ];
    save(["co-gone"]);
    renderList();
    await screen.findByText("#1001");
    expect(screen.getByText("#2001")).toBeInTheDocument();
    expect(listCalls("to-pack")[0].searchParams.get("companies")).toBe("co-gone");
    await act(async () => {});
    expect(scopeLine()).toBeNull();

    await act(async () => failList());
    await screen.findByText(NOT_APPLIED);
    expect(screen.getByText("#1001")).toBeInTheDocument();
    expect(screen.getByText("#2001")).toBeInTheDocument();
    expect(companiesSent().every((url) => url.searchParams.get("companies") === "co-gone")).toBe(true);
  });

  it("[Skew] a choice sent to an S1R-a1 server (no echo at all): couldn't apply", async () => {
    save(["co-b"]);
    queueAnswer = (url) =>
      ok(url.searchParams.get("view") === "all" ? makeQueueAllReply({ orders: [] }) : makeA1ListReply({ orders: [ROW_OF["co-a"], ROW_OF["co-b"]] }));
    renderList();
    await screen.findByText(NOT_APPLIED);
    expect(listCalls("to-pack")[0].searchParams.get("companies")).toBe("co-b");
  });

  it("no choice and an S1R-a1 server: nothing", async () => {
    queueAnswer = () => ok(makeA1ListReply({ orders: [ROW_OF["co-a"]] }));
    renderList();
    await screen.findByText("#1001");
    await act(async () => {});
    expect(scopeLine()).toBeNull();
  });

  it("no line while the search falls through to 'Found in all orders'", async () => {
    const user = userEvent.setup();
    save(["co-b"]);
    renderList();
    await screen.findByText("Showing Awake only.");
    await user.type(screen.getByRole("textbox", { name: "Search order number" }), "9999");
    await screen.findByText("Found in all orders", {}, { timeout: 3000 });
    expect(scopeLine()).toBeNull();
    // Find any order's read is across every company: it never carries the choice.
    await waitFor(() => expect(listCalls("all").length).toBeGreaterThan(0));
    expect(listCalls("all").every((url) => !url.searchParams.has("companies"))).toBe(true);
  });

  it("no line, and no 'Couldn't load' line, while Find any order is on", async () => {
    const user = userEvent.setup();
    companiesAnswers = [refused(500)];
    save(["co-b"]);
    renderList();
    await screen.findByText(NOT_LOADED);
    await screen.findByText("Showing 1 of your 2 companies.");
    await user.click(screen.getByRole("button", { name: "Find any order" }));
    expect(scopeLine()).toBeNull();
    expect(screen.queryByText(NOT_LOADED)).toBeNull();
    await waitFor(() => expect(listCalls("all").length).toBeGreaterThan(0));
    expect(listCalls("all").every((url) => !url.searchParams.has("companies"))).toBe(true);
  });

  it("no line on the no-memberships reply", async () => {
    save(["co-b"]);
    queueAnswer = () => ok(makeNoMembershipsListReply());
    renderList();
    await screen.findByText("You aren't a member of any store yet. Ask an admin to add you.");
    expect(scopeLine()).toBeNull();
  });
});

// ===========================================================================
// 4. F3 S1R-a2 FR1, un-mocked
// ===========================================================================

/** An earlier visit read the company list: the cache holds it (the real hook, the same client). */
async function warmList() {
  const hook = renderHook(() => useToPackCompanies(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(hook.result.current.list.length).toBeGreaterThan(0));
  hook.unmount();
  fetchMock.mockClear();
}

const companiesSent = () => queueCalls().filter((url) => url.searchParams.has("companies"));

describe("[FR1 CR-1] a saved choice that lost EVERY company says so", () => {
  beforeEach(() => {
    memberships = ["co-a", "co-b", "co-c"];
    companiesAnswers = [ok(companiesBody(ADVANCED, AWAKE, CEDAR))];
  });

  it("3 memberships: 'Couldn't apply ...', no companies= is sent, the rows are every company; a choice clears it", async () => {
    const user = userEvent.setup();
    await warmList();
    save(["co-gone", "co-lost"]);
    renderList();
    const line = await screen.findByText(NOT_APPLIED);
    expect(line).toBe(scopeLine());
    for (const order of ["#1001", "#2001", "#3001"]) expect(screen.getByText(order)).toBeInTheDocument();
    expect(listCalls("to-pack").length).toBeGreaterThan(0);
    expect(companiesSent()).toEqual([]);
    // The line is a read: the saved choice is never rewritten by it.
    expect(localStorage.getItem(KEY(7))).toBe(JSON.stringify(["co-gone", "co-lost"]));

    // Every box is checked (the filter is every company); a choice clears the line.
    await user.click(companiesButton()!);
    expect(boxes().map((box) => box.getAttribute("aria-checked"))).toEqual(["true", "true", "true"]);
    await user.click(within(screen.getByRole("menu")).getByRole("menuitemcheckbox", { name: "Cedar" }));
    expect(localStorage.getItem(KEY(7))).toBe(JSON.stringify(["co-a", "co-b"]));
    await screen.findByText("Showing 2 of 3 companies: Advanced Research Pep, Awake.");
    expect(screen.queryByText(NOT_APPLIED)).toBeNull();
    expect(listCalls("to-pack").at(-1)!.searchParams.get("companies")).toBe("co-a,co-b");
  });

  it("2 memberships (the chooser's own bound): the line shows", async () => {
    memberships = ["co-a", "co-b"];
    companiesAnswers = [ok(companiesBody(ADVANCED, AWAKE))];
    await warmList();
    save(["co-gone"]);
    renderList();
    await screen.findByText(NOT_APPLIED);
    expect(companiesButton()).not.toBeNull();
    expect(companiesSent()).toEqual([]);
  });

  it("1 membership left: no line (the chooser is hidden, so nothing could clear it), and every company's rows", async () => {
    memberships = ["co-a"];
    companiesAnswers = [ok(companiesBody(ADVANCED))];
    await warmList();
    save(["co-gone"]);
    renderList();
    await screen.findByText("#1001");
    await act(async () => {});
    expect(listCalls("to-pack").length).toBeGreaterThan(0);
    expect(companiesSent()).toEqual([]);
    expect(companiesButton()).toBeNull();
    expect(scopeLine()).toBeNull();
    expect(screen.queryByText(NOT_APPLIED)).toBeNull();
  });

  it("not over Find any order", async () => {
    const user = userEvent.setup();
    await warmList();
    save(["co-gone"]);
    renderList();
    await screen.findByText(NOT_APPLIED);
    await user.click(screen.getByRole("button", { name: "Find any order" }));
    expect(screen.queryByText(NOT_APPLIED)).toBeNull();
  });
});

describe("[FR1 CR-4] over the search fall-through ('Found in all orders'), the Companies button and 'Couldn't load' hide too", () => {
  const headerText = () => screen.getByText("2 to pack").parentElement!;

  it("the Companies button hides (and the header text's basis-48 with it), and comes back when the search clears", async () => {
    const user = userEvent.setup();
    renderList();
    await screen.findByRole("button", { name: COMPANIES });
    const search = screen.getByRole("textbox", { name: "Search order number" });
    await user.type(search, "9999");
    await screen.findByText("Found in all orders", {}, { timeout: 3000 });
    expect(companiesButton()).toBeNull();
    expect(headerText()).not.toHaveClass("basis-48");

    await user.clear(search);
    await waitFor(() => expect(screen.queryByText("Found in all orders")).toBeNull(), { timeout: 3000 });
    expect(companiesButton()).not.toBeNull();
    expect(headerText()).toHaveClass("basis-48");
  });

  it("'Couldn't load your companies.' hides while the search falls through", async () => {
    const user = userEvent.setup();
    companiesAnswers = [refused(500)];
    save(["co-b"]);
    renderList();
    await screen.findByText(NOT_LOADED);
    await screen.findByText("#2001");
    await user.type(screen.getByRole("textbox", { name: "Search order number" }), "9999");
    await screen.findByText("Found in all orders", {}, { timeout: 3000 });
    expect(screen.queryByText(NOT_LOADED)).toBeNull();
  });
});

describe("[FR1 OC-5] the Companies button only with a signed-in user's key (the real hook)", () => {
  // FR2 (QA-1, FD1-1): the last step changed. Before FR2 the button went once
  // the session read as unauthenticated; that is how next-auth reports a
  // FAILED session read, so the latched user keeps it.
  it("shown once signed in; gone while the session loads again; back, the latched user's, once it reads unauthenticated", async () => {
    const { rerender } = renderList();
    await screen.findByRole("button", { name: COMPANIES });

    session = { data: { user: { id: 7, isAdmin: false } }, status: "loading" };
    rerender();
    expect(companiesButton()).toBeNull();

    session = { data: null, status: "unauthenticated" };
    rerender();
    expect(companiesButton()).not.toBeNull();
  });

  it("[FR2] unauthenticated from the start (no latch): no button, and the list is never read", async () => {
    session = { data: null, status: "unauthenticated" };
    renderList();
    await screen.findByText("#1001");
    await act(async () => {});
    expect(companiesButton()).toBeNull();
    expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith("/api/companies/user"))).toBe(false);
  });
});

describe("[FR1 CR-7 (4)] the header text takes basis-48 only when the Companies button shows", () => {
  it("2 memberships: the button, and basis-48", async () => {
    renderList();
    await screen.findByRole("button", { name: COMPANIES });
    expect(screen.getByText("2 to pack").parentElement).toHaveClass("min-w-0", "flex-1", "basis-48");
  });

  it("1 membership: no button, and no basis-48", async () => {
    memberships = ["co-a"];
    companiesAnswers = [ok(companiesBody(ADVANCED))];
    renderList();
    await screen.findByText("1 to pack");
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith("/api/companies/user"))).toBe(true));
    await act(async () => {});
    expect(companiesButton()).toBeNull();
    const headerText = screen.getByText("1 to pack").parentElement;
    expect(headerText).toHaveClass("min-w-0", "flex-1");
    expect(headerText).not.toHaveClass("basis-48");
  });

  it("while Find any order is on: no button, and no basis-48 on the header row's text block", async () => {
    const user = userEvent.setup();
    renderList();
    await screen.findByRole("button", { name: COMPANIES });
    const textBlock = screen.getByText("2 to pack").parentElement!;
    await user.click(screen.getByRole("button", { name: "Find any order" }));
    expect(companiesButton()).toBeNull();
    expect(textBlock).not.toHaveClass("basis-48");
  });
});

// ===========================================================================
// 5. F3 S1R-a2 FR2, un-mocked, COLD list cache (no warmList)
// ===========================================================================

/**
 * Every scope line the DOM ever held, from every mutation record (a line
 * added and removed within one batch still counts), plus the line after each
 * batch; and every text that ever held "Couldn't apply".
 */
function recordLines() {
  const lines: Array<string | null> = [];
  const notApplied: string[] = [];
  const note = (text: string | null | undefined) => {
    if (text && text.includes(NOT_APPLIED)) notApplied.push(text);
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      record.addedNodes.forEach((node) => note(node.textContent));
      if (record.type === "characterData") note(record.target.textContent);
    }
    const now = scopeLine()?.textContent ?? null;
    if (lines.length === 0 || lines[lines.length - 1] !== now) lines.push(now);
    note(now);
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  return {
    lines,
    notApplied,
    stop: () => {
      note(scopeLine()?.textContent);
      observer.disconnect();
    },
  };
}

/** The company list's answer, held until the case lets it go. */
function holdList(body: unknown) {
  const held: { release: () => void } = { release: () => undefined };
  companiesAnswers = [
    () =>
      new Promise<Response>((resolve) => {
        held.release = () => resolve({ ok: true, status: 200, json: async () => body } as unknown as Response);
      }),
  ];
  return held;
}

describe("[FR2 QA-2, FD1-2, FD1-3] the echo line waits for the company list (cold cache)", () => {
  it("a fully lost choice, 3 memberships, the queue answering before the list: no line while the list loads; then 'Couldn't apply ...', storage untouched, the last read without companies=", async () => {
    memberships = ["co-a", "co-b", "co-c"];
    const list = holdList(companiesBody(ADVANCED, AWAKE, CEDAR));
    save(["co-gone"]);
    const rec = recordLines();
    renderList();
    // The first read sent the saved id and its reply (echo null) is on screen, but the line waits.
    await screen.findByText("#1001");
    expect(listCalls("to-pack")[0].searchParams.get("companies")).toBe("co-gone");
    await act(async () => {});
    expect(scopeLine()).toBeNull();
    expect(rec.notApplied).toEqual([]);

    await act(async () => list.release());
    await screen.findByText(NOT_APPLIED);
    rec.stop();
    expect(scopeLine()).toHaveTextContent(NOT_APPLIED);
    for (const order of ["#1001", "#2001", "#3001"]) expect(screen.getByText(order)).toBeInTheDocument();
    expect(listCalls("to-pack").at(-1)!.searchParams.has("companies")).toBe(false);
    expect(localStorage.getItem(KEY(7))).toBe(JSON.stringify(["co-gone"]));
    // The line appeared once, after the list: never before it, never twice.
    expect(rec.lines.filter((line) => line !== null)).toEqual([NOT_APPLIED]);
  });

  it("a stale choice for a user with 1 membership left, the queue answering first: 'Couldn't apply ...' is never in the DOM", async () => {
    memberships = ["co-a"];
    const list = holdList(companiesBody(ADVANCED));
    save(["co-gone"]);
    const rec = recordLines();
    renderList();
    await screen.findByText("#1001");
    await act(async () => {});
    await act(async () => list.release());
    await waitFor(() => expect(listCalls("to-pack").some((url) => !url.searchParams.has("companies"))).toBe(true));
    await screen.findByText("#1001");
    await act(async () => {});
    rec.stop();
    expect(rec.notApplied).toEqual([]);
    expect(rec.lines.every((line) => line === null)).toBe(true);
    expect(companiesButton()).toBeNull();
  });

  it("a choice that still applies: the named line waits for the list, then 'Showing Awake only.' (never the unnamed form first)", async () => {
    const list = holdList(companiesBody(ADVANCED, AWAKE));
    save(["co-b"]);
    const rec = recordLines();
    renderList();
    await screen.findByText("#2001");
    await act(async () => {});
    expect(scopeLine()).toBeNull();
    await act(async () => list.release());
    await screen.findByText("Showing Awake only.");
    rec.stop();
    expect(rec.lines.filter((line) => line !== null)).toEqual(["Showing Awake only."]);
    expect(listCalls("to-pack").every((url) => url.searchParams.get("companies") === "co-b")).toBe(true);
  });

  it("the list fails: the line no longer waits ('Showing 1 of your 2 companies.')", async () => {
    let failList: () => void = () => undefined;
    companiesAnswers = [
      () =>
        new Promise<Response>((resolve) => {
          failList = () => resolve({ ok: false, status: 500, json: async () => ({}) } as unknown as Response);
        }),
    ];
    save(["co-b"]);
    renderList();
    await screen.findByText("#2001");
    await act(async () => {});
    expect(scopeLine()).toBeNull();
    await act(async () => failList());
    await screen.findByText("Showing 1 of your 2 companies.");
  });

  it("nothing saved: nothing to wait for, and no line", async () => {
    holdList(companiesBody(ADVANCED, AWAKE));
    renderList();
    await screen.findByText("#1001");
    await act(async () => {});
    expect(listCalls("to-pack")[0].search).toBe("?view=to-pack");
    expect(scopeLine()).toBeNull();
  });
});
