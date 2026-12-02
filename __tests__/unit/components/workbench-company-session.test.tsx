/** @jest-environment jsdom */
//
// Facelift F3 S1R-a2 FR2 (QA-1 = FD1-1, QA-4; plan A2-5 and REV 2.1 FV-1 as
// FR2 amends them) — THE TO PACK COMPANY CHOICE OVER THE REAL next-auth
// CLIENT. `jest.setup.js` mocks `next-auth/react` for every suite; this one
// unmocks it, so the REAL `SessionProvider` reads `/api/auth/session` through
// `fetch`, beside the real `useToPackCompanies`, the real queue hooks and the
// real `ToPackList`. Only `fetch` and localStorage stand in.
//
// next-auth 4.24 turns ANY failed session read (a network error, a non-2xx, a
// body that is not JSON) into a null session ("unauthenticated"), and once it
// is null it never reads again on refocus. So:
//
//   1. FV-1 as FR2 amends it: while the session read is in flight, no queue
//      read; once it answers, the FIRST To pack read carries the choice.
//   2. THE LATCH: a refocus whose session read fails keeps the user who was
//      signed in, so the next To pack read still carries the choice, the
//      scope line still names it, and the Companies button stays.
//   3. NO LATCH: the very first session read fails, so no user was ever known.
//      The reads go out unfiltered, and "Couldn't apply ..." says so when this
//      browser holds a saved choice; nothing when it holds none.
//   4. A USER SWITCH: another tab signs in as someone else (next-auth's own
//      storage broadcast reads the session again): the key moves to the new
//      user, and no later read carries the old user's choice, through a failed
//      read after it too.
//   5. THE BOUND (QA-4, fake timers): a session read that stalls holds the
//      reads for 15 s, then they go out unfiltered with the line; when the
//      session answers, the choice applies.
//
// The hook's own pins (the latch, `choiceUnavailable`, the bound, with a mocked
// `useSession`) are in `__tests__/unit/hooks/use-to-pack-companies.test.tsx`.

jest.unmock("next-auth/react");

import * as React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionProvider, useSession } from "next-auth/react";
import { ToPackList } from "@/components/workbench/to-pack-list";
import type { QueueListReply } from "@/types/workbench-queue";
import { makeQueueAllReply, makeQueueListReply, makeQueueRow } from "../../fixtures/workbench-queue";

// VERBATIM (spec §15.10, plan A2-6, A2-7).
const COMPANIES = "Companies";
const NOT_APPLIED = "Couldn't apply your company choice. Showing all of them.";

const ADVANCED = { id: "co-a", name: "Advanced Research Pep" };
const AWAKE = { id: "co-b", name: "Awake" };

/** One To pack row per company, so a narrowed reply is visible. */
const ROW_OF: Record<string, ReturnType<typeof makeQueueRow>> = {
  "co-a": makeQueueRow({ id: "a-1", orderNumber: "1001" }),
  "co-b": makeQueueRow({ id: "b-1", orderNumber: "2001" }),
};
const MEMBERSHIPS = ["co-a", "co-b"];

/** The server's rule (A2-2), small: the memberships that exactly match, else all of them, echoed. */
function serverReply(url: URL): QueueListReply {
  const raw = url.searchParams.get("companies");
  const applied = raw === null ? [] : MEMBERSHIPS.filter((id) => raw.split(",").includes(id)).sort();
  const scope = applied.length > 0 ? applied : MEMBERSHIPS;
  const orders = url.searchParams.get("view") === "older" ? [] : scope.map((id) => ROW_OF[id]);
  return makeQueueListReply({
    orders,
    companyFilter: applied.length > 0 ? { ids: applied, of: MEMBERSHIPS.length } : null,
  });
}

type Answer = () => Promise<Response>;
const okRes = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const signedInAs = (id: number): Answer => async () =>
  okRes({ user: { id, isAdmin: false, isApproved: true }, expires: "2099-01-01T00:00:00.000Z" });
const NETWORK_ERROR: Answer = async () => {
  throw new TypeError("Failed to fetch");
};
const HTML_502: Answer = async () =>
  ({
    ok: false,
    status: 502,
    json: async () => {
      throw new SyntaxError("Unexpected token '<'");
    },
  }) as unknown as Response;

/** The next answer to `/api/auth/session`; a case swaps it as the network comes and goes. */
let sessionAnswer: Answer;
let fetchMock: jest.Mock;
let client: QueryClient;
let consoleError: jest.SpyInstance;

const urls = () => fetchMock.mock.calls.map(([u]) => new URL(String(u), "http://x"));
const sessionCalls = () => urls().filter((url) => url.pathname === "/api/auth/session");
const listCalls = (view: string) =>
  urls().filter((url) => url.pathname === "/api/workbench/queue" && url.searchParams.get("view") === view);
const queueCalls = () => urls().filter((url) => url.pathname === "/api/workbench/queue");

const KEY = (id: number) => `workbench.toPack.companies.${id}`;
const save = (id: number, ids: string[]) => localStorage.setItem(KEY(id), JSON.stringify(ids));

beforeEach(() => {
  localStorage.clear();
  sessionAnswer = signedInAs(7);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fetchMock = jest.fn(async (input: unknown) => {
    const url = new URL(String(input), "http://x");
    if (url.pathname === "/api/auth/session") return sessionAnswer();
    // next-auth's client logger posts its errors here.
    if (url.pathname === "/api/auth/_log") return okRes({});
    if (url.pathname === "/api/companies/user") {
      return okRes({ companies: [ADVANCED, AWAKE].map((row) => ({ ...row, slug: row.id })) });
    }
    if (url.pathname === "/api/workbench/queue") {
      if (url.searchParams.get("view") === "all") return okRes(makeQueueAllReply({ orders: [] }));
      return okRes(serverReply(url));
    }
    throw new Error(`unexpected fetch: ${url.pathname}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  // next-auth refetches on refocus only while the page is visible.
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  // next-auth logs each failed session read; anything else still reaches the console.
  const original = console.error;
  consoleError = jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (String(args[0]).startsWith("[next-auth]")) return;
    original(...args);
  });
});

afterEach(() => {
  client.clear();
  consoleError.mockRestore();
});

/** The session as the provider reports it: "status:userId". */
function SessionStatus() {
  const { data, status } = useSession();
  const id = (data as { user?: { id?: unknown } } | null)?.user?.id;
  return <p data-testid="session-status">{`${status}:${id === undefined ? "-" : String(id)}`}</p>;
}

function renderList() {
  render(
    <SessionProvider>
      <QueryClientProvider client={client}>
        <SessionStatus />
        <ToPackList
          selectedOrder={null}
          onClear={jest.fn()}
          onOrderSelected={jest.fn()}
          opening={null}
          openError={null}
          onRetryOpen={jest.fn()}
          noLocation={false}
          locationList={{ isLoading: false, loadFailed: false, count: 2 }}
          stockLoading={false}
          stockFailed={false}
          onRetryStock={jest.fn()}
        />
      </QueryClientProvider>
    </SessionProvider>,
  );
}

const sessionStatus = () => screen.getByTestId("session-status");
const scopeLine = () => screen.queryByTestId("to-pack-scope-line");
const companiesButton = () => screen.queryByRole("button", { name: COMPANIES });
const skeletons = () => screen.getByTestId("to-pack-region").querySelectorAll(".animate-pulse");

/** The tab comes back into view: next-auth reads the session again (unless it is already null). */
async function refocus() {
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

/** The session read on refocus fails (a phone waking before its network); the network then comes back. */
async function failOnRefocus(answer: Answer = NETWORK_ERROR) {
  const back = sessionAnswer;
  sessionAnswer = answer;
  await refocus();
  await waitFor(() => expect(sessionStatus()).toHaveTextContent("unauthenticated:-"));
  sessionAnswer = back;
}

/** The To pack read again, as a poll or an invalidation would: whatever key is current. */
async function readToPackAgain() {
  await act(async () => {
    await client.refetchQueries({ queryKey: ["workbench-queue", "to-pack"], type: "active" });
  });
}

// ===========================================================================
// 1. FV-1, as FR2 amends it
// ===========================================================================

describe("[FV-1] the real provider: no queue read while the session read is in flight; the first To pack read carries the choice", () => {
  it("held, then signed in as 7: 0 queue reads before, and every To pack read carries companies=co-b", async () => {
    save(7, ["co-b"]);
    let answer: () => void = () => undefined;
    sessionAnswer = () =>
      new Promise<Response>((resolve) => {
        answer = () => resolve(okRes({ user: { id: 7, isAdmin: false, isApproved: true }, expires: "2099-01-01T00:00:00.000Z" }));
      });
    renderList();
    await waitFor(() => expect(sessionCalls()).toHaveLength(1));
    await act(async () => {});
    expect(sessionStatus()).toHaveTextContent("loading:-");
    expect(queueCalls()).toHaveLength(0);
    expect(skeletons().length).toBeGreaterThan(0);

    await act(async () => answer());
    await screen.findByText("Showing Awake only.");
    expect(listCalls("to-pack")[0].searchParams.get("companies")).toBe("co-b");
    expect(listCalls("to-pack").every((url) => url.searchParams.get("companies") === "co-b")).toBe(true);
  });
});

// ===========================================================================
// 2. The latch (QA-1 = FD1-1)
// ===========================================================================

describe("[FR2 QA-1] a session read that fails on refocus keeps the choice (the latch)", () => {
  it.each<[string, Answer]>([
    ["a network error", NETWORK_ERROR],
    ["a 502 HTML page from the proxy", HTML_502],
  ])("%s: the next To pack read still carries companies=co-b; the line still names Awake; the Companies button stays", async (_label, failure) => {
    save(7, ["co-b"]);
    renderList();
    await screen.findByText("Showing Awake only.");
    expect(listCalls("to-pack").map((url) => url.search)).toEqual(["?view=to-pack&companies=co-b"]);
    expect(companiesButton()).not.toBeNull();

    await failOnRefocus(failure);
    await readToPackAgain();
    await waitFor(() => expect(listCalls("to-pack").length).toBeGreaterThan(1));
    await act(async () => {});
    expect(listCalls("to-pack").every((url) => url.searchParams.get("companies") === "co-b")).toBe(true);
    expect(scopeLine()).toHaveTextContent("Showing Awake only.");
    expect(screen.getByText("#2001")).toBeInTheDocument();
    expect(screen.queryByText("#1001")).toBeNull();
    expect(companiesButton()).not.toBeNull();
    // next-auth never reads again by itself once its session is null: the latch is what holds.
    const reads = sessionCalls().length;
    await refocus();
    expect(sessionCalls()).toHaveLength(reads);
    expect(sessionStatus()).toHaveTextContent("unauthenticated:-");
  });
});

// ===========================================================================
// 3. No latch: the FIRST session read fails
// ===========================================================================

describe("[FR2 QA-1] the very first session read fails (no latch)", () => {
  it.each<[string, Answer]>([
    ["a network error", NETWORK_ERROR],
    ["a 502 HTML page from the proxy", HTML_502],
  ])("%s, with a saved choice: the reads are unfiltered, 'Couldn't apply ...' shows, and no Companies button", async (_label, failure) => {
    save(7, ["co-b"]);
    sessionAnswer = failure;
    renderList();
    await screen.findByText(NOT_APPLIED);
    expect(sessionStatus()).toHaveTextContent("unauthenticated:-");
    expect(scopeLine()).toHaveTextContent(NOT_APPLIED);
    expect(listCalls("to-pack").length).toBeGreaterThan(0);
    expect(listCalls("to-pack").every((url) => !url.searchParams.has("companies"))).toBe(true);
    expect(screen.getByText("#1001")).toBeInTheDocument();
    expect(screen.getByText("#2001")).toBeInTheDocument();
    expect(companiesButton()).toBeNull();
    // No user, so no list is read, and the saved choice is never rewritten.
    expect(urls().some((url) => url.pathname === "/api/companies/user")).toBe(false);
    expect(localStorage.getItem(KEY(7))).toBe(JSON.stringify(["co-b"]));
  });

  it.each<[string, Answer]>([
    ["a network error", NETWORK_ERROR],
    ["a 502 HTML page from the proxy", HTML_502],
  ])("%s, nothing saved: the reads are unfiltered and no line shows", async (_label, failure) => {
    sessionAnswer = failure;
    renderList();
    await screen.findByText("#1001");
    await act(async () => {});
    expect(sessionStatus()).toHaveTextContent("unauthenticated:-");
    expect(listCalls("to-pack").every((url) => !url.searchParams.has("companies"))).toBe(true);
    expect(scopeLine()).toBeNull();
    expect(screen.queryByText(NOT_APPLIED)).toBeNull();
  });
});

// ===========================================================================
// 4. A user switch after the latch
// ===========================================================================

describe("[FR2 QA-1] a different user authenticates after the latch", () => {
  it("the key moves to the new user: no To pack read after the switch carries the old user's choice, through a failed read after it too", async () => {
    save(7, ["co-b"]);
    save(8, ["co-a"]);
    renderList();
    await screen.findByText("Showing Awake only.");
    await failOnRefocus();

    // Another tab signs in as user 8: next-auth's own broadcast reads the session again.
    sessionAnswer = signedInAs(8);
    const before = listCalls("to-pack").length;
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "nextauth.message",
          newValue: JSON.stringify({ event: "session", data: { trigger: "getSession" } }),
        }),
      );
    });
    await waitFor(() => expect(sessionStatus()).toHaveTextContent("authenticated:8"));
    await screen.findByText("Showing Advanced Research Pep only.");
    expect(listCalls("to-pack").length).toBeGreaterThan(before);
    expect(listCalls("to-pack").slice(before).every((url) => url.searchParams.get("companies") === "co-a")).toBe(true);

    // 8 is the latch now: a failed read keeps 8's choice, never 7's.
    await failOnRefocus();
    await readToPackAgain();
    await act(async () => {});
    expect(listCalls("to-pack").slice(before).every((url) => url.searchParams.get("companies") === "co-a")).toBe(true);
    expect(scopeLine()).toHaveTextContent("Showing Advanced Research Pep only.");
    expect(screen.queryByText("#2001")).toBeNull();
    expect(localStorage.getItem(KEY(7))).toBe(JSON.stringify(["co-b"]));
    expect(localStorage.getItem(KEY(8))).toBe(JSON.stringify(["co-a"]));
  });
});

// ===========================================================================
// 5. The bound (QA-4)
// ===========================================================================

describe("[FR2 QA-4] a stalled session read holds the reads for 15 s, no longer", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  const advance = async (ms: number) => {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  };

  it("before 15 s: 0 queue reads; at 15 s: one unfiltered read and 'Couldn't apply ...'; then signed in: the next read carries the choice", async () => {
    jest.useFakeTimers();
    save(7, ["co-b"]);
    let answer: () => void = () => undefined;
    sessionAnswer = () =>
      new Promise<Response>((resolve) => {
        answer = () => resolve(okRes({ user: { id: 7, isAdmin: false, isApproved: true }, expires: "2099-01-01T00:00:00.000Z" }));
      });
    renderList();
    await advance(14_999);
    expect(sessionCalls()).toHaveLength(1);
    expect(sessionStatus()).toHaveTextContent("loading:-");
    expect(queueCalls()).toHaveLength(0);
    expect(skeletons().length).toBeGreaterThan(0);

    await advance(1);
    await advance(0);
    await advance(0);
    expect(listCalls("to-pack").map((url) => url.search)).toEqual(["?view=to-pack"]);
    expect(scopeLine()).toHaveTextContent(NOT_APPLIED);
    expect(companiesButton()).toBeNull();

    await act(async () => answer());
    await advance(0);
    await advance(0);
    await advance(0);
    expect(sessionStatus()).toHaveTextContent("authenticated:7");
    expect(listCalls("to-pack")).toHaveLength(2);
    expect(listCalls("to-pack")[1].searchParams.get("companies")).toBe("co-b");
    expect(scopeLine()).toHaveTextContent("Showing Awake only.");
    expect(screen.queryByText(NOT_APPLIED)).toBeNull();
  });
});
