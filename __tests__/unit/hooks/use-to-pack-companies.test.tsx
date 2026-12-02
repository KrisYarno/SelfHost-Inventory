/** @jest-environment jsdom */
//
// Facelift F3 S1R-a2 (spec §15.10; plan A2-5, REV 2.1 FV-1, FV-5, FV-6) — THE
// TO PACK COMPANY CHOICE'S ONE OWNER, `useToPackCompanies`.
//
//   - the saved choice: per user (`workbench.toPack.companies.<userId>`), read
//     DURING RENDER (the first render already has it), its shape guarded and
//     its ids sanitised (FV-5);
//   - the list: the memberships-only company read, as `{ id, name }` in the
//     route's order; a malformed body is a load failure;
//   - the effective filter: the saved ids still in the list, recomputed every
//     render (never pruned once), null for none, for every membership, or for
//     nothing saved; the saved ids as they are while the list is loading or
//     has failed (the server intersects anyway);
//   - `ready` only once the session is not loading; no user id, no storage;
//   - ONLY `setChosen` writes (sorted ids, or null for every company).
//
// "No queue read before ready" is pinned end to end, un-mocked, in
// `__tests__/unit/components/workbench-company-chooser.test.tsx` (FV-1).
//
// F3 S1R-a2 FR1: the list is cached PER USER and not read without a user id
// (OC-2); `canChoose` only with a signed-in user's key (OC-5); `choiceLost`
// when a saved choice names none of the loaded list's companies, never
// written (CR-1); a string id keys storage, a numeric id that is not a safe
// integer gives no key (CR-7 (9)).
//
// F3 S1R-a2 FR2: the last authenticated user id is LATCHED for the mount and
// stays the hook's user through an unauthenticated session, until a different
// id authenticates (QA-1, FD1-1); with no latch, `choiceUnavailable` says the
// browser holds a usable saved choice (QA-1); the session wait is bounded at
// 15 s (QA-4); `listSettled` once the list has loaded or failed (QA-2). The
// real next-auth provider's own transitions are pinned end to end in
// `__tests__/unit/components/workbench-company-session.test.tsx`.
//
// A REAL QueryClient over a fetch router; jsdom's own localStorage, watched.

import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as React from "react";

jest.mock("next-auth/react", () => ({ useSession: jest.fn() }));

import { useSession } from "next-auth/react";
import { useToPackCompanies } from "@/hooks/use-to-pack-companies";

type Session = { data: unknown; status: "loading" | "authenticated" | "unauthenticated" };
const signedIn = (id: unknown): Session => ({ data: { user: { id, isAdmin: false } }, status: "authenticated" });
const LOADING: Session = { data: null, status: "loading" };
const SIGNED_OUT: Session = { data: null, status: "unauthenticated" };

let session: Session;
const KEY = (id: number | string) => `workbench.toPack.companies.${id}`;

/** The route's body: the memberships, name-ascending, with the columns the hook drops. */
const companiesBody = (...rows: Array<[string, string]>) => ({
  companies: rows.map(([id, name]) => ({ id, name, slug: `${id}-slug`, createdAt: "2026-01-01", updatedAt: "2026-01-01" })),
});
const THREE = companiesBody(["co-a", "Advanced Research Pep"], ["co-b", "Awake"], ["co-c", "Cedar"]);
const TWO = companiesBody(["co-a", "Advanced Research Pep"], ["co-b", "Awake"]);

type Answer = () => Promise<Response>;
const ok = (body: unknown): Answer => async () => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const failed: Answer = async () => ({ ok: false, status: 500, json: async () => ({ error: "x" }) }) as unknown as Response;
const never: Answer = () => new Promise<Response>(() => undefined);

let fetchMock: jest.Mock;
/** The next answers for the company list, in order; the last one repeats. */
let answers: Answer[];
const companyCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/api/companies/user"));

let client: QueryClient;
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

let setItem: jest.SpyInstance;
let getItem: jest.SpyInstance;
/** Every write to a choice key (any user). */
const choiceWrites = () => setItem.mock.calls.filter(([key]) => String(key).startsWith("workbench.toPack.companies."));
const choiceReads = () => getItem.mock.calls.filter(([key]) => String(key).startsWith("workbench.toPack.companies."));

beforeEach(() => {
  localStorage.clear();
  session = signedIn(7);
  (useSession as jest.Mock).mockImplementation(() => session);
  // No retries: a failed list read is a failure at once (the hook's own read has the default).
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  answers = [ok(THREE)];
  fetchMock = jest.fn(async () => (answers.length > 1 ? answers.shift()! : answers[0])());
  global.fetch = fetchMock as unknown as typeof fetch;
  setItem = jest.spyOn(Storage.prototype, "setItem");
  getItem = jest.spyOn(Storage.prototype, "getItem");
});

afterEach(() => {
  client.clear();
  setItem.mockRestore();
  getItem.mockRestore();
});

/** Saves a raw value under a user's key, as a browser would hold it, then forgets the write. */
function save(id: number | string, raw: string) {
  localStorage.setItem(KEY(id), raw);
  setItem.mockClear();
}

function renderChoice() {
  const renders: Array<ReturnType<typeof useToPackCompanies>> = [];
  const hook = renderHook(
    () => {
      const value = useToPackCompanies();
      renders.push(value);
      return value;
    },
    { wrapper },
  );
  return { ...hook, renders };
}

const loaded = async (result: { current: ReturnType<typeof useToPackCompanies> }) =>
  waitFor(() => expect(result.current.list.length).toBeGreaterThan(0));

// ---------------------------------------------------------------------------

describe("the saved choice: per user, read during render", () => {
  it("the FIRST render already carries it (no effect in between: FV-1)", () => {
    answers = [never];
    save(7, JSON.stringify(["co-b"]));
    const { renders } = renderChoice();
    expect(renders[0].companies).toEqual(["co-b"]);
    expect(renders[0].ready).toBe(true);
  });

  it("the key is per user: workbench.toPack.companies.<userId>", () => {
    answers = [never];
    save(7, JSON.stringify(["co-b"]));
    save(8, JSON.stringify(["co-a"]));
    const { result, rerender } = renderChoice();
    expect(result.current.companies).toEqual(["co-b"]);
    session = signedIn(8);
    rerender();
    expect(result.current.companies).toEqual(["co-a"]);
    session = signedIn(9);
    rerender();
    expect(result.current.companies).toBeNull();
    expect(choiceReads().map(([key]) => key)).toEqual(expect.arrayContaining([KEY(7), KEY(8), KEY(9)]));
  });

  it.each<[string, string]>([
    ["a string", JSON.stringify("co-a")],
    ["an object", JSON.stringify({ ids: ["co-a"] })],
    ["a number", "42"],
    ["null (every company)", "null"],
    ["an array of numbers", JSON.stringify([1, 2])],
    ["an array with one non-string", JSON.stringify(["co-a", 5])],
    ["not JSON", "{not json"],
  ])("the shape is guarded: %s is no choice", (_label, raw) => {
    answers = [never];
    save(7, raw);
    const { result } = renderChoice();
    expect(result.current.companies).toBeNull();
    expect(result.current.chosen).toEqual([]);
  });
});

describe("FV-5: the saved ids are sanitised", () => {
  const long = "c".repeat(192);
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `co-${String(i).padStart(2, "0")}`);

  it.each<[string, unknown[], string[] | null]>([
    ['[""]', [""], null],
    ['[" "]', [" "], null],
    ["a 192-character id alone", [long], null],
    ["a 192-character id beside a good one", [long, "co-a"], ["co-a"]],
    ["a 191-character id", ["c".repeat(191)], ["c".repeat(191)]],
    ['"a,b" alone', ["a,b"], null],
    ['"a,b" beside a good one', ["a,b", "co-a"], ["co-a"]],
    ["21 ids", ids(21), null],
    ["20 ids", ids(20), ids(20)],
    ["21 entries that fold to 20", [...ids(20), "co-00"], ids(20)],
    ["trimmed, folded, sorted", [" co-b ", "co-a", "co-a", "co-b"], ["co-a", "co-b"]],
  ])("%s", (_label, raw, expected) => {
    answers = [never];
    save(7, JSON.stringify(raw));
    const { result } = renderChoice();
    expect(result.current.companies).toEqual(expected);
    // Sanitising is a read: it never rewrites what is saved.
    expect(choiceWrites()).toEqual([]);
    expect(localStorage.getItem(KEY(7))).toBe(JSON.stringify(raw));
  });
});

describe("the list (FV-6): the memberships-only read, as { id, name }, in the route's order", () => {
  it("reads /api/companies/user?membershipsOnly=1 and keeps only id and name", async () => {
    const { result } = renderChoice();
    await loaded(result);
    expect(companyCalls().map(([u]) => u)).toEqual(["/api/companies/user?membershipsOnly=1"]);
    expect(result.current.list).toEqual([
      { id: "co-a", name: "Advanced Research Pep" },
      { id: "co-b", name: "Awake" },
      { id: "co-c", name: "Cedar" },
    ]);
    expect(result.current.loadFailed).toBe(false);
  });

  it("a list already read stays the list through a failed refresh: no load failure", async () => {
    save(7, JSON.stringify(["co-b"]));
    answers = [ok(THREE), failed];
    const { result } = renderChoice();
    await loaded(result);
    await act(async () => {
      await client.refetchQueries({ queryKey: ["user-companies"] });
    });
    await waitFor(() => expect(companyCalls()).toHaveLength(2));
    await act(async () => {});
    expect(result.current.loadFailed).toBe(false);
    expect(result.current.list).toHaveLength(3);
    expect(result.current.companies).toEqual(["co-b"]);
  });

  it.each<[string, unknown]>([
    ["an empty object", {}],
    ["companies not an array", { companies: "co-a" }],
    ["an id that is not a string", { companies: [{ id: 1, name: "A" }] }],
    ["a row without a name", { companies: [{ id: "co-a" }] }],
    ["a null row", { companies: [null] }],
    ["an array", []],
    ["null", null],
  ])("a body that is not the list's shape is a load failure: %s", async (_label, body) => {
    answers = [ok(body)];
    save(7, JSON.stringify(["co-b"]));
    const { result } = renderChoice();
    await waitFor(() => expect(result.current.loadFailed).toBe(true));
    expect(result.current.list).toEqual([]);
    expect(result.current.companies).toEqual(["co-b"]);
    expect(choiceWrites()).toEqual([]);
  });
});

describe("the effective filter: the saved ids still in the list, recomputed every render", () => {
  it("narrowed by the list once it loads; the saved value as it is before that", async () => {
    save(7, JSON.stringify(["co-a", "co-z"]));
    const { result, renders } = renderChoice();
    expect(renders[0].companies).toEqual(["co-a", "co-z"]);
    await loaded(result);
    expect(result.current.companies).toEqual(["co-a"]);
    expect(result.current.chosen).toEqual(["co-a"]);
  });

  it("recomputed, never pruned once: a company lost and regained comes back as chosen, and nothing is written", async () => {
    save(7, JSON.stringify(["co-a", "co-c"]));
    answers = [
      ok(THREE),
      ok(companiesBody(["co-b", "Awake"], ["co-c", "Cedar"])),
      ok(companiesBody(["co-b", "Awake"])),
      ok(THREE),
    ];
    const { result } = renderChoice();
    await loaded(result);
    expect(result.current.companies).toEqual(["co-a", "co-c"]);

    await act(async () => {
      await client.refetchQueries({ queryKey: ["user-companies"] });
    });
    await waitFor(() => expect(result.current.list).toHaveLength(2));
    expect(result.current.companies).toEqual(["co-c"]);

    // None of the saved ids is still a membership: every company, never an empty filter.
    await act(async () => {
      await client.refetchQueries({ queryKey: ["user-companies"] });
    });
    await waitFor(() => expect(result.current.list).toEqual([{ id: "co-b", name: "Awake" }]));
    expect(result.current.companies).toBeNull();

    await act(async () => {
      await client.refetchQueries({ queryKey: ["user-companies"] });
    });
    await waitFor(() => expect(result.current.list).toHaveLength(3));
    expect(result.current.companies).toEqual(["co-a", "co-c"]);
    expect(choiceWrites()).toEqual([]);
    expect(localStorage.getItem(KEY(7))).toBe(JSON.stringify(["co-a", "co-c"]));
  });

  it("every membership saved is every company: null, and every box checked", async () => {
    save(7, JSON.stringify(["co-b", "co-a"]));
    answers = [ok(TWO)];
    const { result } = renderChoice();
    await loaded(result);
    expect(result.current.companies).toBeNull();
    expect(result.current.chosen).toEqual(["co-a", "co-b"]);
  });

  it("nothing saved: null, and every box checked", async () => {
    const { result } = renderChoice();
    await loaded(result);
    expect(result.current.companies).toBeNull();
    expect(result.current.chosen).toEqual(["co-a", "co-b", "co-c"]);
  });

  it("a load failure keeps the saved choice and still sends it, and never writes", async () => {
    save(7, JSON.stringify(["co-b"]));
    answers = [failed];
    const { result } = renderChoice();
    await waitFor(() => expect(result.current.loadFailed).toBe(true));
    expect(result.current.companies).toEqual(["co-b"]);
    expect(result.current.list).toEqual([]);
    expect(choiceWrites()).toEqual([]);
    expect(localStorage.getItem(KEY(7))).toBe(JSON.stringify(["co-b"]));
  });
});

describe("ready, and no user id", () => {
  it("not ready while the session is loading, ready once it is not; nothing is read from storage while loading", () => {
    answers = [never];
    save(7, JSON.stringify(["co-b"]));
    session = LOADING;
    const { result, rerender } = renderChoice();
    expect(result.current.ready).toBe(false);
    expect(result.current.companies).toBeNull();
    expect(choiceReads()).toEqual([]);
    session = signedIn(7);
    rerender();
    expect(result.current.ready).toBe(true);
    expect(result.current.companies).toEqual(["co-b"]);
  });

  // FR2 (QA-1): "signed out" moved out of this table to the case below. With
  // no latch the hook now scans for a saved choice (next-auth reports a
  // failed session read as unauthenticated), so it READS storage there; it
  // still writes nothing and sends no filter.
  it.each<[string, Session]>([
    ["a session with no user id", { data: { user: { isAdmin: false } }, status: "authenticated" }],
    ["a session with no user", { data: {}, status: "authenticated" }],
  ])("%s: ready, a null filter, and storage is neither read nor written", (_label, s) => {
    answers = [never];
    save(7, JSON.stringify(["co-b"]));
    session = s;
    const { result } = renderChoice();
    expect(result.current.ready).toBe(true);
    expect(result.current.companies).toBeNull();
    act(() => result.current.setChosen(["co-a"]));
    expect(choiceReads()).toEqual([]);
    expect(choiceWrites()).toEqual([]);
  });

  it("[FR2 QA-1] signed out with no latch: ready, a null filter, nothing written; the only reads are the scan for a saved choice", () => {
    answers = [never];
    save(7, JSON.stringify(["co-b"]));
    session = SIGNED_OUT;
    const { result } = renderChoice();
    expect(result.current.ready).toBe(true);
    expect(result.current.companies).toBeNull();
    expect(result.current.canChoose).toBe(false);
    expect(result.current.choiceUnavailable).toBe(true);
    act(() => result.current.setChosen(["co-a"]));
    expect(choiceWrites()).toEqual([]);
    expect(Array.from(new Set(choiceReads().map(([key]) => key)))).toEqual([KEY(7)]);
  });
});

describe("only setChosen writes", () => {
  it("renders, loads, refetches and intersections never write; setChosen writes the sorted ids, then the filter follows", async () => {
    const { result, rerender } = renderChoice();
    await loaded(result);
    rerender();
    await act(async () => {
      await client.refetchQueries({ queryKey: ["user-companies"] });
    });
    expect(choiceWrites()).toEqual([]);

    act(() => result.current.setChosen(["co-c", "co-a"]));
    expect(choiceWrites()).toEqual([[KEY(7), JSON.stringify(["co-a", "co-c"])]]);
    expect(result.current.companies).toEqual(["co-a", "co-c"]);
    expect(result.current.chosen).toEqual(["co-a", "co-c"]);
  });

  it("choosing every company writes null (\"all\"), never the ids", async () => {
    save(7, JSON.stringify(["co-a"]));
    const { result } = renderChoice();
    await loaded(result);
    act(() => result.current.setChosen(["co-b", "co-c", "co-a"]));
    expect(choiceWrites()).toEqual([[KEY(7), "null"]]);
    expect(result.current.companies).toBeNull();
    expect(result.current.chosen).toEqual(["co-a", "co-b", "co-c"]);
  });

  it("writes only under the signed-in user's key, and only ids", async () => {
    session = signedIn(42);
    const { result } = renderChoice();
    await loaded(result);
    act(() => result.current.setChosen(["co-b"]));
    expect(choiceWrites()).toEqual([[KEY(42), JSON.stringify(["co-b"])]]);
    expect(localStorage.getItem(KEY(42))).not.toContain("Awake");
  });
});

// ===========================================================================
// F3 S1R-a2 FR1
// ===========================================================================

describe("[FR1 OC-2] the list is cached per user, and not read without one", () => {
  const listEntries = () => client.getQueryCache().findAll({ queryKey: ["user-companies"] });

  it("two users in one QueryClient get separate cache entries, and each sees only its own list", async () => {
    answers = [ok(THREE), ok(TWO)];
    const { result, rerender } = renderChoice();
    await waitFor(() => expect(result.current.list).toHaveLength(3));

    session = signedIn(8);
    rerender();
    // The last user's list never stands in for the new user's: nothing until 8's own read lands.
    expect(result.current.list).toEqual([]);
    await waitFor(() => expect(result.current.list).toHaveLength(2));
    expect(companyCalls().map(([u]) => u)).toEqual([
      "/api/companies/user?membershipsOnly=1",
      "/api/companies/user?membershipsOnly=1",
    ]);
    expect(listEntries()).toHaveLength(2);
    expect(listEntries().map((query) => query.queryKey)).toEqual(
      expect.arrayContaining([
        ["user-companies", { membershipsOnly: true, userId: "7" }],
        ["user-companies", { membershipsOnly: true, userId: "8" }],
      ]),
    );

    // Back to 7: its own entry, from the cache (still fresh), with no new read.
    session = signedIn(7);
    rerender();
    expect(result.current.list).toHaveLength(3);
    expect(companyCalls()).toHaveLength(2);
  });

  it.each<[string, Session]>([
    ["loading", LOADING],
    ["signed out", SIGNED_OUT],
    ["a session with no user id", { data: { user: { isAdmin: false } }, status: "authenticated" }],
  ])("%s: the list is not read (no entry, no load failure); once signed in, it is", async (_label, s) => {
    session = s;
    const { result, rerender } = renderChoice();
    await act(async () => {});
    expect(companyCalls()).toHaveLength(0);
    expect(result.current.list).toEqual([]);
    expect(result.current.loadFailed).toBe(false);

    session = signedIn(7);
    rerender();
    await loaded(result);
    expect(companyCalls()).toHaveLength(1);
  });

  it("the ['user-companies'] prefix still matches the per-user entry: an invalidation by prefix reads it again", async () => {
    answers = [ok(THREE), ok(TWO)];
    const { result } = renderChoice();
    await loaded(result);
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["user-companies"] });
    });
    await waitFor(() => expect(result.current.list).toHaveLength(2));
    expect(companyCalls()).toHaveLength(2);
  });
});

describe("[FR1 OC-5] canChoose: only with a signed-in user's key", () => {
  it.each<[string, Session, boolean]>([
    ["signed in, a numeric id", signedIn(7), true],
    ["signed in, a string id", signedIn("u-7"), true],
    ["loading", LOADING, false],
    ["signed out", SIGNED_OUT, false],
    ["a session with no user id", { data: { user: { isAdmin: false } }, status: "authenticated" }, false],
    ["a session with no user", { data: {}, status: "authenticated" }, false],
    ["a numeric id that is not a safe integer", signedIn(2 ** 53), false],
  ])("%s: %s", (_label, s, expected) => {
    answers = [never];
    session = s;
    const { result } = renderChoice();
    expect(result.current.canChoose).toBe(expected);
  });

  // FR2 (QA-1, FD1-1): the last step changed. Before FR2 an unauthenticated
  // session after a signed-in one gave no choosing and no list; it is now how
  // next-auth reports a FAILED session read, so the latched user (7) stays.
  it("a list already read, then the session loading again: no choosing, and no list held for nobody; then unauthenticated: the latched user's", async () => {
    const { result, rerender } = renderChoice();
    await loaded(result);
    expect(result.current.canChoose).toBe(true);

    session = { data: { user: { id: 7, isAdmin: false } }, status: "loading" };
    rerender();
    expect(result.current.canChoose).toBe(false);
    expect(result.current.list).toEqual([]);

    session = SIGNED_OUT;
    rerender();
    expect(result.current.canChoose).toBe(true);
    expect(result.current.list).toHaveLength(3);
    expect(companyCalls()).toHaveLength(1);
  });
});

describe("[FR1 CR-7 (9)] the user id as the storage key", () => {
  it("a string user id keys storage: read and written under workbench.toPack.companies.<id>", async () => {
    session = signedIn("u-abc");
    save("u-abc", JSON.stringify(["co-b"]));
    const { result } = renderChoice();
    expect(result.current.companies).toEqual(["co-b"]);
    expect(choiceReads().map(([key]) => key)).toEqual(expect.arrayContaining([KEY("u-abc")]));
    await loaded(result);
    act(() => result.current.setChosen(["co-a"]));
    expect(choiceWrites()).toEqual([[KEY("u-abc"), JSON.stringify(["co-a"])]]);
  });

  it.each<[string, unknown]>([
    ["2^53 (not a safe integer)", 2 ** 53],
    ["a fraction", 1.5],
    ["NaN", NaN],
    ["Infinity", Infinity],
    ["an empty string", ""],
  ])("%s: no key, so no storage read, no write, no filter and no list read", async (_label, id) => {
    answers = [never];
    save(String(id), JSON.stringify(["co-b"]));
    session = signedIn(id);
    const { result } = renderChoice();
    expect(result.current.companies).toBeNull();
    act(() => result.current.setChosen(["co-a"]));
    await act(async () => {});
    expect(choiceReads()).toEqual([]);
    expect(choiceWrites()).toEqual([]);
    expect(companyCalls()).toHaveLength(0);
  });
});

describe("[FR1 CR-1] choiceLost: a saved choice that names none of the loaded list's companies", () => {
  it("false before the list loads (the saved ids ride as they are); true once it has loaded; never written", async () => {
    save(7, JSON.stringify(["co-gone", "co-lost"]));
    const { result, renders } = renderChoice();
    expect(renders[0].choiceLost).toBe(false);
    expect(renders[0].companies).toEqual(["co-gone", "co-lost"]);
    await loaded(result);
    expect(result.current.choiceLost).toBe(true);
    expect(result.current.companies).toBeNull();
    expect(result.current.chosen).toEqual(["co-a", "co-b", "co-c"]);
    expect(choiceWrites()).toEqual([]);
    expect(localStorage.getItem(KEY(7))).toBe(JSON.stringify(["co-gone", "co-lost"]));
  });

  it.each<[string, string | null]>([
    ["nothing saved", null],
    ["one saved id still in the list", JSON.stringify(["co-gone", "co-b"])],
    ["every membership saved (the filter is null, but nothing was lost)", JSON.stringify(["co-a", "co-b", "co-c"])],
  ])("false: %s", async (_label, raw) => {
    if (raw !== null) save(7, raw);
    const { result } = renderChoice();
    await loaded(result);
    expect(result.current.choiceLost).toBe(false);
  });

  it("false while the list has failed: the list never loaded, and the saved ids still ride", async () => {
    save(7, JSON.stringify(["co-gone"]));
    answers = [failed];
    const { result } = renderChoice();
    await waitFor(() => expect(result.current.loadFailed).toBe(true));
    expect(result.current.choiceLost).toBe(false);
    expect(result.current.companies).toEqual(["co-gone"]);
  });

  it("recomputed every render: lost, then the company comes back, then false again; nothing written", async () => {
    save(7, JSON.stringify(["co-a"]));
    answers = [ok(companiesBody(["co-b", "Awake"], ["co-c", "Cedar"])), ok(THREE)];
    const { result } = renderChoice();
    await loaded(result);
    expect(result.current.choiceLost).toBe(true);
    await act(async () => {
      await client.refetchQueries({ queryKey: ["user-companies"] });
    });
    await waitFor(() => expect(result.current.list).toHaveLength(3));
    expect(result.current.choiceLost).toBe(false);
    expect(result.current.companies).toEqual(["co-a"]);
    expect(choiceWrites()).toEqual([]);
  });

  it.each<[string, string[], string | null]>([
    ["choosing some", ["co-b"], JSON.stringify(["co-b"])],
    ["choosing every company (saved as null)", ["co-a", "co-b", "co-c"], "null"],
  ])("any setChosen write clears it: %s", async (_label, ids, written) => {
    save(7, JSON.stringify(["co-gone"]));
    const { result } = renderChoice();
    await loaded(result);
    expect(result.current.choiceLost).toBe(true);
    act(() => result.current.setChosen(ids));
    expect(choiceWrites()).toEqual([[KEY(7), written]]);
    expect(result.current.choiceLost).toBe(false);
  });
});

// ===========================================================================
// F3 S1R-a2 FR2
// ===========================================================================

describe("[FR2 QA-1, FD1-1] the latch: the last authenticated user id stays the hook's user while unauthenticated", () => {
  it("signed in as 7, then unauthenticated: 7's key, filter, list and canChoose stay, nothing is read again, and setChosen writes under 7", async () => {
    save(7, JSON.stringify(["co-b"]));
    const { result, rerender } = renderChoice();
    await loaded(result);
    expect(result.current.companies).toEqual(["co-b"]);

    session = SIGNED_OUT;
    rerender();
    expect(result.current.ready).toBe(true);
    expect(result.current.companies).toEqual(["co-b"]);
    expect(result.current.chosen).toEqual(["co-b"]);
    expect(result.current.canChoose).toBe(true);
    expect(result.current.list).toHaveLength(3);
    expect(result.current.listSettled).toBe(true);
    expect(result.current.choiceUnavailable).toBe(false);
    expect(companyCalls()).toHaveLength(1);

    act(() => result.current.setChosen(["co-a"]));
    expect(choiceWrites()).toEqual([[KEY(7), JSON.stringify(["co-a"])]]);
    expect(result.current.companies).toEqual(["co-a"]);
  });

  it("choiceLost keeps working through the latch", async () => {
    save(7, JSON.stringify(["co-gone"]));
    const { result, rerender } = renderChoice();
    await loaded(result);
    expect(result.current.choiceLost).toBe(true);
    session = SIGNED_OUT;
    rerender();
    expect(result.current.choiceLost).toBe(true);
    expect(result.current.companies).toBeNull();
    expect(choiceWrites()).toEqual([]);
  });

  it("a different authenticated id replaces it (a user switch), through a failed read in between and after", async () => {
    save(7, JSON.stringify(["co-b"]));
    save(8, JSON.stringify(["co-a"]));
    const { result, rerender } = renderChoice();
    await loaded(result);
    session = SIGNED_OUT;
    rerender();
    expect(result.current.companies).toEqual(["co-b"]);

    session = signedIn(8);
    rerender();
    expect(result.current.companies).toEqual(["co-a"]);
    // 8 is now the latch: a failed read keeps 8, never 7's choice again.
    session = SIGNED_OUT;
    rerender();
    expect(result.current.companies).toEqual(["co-a"]);
    await loaded(result);
    act(() => result.current.setChosen(["co-c"]));
    expect(choiceWrites()).toEqual([[KEY(8), JSON.stringify(["co-c"])]]);
  });

  it("a switch straight from one signed-in id to another, then a failed read: the second id", () => {
    answers = [never];
    save(7, JSON.stringify(["co-b"]));
    save(8, JSON.stringify(["co-a"]));
    const { result, rerender } = renderChoice();
    session = signedIn(8);
    rerender();
    session = SIGNED_OUT;
    rerender();
    expect(result.current.companies).toEqual(["co-a"]);
  });
});

describe("[FR2 QA-1] no latch: choiceUnavailable, when this browser holds a usable saved choice", () => {
  it.each<[string, Array<[string, string]>, boolean]>([
    ["the user's own key", [[KEY(7), JSON.stringify(["co-b"])]], true],
    ["another user's key", [[KEY(9), JSON.stringify(["co-a"])]], true],
    ["a usable one beside an unusable one", [[KEY(1), "{not json"], [KEY(2), JSON.stringify(["co-a"])]], true],
    ["nothing saved", [], false],
    ["null (every company)", [[KEY(7), "null"]], false],
    ["a value that sanitises to nothing", [[KEY(7), JSON.stringify([" "])]], false],
    ["not JSON", [[KEY(7), "{not json"]], false],
    ["only a key outside the prefix", [["workbench.mode", JSON.stringify(["co-a"])]], false],
  ])("signed out from the start, %s: %s", (_label, entries, expected) => {
    answers = [never];
    for (const [key, raw] of entries) localStorage.setItem(key, raw);
    setItem.mockClear();
    session = SIGNED_OUT;
    const { result } = renderChoice();
    expect(result.current.choiceUnavailable).toBe(expected);
    expect(result.current.ready).toBe(true);
    expect(result.current.companies).toBeNull();
    expect(result.current.canChoose).toBe(false);
    expect(result.current.listSettled).toBe(false);
    expect(companyCalls()).toHaveLength(0);
    expect(choiceWrites()).toEqual([]);
  });

  it("false whenever there is a user: signed in, or latched", async () => {
    save(7, JSON.stringify(["co-b"]));
    const { result, rerender } = renderChoice();
    expect(result.current.choiceUnavailable).toBe(false);
    await loaded(result);
    session = SIGNED_OUT;
    rerender();
    expect(result.current.choiceUnavailable).toBe(false);
  });

  it("false while the session is loading (it is not ready, and nothing is read)", () => {
    answers = [never];
    save(7, JSON.stringify(["co-b"]));
    session = LOADING;
    const { result } = renderChoice();
    expect(result.current.choiceUnavailable).toBe(false);
    expect(choiceReads()).toEqual([]);
  });

  it("a storage that throws holds none", () => {
    answers = [never];
    save(7, JSON.stringify(["co-b"]));
    const key = jest.spyOn(Storage.prototype, "key").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    session = SIGNED_OUT;
    try {
      const { result } = renderChoice();
      expect(result.current.choiceUnavailable).toBe(false);
      expect(result.current.ready).toBe(true);
    } finally {
      key.mockRestore();
    }
  });

  it("then the session authenticates: that user's choice applies, and the flag clears", () => {
    answers = [never];
    save(7, JSON.stringify(["co-b"]));
    session = SIGNED_OUT;
    const { result, rerender } = renderChoice();
    expect(result.current.choiceUnavailable).toBe(true);
    session = signedIn(7);
    rerender();
    expect(result.current.choiceUnavailable).toBe(false);
    expect(result.current.companies).toEqual(["co-b"]);
    expect(result.current.canChoose).toBe(true);
  });
});

describe("[FR2 QA-4] the session wait is bounded at 15 s", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  const wait = (ms: number) =>
    act(() => {
      jest.advanceTimersByTime(ms);
    });

  it("still loading at 15 s: ready with no user (unfiltered, no chooser, the flag for a saved choice); then authenticated: the choice", () => {
    answers = [never];
    save(7, JSON.stringify(["co-b"]));
    session = LOADING;
    const { result, rerender } = renderChoice();
    wait(14_999);
    expect(result.current.ready).toBe(false);
    expect(choiceReads()).toEqual([]);
    wait(1);
    expect(result.current.ready).toBe(true);
    expect(result.current.companies).toBeNull();
    expect(result.current.canChoose).toBe(false);
    expect(result.current.choiceUnavailable).toBe(true);

    session = signedIn(7);
    rerender();
    expect(result.current.ready).toBe(true);
    expect(result.current.companies).toEqual(["co-b"]);
    expect(result.current.canChoose).toBe(true);
    expect(result.current.choiceUnavailable).toBe(false);
  });

  it("a session loading again after a signed-in one, past 15 s: treated as a failed read, so the latched user", () => {
    answers = [never];
    save(7, JSON.stringify(["co-b"]));
    const { result, rerender } = renderChoice();
    session = { data: { user: { id: 7, isAdmin: false } }, status: "loading" };
    rerender();
    wait(14_999);
    expect(result.current.ready).toBe(false);
    expect(result.current.canChoose).toBe(false);
    wait(1);
    expect(result.current.ready).toBe(true);
    expect(result.current.companies).toEqual(["co-b"]);
    expect(result.current.canChoose).toBe(true);
  });

  it("the clock starts again for a later load: an answered session resets it", () => {
    answers = [never];
    session = LOADING;
    const { result, rerender } = renderChoice();
    wait(15_000);
    expect(result.current.ready).toBe(true);
    session = signedIn(7);
    rerender();
    session = LOADING;
    rerender();
    expect(result.current.ready).toBe(false);
    wait(14_999);
    expect(result.current.ready).toBe(false);
    wait(1);
    expect(result.current.ready).toBe(true);
  });
});

describe("[FR2 QA-2] listSettled: the list has loaded or failed", () => {
  it("false while it loads, true once loaded", async () => {
    const { result, renders } = renderChoice();
    expect(renders[0].listSettled).toBe(false);
    await loaded(result);
    expect(result.current.listSettled).toBe(true);
  });

  it("true once it has failed, or its body was not the list's shape", async () => {
    answers = [failed];
    const { result } = renderChoice();
    await waitFor(() => expect(result.current.listSettled).toBe(true));
    expect(result.current.loadFailed).toBe(true);
  });

  it("false while it hangs, and only until the read gives up (FD2-1): the queue reads' own 15 s timeout", async () => {
    // The read is aborted by its timeout signal: capture it, honour it in the
    // fake fetch, and fire it by hand (the real one is AbortSignal.timeout).
    const controller = new AbortController();
    const timeout = jest.spyOn(AbortSignal, "timeout").mockImplementation(() => controller.signal);
    try {
      fetchMock.mockImplementation(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "TimeoutError")));
          }),
      );
      const { result } = renderChoice();
      await act(async () => {});
      expect(result.current.listSettled).toBe(false);
      expect(timeout).toHaveBeenCalledWith(15_000);
      const [, init] = companyCalls()[0] as [string, RequestInit | undefined];
      expect(init?.signal).toBe(controller.signal);
      await act(async () => controller.abort());
      await waitFor(() => expect(result.current.listSettled).toBe(true));
      expect(result.current.loadFailed).toBe(true);
    } finally {
      timeout.mockRestore();
    }
  });
});
