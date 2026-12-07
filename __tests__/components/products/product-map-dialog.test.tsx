/** @jest-environment jsdom */
/**
 * `components/products/product-map-dialog.tsx` — an internal product already
 * linked on this integration stays SELECTABLE (prod fixes 2026-12-07, F-3′ /
 * F-5(d); Kris K-2 "'Map This' + Mapped badge").
 *
 * The store renamed a product and gave it a NEW variation id; the workbench's
 * Map dialog greyed out and DISABLED the internal product because it already had
 * a link on the store (for the old variation), although the server allows several
 * links per internal product (its unique key is integration + external product +
 * variant). Now:
 *   - every row's button reads "Map This" and is enabled; an already-mapped
 *     product keeps its "Mapped" badge, its tooltip and its dimming (text only,
 *     never the button);
 *   - the single-SKU Quick Map card shows for an already-mapped product too, with
 *     the same badge and dimming, and maps;
 *   - the POST carries the external product AND variant ids;
 *   - a 409 (the same store product + variant already mapped) keeps today's message.
 *
 * FR1 (PF-CR-5): a successful map invalidates `["product-map-existing",
 * integrationId]`, so the product it just linked shows "Mapped" on the next open
 * instead of after the list's 60s staleTime. A refused map invalidates nothing.
 *
 * The real dialog renders; `fetch` is mocked.
 */

import * as React from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

jest.mock("@/hooks/use-csrf", () => ({
  useCSRF: () => ({ token: "t", isLoading: false, error: null, refreshToken: async () => {} }),
  withCSRFHeaders: (h: HeadersInit) => h,
}));
jest.mock("sonner", () => ({
  toast: { error: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));

import { ProductMapDialog } from "@/components/products/product-map-dialog";

const INTEGRATION = "int_ar";
const BAC = { id: 6, name: "BAC 2ML", currentQuantity: 40 };
const OTHER = { id: 7, name: "BAC 10ML", currentQuantity: 12 };

/** The renamed store product: same Woo product 474, a NEW variation 24502. */
const RENAMED = {
  externalId: "474",
  externalVariantId: "24502",
  title: "Reconstitution Solution",
  variantTitle: "2ML",
};

type ProductsBySearch = Record<string, Array<{ id: number; name: string; currentQuantity: number }>>;

let productsBySearch: ProductsBySearch = {};
let postStatus = 201;
/** The internal products linked on this store, as the mapped-product read answers. */
let mappedIds: number[] = [];

function mockFetch() {
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    const json = (body: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

    if (init?.method === "POST" && /\/api\/products\/\d+\/links$/.test(href)) {
      if (postStatus !== 201) return json({ error: "A mapping already exists" }, postStatus);
      // The server now holds the new link: the next mapped-product read includes it.
      mappedIds.push(Number(/\/api\/products\/(\d+)\/links$/.exec(href)![1]));
      return json({ id: "link_new" }, 201);
    }
    if (href.startsWith("/api/admin/product-mappings")) {
      // BAC 2ML already has a link on this store (the OLD variation 12936).
      return json({
        mappings: mappedIds.map((internalProductId, i) => ({ id: `link_${i}`, internalProductId })),
      });
    }
    if (href.startsWith("/api/products?")) {
      const search = new URL(href, "http://x").searchParams.get("search") ?? "";
      return json({ products: productsBySearch[search] ?? [] });
    }
    return json({});
  }) as unknown as typeof fetch;
}

const calls = () => (global.fetch as jest.Mock).mock.calls as Array<[RequestInfo | URL, RequestInit?]>;
const mappingPosts = () =>
  calls()
    .filter(([url, init]) => init?.method === "POST" && /\/api\/products\/\d+\/links$/.test(String(url)))
    .map(([url, init]) => ({
      url: String(url),
      body: JSON.parse(String(init!.body)) as Record<string, unknown>,
    }));

function renderDialog(external: Record<string, unknown> = RENAMED) {
  const onMapped = jest.fn();
  const onOpenChange = jest.fn();
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={qc}>
      <ProductMapDialog
        open
        onOpenChange={onOpenChange}
        integrationId={INTEGRATION}
        externalProduct={external as never}
        onMapped={onMapped}
      />
    </QueryClientProvider>,
  );
  return { onMapped, onOpenChange };
}

/** The row (or card) element that holds a product's name. */
const rowOf = (el: HTMLElement) => el.closest(".rounded-lg") as HTMLElement;

/** The mapped-product query has answered (the badge depends on it). */
const existingMappingsLoaded = () =>
  waitFor(() =>
    expect(calls().some(([u]) => String(u).startsWith("/api/admin/product-mappings"))).toBe(true),
  );

beforeEach(() => {
  jest.clearAllMocks();
  productsBySearch = {};
  postStatus = 201;
  mappedIds = [BAC.id];
  mockFetch();
});

describe("an already-mapped internal product stays selectable (F-3′)", () => {
  it('a mapped row keeps its "Mapped" badge, tooltip and text dimming; its "Map This" is enabled and maps with product AND variant ids', async () => {
    // A name match (no SKU on the store line): a regular suggestion row.
    productsBySearch = { Reconstitution: [BAC, OTHER] };
    const user = userEvent.setup();
    const { onMapped } = renderDialog();
    await existingMappingsLoaded();

    const name = await screen.findByText(BAC.name);
    const row = rowOf(name);
    expect(await within(row).findByText("Mapped")).toBeInTheDocument();

    const button = within(row).getByRole("button", { name: "Map This" });
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute("title", "This product is already mapped");
    // The label is the same on every row; "Already Mapped" is gone.
    expect(screen.queryByText("Already Mapped")).toBeNull();
    // Dimming is on the text block only, never on the button.
    expect(name.closest(".opacity-60")).not.toBeNull();
    expect(button.closest(".opacity-60")).toBeNull();

    // The unmapped neighbour: no badge, no tooltip, no dimming.
    const otherName = screen.getByText(OTHER.name);
    const otherRow = rowOf(otherName);
    expect(within(otherRow).queryByText("Mapped")).toBeNull();
    expect(within(otherRow).getByRole("button", { name: "Map This" })).not.toHaveAttribute("title");
    expect(otherName.closest(".opacity-60")).toBeNull();

    await user.click(button);

    await waitFor(() => expect(mappingPosts()).toHaveLength(1));
    const [sent] = mappingPosts();
    expect(sent.url).toBe(`/api/products/${BAC.id}/links`);
    expect(sent.body).toMatchObject({
      integrationId: INTEGRATION,
      externalProductId: "474",
      externalVariantId: "24502",
      externalTitle: "Reconstitution Solution",
    });
    await waitFor(() => expect(onMapped).toHaveBeenCalledWith({ id: "link_new" }));
  });

  it("a mapped product found by the manual search is selectable too", async () => {
    productsBySearch = { BAC: [BAC] };
    const user = userEvent.setup();
    renderDialog();
    await existingMappingsLoaded();

    await user.type(screen.getByPlaceholderText("Search products..."), "BAC");
    const name = await screen.findByText(BAC.name);
    const row = rowOf(name);
    await waitFor(() => expect(within(row).getByText("Mapped")).toBeInTheDocument());

    const button = within(row).getByRole("button", { name: "Map This" });
    expect(button).toBeEnabled();
    await user.click(button);

    await waitFor(() => expect(mappingPosts()).toHaveLength(1));
    expect(mappingPosts()[0].body).toMatchObject({
      externalProductId: "474",
      externalVariantId: "24502",
    });
  });

  it("the Quick Map card shows for a mapped single SKU match, badged and dimmed, and maps", async () => {
    productsBySearch = { "BAC-2ML": [BAC] };
    const user = userEvent.setup();
    const { onMapped } = renderDialog({ ...RENAMED, sku: "BAC-2ML" });
    await existingMappingsLoaded();

    const quick = await screen.findByRole("button", { name: "Quick Map" });
    const card = rowOf(quick);
    await waitFor(() => expect(within(card).getByText("Mapped")).toBeInTheDocument());
    const name = within(card).getByText(BAC.name);
    expect(name.closest(".opacity-60")).not.toBeNull();
    expect(quick.closest(".opacity-60")).toBeNull();
    expect(quick).toBeEnabled();
    // The card's product is not listed a second time below it.
    expect(screen.getAllByText(BAC.name)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Map This" })).toBeNull();

    await user.click(quick);

    await waitFor(() => expect(mappingPosts()).toHaveLength(1));
    const [sent] = mappingPosts();
    expect(sent.url).toBe(`/api/products/${BAC.id}/links`);
    expect(sent.body).toMatchObject({
      integrationId: INTEGRATION,
      externalProductId: "474",
      externalVariantId: "24502",
      externalSku: "BAC-2ML",
    });
    await waitFor(() => expect(onMapped).toHaveBeenCalledTimes(1));
  });

  it("a 409 (this store product + variant is already mapped) keeps the existing message", async () => {
    productsBySearch = { Reconstitution: [BAC] };
    postStatus = 409;
    const user = userEvent.setup();
    const { onMapped } = renderDialog();
    await existingMappingsLoaded();

    const row = rowOf(await screen.findByText(BAC.name));
    await waitFor(() => expect(within(row).getByText("Mapped")).toBeInTheDocument());
    await user.click(within(row).getByRole("button", { name: "Map This" }));

    expect(
      await screen.findByText(
        "This external product is already mapped. Remove the existing mapping first.",
      ),
    ).toBeInTheDocument();
    expect(mappingPosts()).toHaveLength(1);
    expect(onMapped).not.toHaveBeenCalled();
  });
});

describe("a successful map refreshes the Mapped badges (FR1, PF-CR-5)", () => {
  const mappingReads = () =>
    calls().filter(([u]) => String(u).startsWith("/api/admin/product-mappings")).length;

  /**
   * The dialog as its callers hold it: `onOpenChange` really closes it, and the
   * caller can open it again on the SAME query cache (the app's one client).
   */
  function renderHosted() {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    let setOpen: (open: boolean) => void = () => {};
    function Host() {
      const [open, set] = React.useState(true);
      setOpen = set;
      return (
        <QueryClientProvider client={qc}>
          <ProductMapDialog
            open={open}
            onOpenChange={set}
            integrationId={INTEGRATION}
            externalProduct={RENAMED as never}
          />
        </QueryClientProvider>
      );
    }
    render(<Host />);
    return { qc, reopen: () => act(() => setOpen(true)) };
  }

  it('success invalidates ["product-map-existing", integrationId]', async () => {
    productsBySearch = { Reconstitution: [BAC, OTHER] };
    const user = userEvent.setup();
    const { qc } = renderHosted();
    await existingMappingsLoaded();
    const invalidate = jest.spyOn(qc, "invalidateQueries");

    const otherRow = rowOf(await screen.findByText(OTHER.name));
    await user.click(within(otherRow).getByRole("button", { name: "Map This" }));

    await waitFor(() => expect(mappingPosts()).toHaveLength(1));
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["product-map-existing", INTEGRATION] }),
    );
  });

  it('the product just mapped shows "Mapped" on the next open (the 60s-fresh list is read again)', async () => {
    productsBySearch = { Reconstitution: [BAC, OTHER] };
    const user = userEvent.setup();
    const { reopen } = renderHosted();
    await existingMappingsLoaded();

    const otherRow = rowOf(await screen.findByText(OTHER.name));
    expect(within(otherRow).queryByText("Mapped")).toBeNull();
    await user.click(within(otherRow).getByRole("button", { name: "Map This" }));
    await waitFor(() => expect(mappingPosts()).toHaveLength(1));
    // The dialog closed itself on success.
    await waitFor(() => expect(screen.queryByText(OTHER.name)).toBeNull());

    await reopen();

    const again = rowOf(await screen.findByText(OTHER.name));
    expect(await within(again).findByText("Mapped")).toBeInTheDocument();
    expect(mappingReads()).toBeGreaterThanOrEqual(2);
  });

  it("a refused map (409) invalidates nothing", async () => {
    productsBySearch = { Reconstitution: [BAC, OTHER] };
    postStatus = 409;
    const user = userEvent.setup();
    const { qc } = renderHosted();
    await existingMappingsLoaded();
    const invalidate = jest.spyOn(qc, "invalidateQueries");

    const otherRow = rowOf(await screen.findByText(OTHER.name));
    await user.click(within(otherRow).getByRole("button", { name: "Map This" }));

    expect(
      await screen.findByText(
        "This external product is already mapped. Remove the existing mapping first.",
      ),
    ).toBeInTheDocument();
    expect(invalidate).not.toHaveBeenCalled();
  });
});
