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
function save(id: number, raw: string) {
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

  it.each<[string, Session]>([
    ["signed out", SIGNED_OUT],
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
