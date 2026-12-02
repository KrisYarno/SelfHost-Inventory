"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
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
 *     read may go out, so none goes out without the choice.
 *   - No user id (signed out, or a session without one): no filter, and
 *     storage is neither read nor written. FR1 (OC-5): `canChoose` says the
 *     hook has a user key, so the chooser shows only for a signed-in user.
 *   - FR1 (CR-1): `choiceLost` says a saved choice names none of the loaded
 *     list's companies any more (spec §15.10's "a company the user no longer
 *     belongs to"). The filter is then null, and the To pack screen says it
 *     could not apply the choice; it is still never rewritten here.
 */

/** The most ids one choice may name, and the longest id: the route's own bounds. */
const MAX_CHOSEN = 20;
const MAX_ID_LENGTH = 191;

const KEY_PREFIX = "workbench.toPack.companies.";

/** The memberships-only company read, and its cache life: `useUserCompanies(true)`'s own. */
const LIST_URL = "/api/companies/user?membershipsOnly=1";
const LIST_STALE_MS = 5 * 60 * 1000;

export type ToPackCompany = { id: string; name: string };

type ToPackCompanies = {
  /** False while the session is loading; no queue read goes out before it is true. */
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
  /** FR1 (OC-5): the session has a user id, so a choice can be read and saved. */
  canChoose: boolean;
  /** FR1 (CR-1): a choice is saved, the list has loaded, and none of the saved ids is in it. */
  choiceLost: boolean;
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

/** The session's user id as a storage-key part, or null when there is none. */
function userIdOf(session: unknown): string | null {
  const id = (session as { user?: { id?: unknown } } | null | undefined)?.user?.id;
  if (typeof id === "number" && Number.isSafeInteger(id)) return String(id);
  if (typeof id === "string" && id !== "") return id;
  return null;
}

export function useToPackCompanies(): ToPackCompanies {
  const { data: session, status } = useSession();
  const userId = status === "authenticated" ? userIdOf(session) : null;
  const key = userId === null ? null : `${KEY_PREFIX}${userId}`;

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
      const response = await fetch(LIST_URL);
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
    ready: status !== "loading",
    companies,
    list,
    loadFailed,
    chosen: companies ?? list.map((company) => company.id),
    setChosen,
    canChoose: key !== null,
    choiceLost,
  };
}
