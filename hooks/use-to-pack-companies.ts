"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { QUEUE_READ_TIMEOUT_MS } from "@/hooks/use-workbench-queue";
import { timeoutSignal } from "@/lib/reconciliation/move-timeout";
import { getJSON, setJSON } from "@/lib/safe-storage";

/**
 * THE TO PACK COMPANY CHOICE (facelift F3 S1R-a2; spec §15.10, REV 2.5,
 * approved by Kris 2026-12-02; plan A2-5, REV 2.1 FV-1, FV-5, FV-6). The ONE
 * owner of which of the user's companies the To pack and Older lists show.
 * `ToPackList` calls it once and hands the same `companies` to both reads.
 *
 *   - THE SAVED CHOICE is per browser and per user (`safe-storage`, key
 *     `workbench.toPack.companies.<userId>`, ids only, never names; "every
 *     company" is saved as null). It is derived DURING RENDER from the user id
 *     (FV-1), never in an effect, so the first queue read already carries it.
 *     A saved value that is not null or an array of strings is ignored; the
 *     ids are sanitised (FV-5): trimmed, empty ones, ones over 191 characters
 *     and ones holding a comma dropped, duplicates folded; none left, or more
 *     than 20, is no choice.
 *   - THE LIST is the user's own memberships (the same memberships-only read
 *     as `useUserCompanies(true)`, never the admin all-companies fallback),
 *     name-ascending as the route returns it, as `{ id, name }`. A body that is
 *     not `{ companies: [{ id, name }] }` is a load failure; a list already
 *     read stays through a failed refresh. FR1 (OC-2): it is cached PER USER
 *     (`['user-companies', { membershipsOnly: true, userId }]`, so the
 *     `['user-companies']` prefix still matches it) and not read at all
 *     without a user id, so one user's list never stands in for another's.
 *   - THE EFFECTIVE FILTER (`companies`), recomputed every render (never
 *     pruned once): with the list loaded, the saved ids that are still in it;
 *     null when nothing is saved, when none is still in it, or when they are
 *     every membership. While the list is loading or has failed, the saved
 *     ids as they are: the server intersects with the caller's memberships
 *     anyway, so a stale id can never widen what is shown.
 *   - ONLY `setChosen` WRITES. A load failure, an intersection and a render
 *     never rewrite the saved choice, so a company the user lost and regains
 *     comes back as they left it.
 *   - `ready` is false only while the session is loading: until then no queue
 *     read may go out, so none goes out without the choice. FR2 (QA-4): the
 *     wait is bounded. A session still loading after `SESSION_WAIT_MS` is
 *     treated as one that failed: `ready`, with the latched user if there is
 *     one, else no user (the no-latch case below).
 *   - FR2 (QA-1, FD1-1): THE LATCH. The hook's user is the session's user id
 *     while the session is authenticated. Once it has been, that id stays the
 *     hook's user while the session reads as unauthenticated: next-auth 4
 *     turns ANY failed session read (a network error, a non-2xx, a body that
 *     is not JSON) into a null session, and once it is null it never reads
 *     again on refocus, so a phone waking before its network would otherwise
 *     drop the choice for the life of the page. Only a different
 *     authenticated id replaces it (a user switch). The storage key, the
 *     filter, `choiceLost`, `canChoose` and the per-user list all follow the
 *     latched id. A user who is truly signed out gets 401s from the queue,
 *     and the screen's "session ended" line says so.
 *   - No user id (signed out, or a session without one): no filter, and
 *     nothing is written. FR1 (OC-5): `canChoose` says the hook has a user
 *     key, so the chooser shows only for a signed-in user. A session without
 *     an id reads no storage. FR2 (QA-1): with NO LATCH (the session failed,
 *     or stalled past the bound, before it ever authenticated in this mount)
 *     the reads go out unfiltered, and `choiceUnavailable` says this browser
 *     holds a usable saved choice under any user's key (the one storage read
 *     without a user), so the screen can say it could not apply it.
 *   - FR1 (CR-1): `choiceLost` says a saved choice names none of the loaded
 *     list's companies any more (spec §15.10's "a company the user no longer
 *     belongs to"). The filter is then null, and the To pack screen says it
 *     could not apply the choice; it is still never rewritten here.
 *   - FR2 (QA-2, FD1-2, FD1-3): `listSettled` says the list has loaded or
 *     failed. The screen holds a line drawn from a filtered read's echo until
 *     then, since what it says depends on the list.
 */

/** The most ids one choice may name, and the longest id: the route's own bounds. */
const MAX_CHOSEN = 20;
const MAX_ID_LENGTH = 191;

const KEY_PREFIX = "workbench.toPack.companies.";

/**
 * FR2 (QA-4): the longest wait for a loading session before the lists read
 * without it. It is the queue reads' own client timeout
 * (`QUEUE_READ_TIMEOUT_MS`, one constant since FD2-4): before a2 a stalled
 * read showed its Retry after this long, so the session wait is never longer.
 */
const SESSION_WAIT_MS = QUEUE_READ_TIMEOUT_MS;

/** The memberships-only company read, and its cache life: `useUserCompanies(true)`'s own. */
const LIST_URL = "/api/companies/user?membershipsOnly=1";
const LIST_STALE_MS = 5 * 60 * 1000;

export type ToPackCompany = { id: string; name: string };

type ToPackCompanies = {
  /** False while the session is loading (at most `SESSION_WAIT_MS`); no queue read goes out before it is true. */
  ready: boolean;
  /** The effective filter for both list reads; null is every company. */
  companies: string[] | null;
  /** The user's memberships, name-ascending; empty until loaded, or after a failure. */
  list: ToPackCompany[];
  /** The list read failed, or its body was not the list's shape. */
  loadFailed: boolean;
  /** The checked boxes: the effective filter's ids, or every list id when it is null. */
  chosen: string[];
  /** Saves a choice: the sorted ids, or null when they are every list id. The only write. */
  setChosen: (ids: readonly string[]) => void;
  /** FR1 (OC-5): the hook has a user id (FR2: the session's, or the latched one), so a choice can be read and saved. */
  canChoose: boolean;
  /** FR1 (CR-1): a choice is saved, the list has loaded, and none of the saved ids is in it. */
  choiceLost: boolean;
  /** FR2 (QA-2): the list has loaded or failed; never while it is not read (no user). */
  listSettled: boolean;
  /** FR2 (QA-1): no user was ever known in this mount, so no choice applies, and this browser holds one. */
  choiceUnavailable: boolean;
};

/** FV-5: a saved value as ids, or null when it names no usable choice. */
function sanitizeStoredCompanies(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  if (!raw.every((id) => typeof id === "string")) return null;
  const ids = new Set<string>();
  for (const value of raw as string[]) {
    const id = value.trim();
    if (id === "" || id.length > MAX_ID_LENGTH || id.includes(",")) continue;
    ids.add(id);
  }
  if (ids.size === 0 || ids.size > MAX_CHOSEN) return null;
  return Array.from(ids).sort();
}

/** FV-6: the route's body as `{ id, name }` rows in its order, or null when it is not that shape. */
function parseCompanyList(body: unknown): ToPackCompany[] | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const companies = (body as { companies?: unknown }).companies;
  if (!Array.isArray(companies)) return null;
  const list: ToPackCompany[] = [];
  for (const company of companies) {
    if (typeof company !== "object" || company === null) return null;
    const { id, name } = company as { id?: unknown; name?: unknown };
    if (typeof id !== "string" || typeof name !== "string") return null;
    list.push({ id, name });
  }
  return list;
}

/**
 * FR2 (QA-1): whether this browser holds a usable saved choice under ANY
 * user's key (a non-null value that sanitises to ids). SSR-safe; a storage
 * that throws holds none.
 */
function browserHoldsChoice(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const storage = window.localStorage;
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key === null || !key.startsWith(KEY_PREFIX)) continue;
      if (sanitizeStoredCompanies(getJSON<unknown>(key, null)) !== null) return true;
    }
  } catch {
    return false;
  }
  return false;
}

/** The session's user id as a storage-key part, or null when there is none. */
function userIdOf(session: unknown): string | null {
  const id = (session as { user?: { id?: unknown } } | null | undefined)?.user?.id;
  if (typeof id === "number" && Number.isSafeInteger(id)) return String(id);
  if (typeof id === "string" && id !== "") return id;
  return null;
}

export function useToPackCompanies(): ToPackCompanies {
  const { data: session, status } = useSession();

  // FR2 (QA-4): the session wait is bounded. A session that answers resets
  // the clock (a guarded set during render), so a later load waits again.
  const [waitedOut, setWaitedOut] = useState(false);
  useEffect(() => {
    if (status !== "loading") return;
    const timer = setTimeout(() => setWaitedOut(true), SESSION_WAIT_MS);
    return () => clearTimeout(timer);
  }, [status]);
  if (status !== "loading" && waitedOut) setWaitedOut(false);
  const stalled = status === "loading" && waitedOut;

  // FR2 (QA-1): the latch, as derived state. The guarded set during render is
  // React's "information from previous renders" pattern: it stores only an
  // authenticated id, only when it differs, so it settles in one extra render
  // and a render React discards stores nothing. This render already uses the
  // session's own id, so it never reads a latch one render late.
  const sessionUserId = status === "authenticated" ? userIdOf(session) : null;
  const [latched, setLatched] = useState<string | null>(sessionUserId);
  if (sessionUserId !== null && sessionUserId !== latched) setLatched(sessionUserId);
  const noSession = status === "unauthenticated" || stalled;
  const userId = sessionUserId ?? (noSession ? latched : null);
  const key = userId === null ? null : `${KEY_PREFIX}${userId}`;
  // No latch: the session failed or stalled before it ever authenticated here.
  const noLatch = noSession && userId === null;
  const choiceUnavailable = useMemo(() => noLatch && browserHoldsChoice(), [noLatch]);

  // The last choice saved in this mount, by key, so the read below follows a
  // write without an effect.
  const [written, setWritten] = useState<{ key: string; ids: string[] | null } | null>(null);

  // FV-1: read during render, keyed by the user, never in an effect.
  const stored = useMemo(() => {
    if (key === null) return null;
    if (written !== null && written.key === key) return sanitizeStoredCompanies(written.ids);
    return sanitizeStoredCompanies(getJSON<unknown>(key, null));
  }, [key, written]);

  // FR1 (OC-2): the list is cached per user, and never read without one.
  const companiesQuery = useQuery<unknown>({
    queryKey: ["user-companies", { membershipsOnly: true, userId }],
    queryFn: async () => {
      // FD2-1: each attempt gives up after the queue reads' 15 s, so a hung
      // read cannot hold the scope line (to-pack-list's `lineHeld`) forever.
      // Unlike the queue reads it keeps the app default `retry: 1` (FD3-1), so
      // the worst hold is two attempts, about 31 s; then it settles as a
      // failure and the unnamed line shows.
      const response = await fetch(LIST_URL, { signal: timeoutSignal(QUEUE_READ_TIMEOUT_MS) });
      if (!response.ok) {
        throw new Error("Failed to fetch user companies");
      }
      return response.json();
    },
    enabled: userId !== null,
    staleTime: LIST_STALE_MS,
  });
  // A list once read stays the list through a failed background refresh; a
  // failure is a failed read with nothing usable held, or a malformed body.
  const parsed = companiesQuery.data === undefined ? null : parseCompanyList(companiesQuery.data);
  const loaded = parsed !== null;
  const loadFailed = !loaded && (companiesQuery.isError || companiesQuery.data !== undefined);
  const list = parsed ?? [];

  // Recomputed every render from the saved choice and the current list.
  let companies: string[] | null = stored;
  let choiceLost = false;
  if (stored !== null && loaded) {
    const memberships = new Set(list.map((company) => company.id));
    const kept = stored.filter((id) => memberships.has(id));
    companies = kept.length === 0 || kept.length === memberships.size ? null : kept;
    choiceLost = kept.length === 0;
  }

  const setChosen = (ids: readonly string[]) => {
    if (key === null) return;
    const next = Array.from(new Set(ids)).sort();
    const every = new Set(list.map((company) => company.id));
    const isEvery = next.length === every.size && next.every((id) => every.has(id));
    const value = isEvery ? null : next;
    setJSON(key, value);
    setWritten({ key, ids: value });
  };

  return {
    ready: status !== "loading" || stalled,
    companies,
    list,
    loadFailed,
    chosen: companies ?? list.map((company) => company.id),
    setChosen,
    canChoose: key !== null,
    choiceLost,
    listSettled: loaded || loadFailed,
    choiceUnavailable,
  };
}
