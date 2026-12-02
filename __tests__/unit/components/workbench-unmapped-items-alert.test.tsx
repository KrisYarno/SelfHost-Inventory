/** @jest-environment jsdom */
//
// W1-4b RIDE-ALONG — the PAGE-level skipped-lines alert, aligned with the
// W0.5-a dialog's classes (registered divergence, plan run ledger W0.5-a).
//
// W0.5-a taught the COMPLETE dialog that `unmappedExternalItems` mixes three
// different truths. The page-level alert kept the old copy: it called every
// non-bundle line "unmapped" (including lines that ARE mapped but whose product
// was not in the loaded array), and it printed a bundle-only footnote. Two
// surfaces, one array, two stories.
//
// The cure is structural: both surfaces now read the SAME classifier and the
// SAME per-class copy from lib/workbench/skipped-lines.ts, so the next copy
// change cannot land on one of them.
//
// The Map button's semantics are UNCHANGED (admin + a real external reference);
// the alert simply stops rendering it where the handler already refused to act.
//
// F3 S1R-a (spec §15.2, §15.4; plan A6, F4, F9): the header counts the items
// that won't come out of stock; an item not set up and an item linked to
// nothing read as one sentence, "[name] ×[qty] " plus the tail; the Map button
// is "Set up", on `unmapped` only; a link with no product gets an admin link
// to the product-mappings screen, and a member no control.
//
// F3 S1R-a FR1: the header counts NON-bundle items only (OC-7: a bundle does
// come out of stock, from Order Details); with only bundles there is no header
// sentence and the Bundles group label stands. The admin's link opens in a new
// tab, so the cart survives (OC-9).

import * as React from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

jest.mock("next-auth/react", () => ({
  useSession: jest.fn(() => ({ data: { user: { isAdmin: true } } })),
}));
jest.mock("@/components/products/product-map-dialog", () => ({
  ProductMapDialog: () => null,
}));

import { useSession } from "next-auth/react";
import { UnmappedItemsAlert } from "@/components/workbench/unmapped-items-alert";
import {
  SKIPPED_LINE_COPY,
  SKIPPED_LINE_LABEL,
} from "@/lib/workbench/skipped-lines";
import { NO_STORE_PRODUCT_LINE_HINT } from "@/lib/orders/catalog-product-id";

// ---------------------------------------------------------------------------
// Fixtures — one line per class, built the way the hook builds them
// ---------------------------------------------------------------------------

/** Never mapped: it carries an external reference and nothing internal. */
const UNMAPPED = {
  name: "Mystery Peptide 5mg",
  sku: "MP-5",
  quantity: 3,
  externalProductId: "wc-101",
};

/** Mapped, but its internal product was not in the loaded products array. */
const UNAVAILABLE = {
  name: "Vial Rack",
  sku: "VR-1",
  quantity: 1,
};

/** Mapped AND a bundle: it ships, just not from the workbench cart. */
const BUNDLE = {
  name: "Starter Kit",
  sku: "KIT-1",
  quantity: 2,
  externalProductId: "wc-909",
  isBundle: true,
};

/**
 * Hand-typed lines plan, C7: lines with NO store product. WooCommerce sends
 * product_id 0 for a line typed by hand in the store; a missing id is "". Both
 * carry `class: "unmapped"` exactly as the hook stamps it
 * (hooks/use-workbench.ts) — a class-less "" line would fall back to the
 * heuristic and classify as unavailable, which is not what the hook sends.
 * Declared as consts so the extra `class` field is accepted.
 */
const HAND_TYPED_ZERO = {
  name: "BAC 5",
  quantity: 2,
  externalProductId: "0",
  class: "unmapped" as const,
};

const HAND_TYPED_EMPTY = {
  name: "Custom line",
  quantity: 1,
  externalProductId: "",
  class: "unmapped" as const,
};

/** A catalog line, stamped the way the hook stamps it. */
const CATALOG_UNMAPPED = {
  name: "Mystery Peptide 10mg",
  sku: "MP-10",
  quantity: 1,
  externalProductId: "wc-102",
  class: "unmapped" as const,
};

/** Mapped but not in the loaded products, stamped the way the hook stamps it. */
const UNAVAILABLE_STAMPED = {
  name: "Vial Rack",
  sku: "VR-1",
  quantity: 1,
  class: "unavailable" as const,
};

const renderAlert = (
  items: React.ComponentProps<typeof UnmappedItemsAlert>["items"],
  props: Partial<React.ComponentProps<typeof UnmappedItemsAlert>> = {},
) =>
  render(
    <UnmappedItemsAlert items={items} integrationId="int-1" {...props} />,
  );

beforeEach(() => {
  jest.clearAllMocks();
  (useSession as jest.Mock).mockReturnValue({ data: { user: { isAdmin: true } } });
});

// ---------------------------------------------------------------------------
// Per-class copy — the same strings the dialog prints
// ---------------------------------------------------------------------------

describe("per-class copy", () => {
  it("prints the truthful line for each of the three classes", () => {
    renderAlert([UNMAPPED, UNAVAILABLE, BUNDLE]);

    expect(screen.getByText(SKIPPED_LINE_COPY.unmapped)).toBeInTheDocument();
    expect(screen.getByText(SKIPPED_LINE_COPY.unavailable)).toBeInTheDocument();
    expect(screen.getByText(SKIPPED_LINE_COPY.bundle)).toBeInTheDocument();
  });

  it("groups the lines under their class label", () => {
    renderAlert([UNMAPPED, UNAVAILABLE, BUNDLE]);

    for (const lineClass of ["unmapped", "unavailable", "bundle"] as const) {
      const group = screen.getByTestId(`skipped-group-${lineClass}`);
      expect(
        within(group).getByText(new RegExp(SKIPPED_LINE_LABEL[lineClass])),
      ).toBeInTheDocument();
    }
  });

  it("renders only the classes that are present", () => {
    renderAlert([BUNDLE]);

    expect(screen.queryByTestId("skipped-group-unmapped")).not.toBeInTheDocument();
    expect(screen.queryByTestId("skipped-group-unavailable")).not.toBeInTheDocument();
    expect(screen.getByTestId("skipped-group-bundle")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// The header (F3 S1R-a, plan F9): how many items won't come out of stock; the
// groups under it say why, per class, so a bundle is still never called "not
// set up"
// ---------------------------------------------------------------------------

describe("header summary", () => {
  it("[FR2 FD1-1, REVERSED] only bundle lines: the header SHOWS 'Bundles (N)', no sentence, no aria-label", () => {
    // Before FR1 the header read "1 item won't come out of stock:" here: a
    // bundle does come out of stock (from Order Details), so it is not counted
    // (OC-7). FR1 left the header wordless, named only by an aria-label
    // (pinned here as an empty text); FD1-1: a collapsed header (the phone's
    // sheet always starts collapsed) said nothing on screen.
    renderAlert([BUNDLE]);

    const header = screen.getByTestId("skipped-lines-header");
    expect(header).toHaveTextContent(/^Bundles \(1\)$/);
    expect(header).not.toHaveTextContent(/won't come out of stock|unmapped|not set up/i);
    expect(header).not.toHaveAttribute("aria-label");
    expect(header).toHaveAccessibleName("Bundles (1)");
    expect(within(screen.getByTestId("skipped-group-bundle")).getByText("Bundles (1)")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/won't come out of stock/);
  });

  it("[FR2 FD1-1, REVERSED] several bundle lines, collapsed: 'Bundles (2)' visible on the header, and the header still opens the group", async () => {
    const user = userEvent.setup();
    renderAlert([BUNDLE, { ...BUNDLE, name: "Second Kit" }], { defaultExpanded: false });

    const header = screen.getByTestId("skipped-lines-header");
    expect(screen.queryByTestId("skipped-group-bundle")).toBeNull();
    expect(header).toHaveTextContent(/^Bundles \(2\)$/);
    expect(header).not.toHaveAttribute("aria-label");
    expect(header).toHaveAccessibleName("Bundles (2)");
    await user.click(header);
    expect(within(screen.getByTestId("skipped-group-bundle")).getByText("Bundles (2)")).toBeInTheDocument();
    // And closes it again.
    await user.click(header);
    expect(screen.queryByTestId("skipped-group-bundle")).toBeNull();
  });

  it("[FR1 OC-7] a bundle beside other lines: the header counts the others only", () => {
    renderAlert([UNMAPPED, BUNDLE, { ...BUNDLE, name: "Second Kit" }], { defaultExpanded: true });

    const header = screen.getByTestId("skipped-lines-header");
    expect(header).toHaveTextContent(/^1 item won't come out of stock:$/);
    // The sentence names it; no aria-label overrides it.
    expect(header).not.toHaveAttribute("aria-label");
    expect(within(screen.getByTestId("skipped-group-bundle")).getByText("Bundles (2)")).toBeInTheDocument();
  });

  it("never calls a mapped-but-unavailable line unmapped or not set up", () => {
    renderAlert([UNAVAILABLE]);

    const header = screen.getByTestId("skipped-lines-header");
    expect(header).toHaveTextContent(/^1 item won't come out of stock:$/);
    expect(header).not.toHaveTextContent(/unmapped|not set up/i);
    expect(
      within(screen.getByTestId("skipped-group-unavailable")).getByText(`${SKIPPED_LINE_LABEL.unavailable} (1)`),
    ).toBeInTheDocument();
  });

  it("counts every non-bundle item once in the header, and each class in its own group", () => {
    renderAlert([UNMAPPED, UNMAPPED, UNAVAILABLE, BUNDLE], { defaultExpanded: true });

    const header = screen.getByTestId("skipped-lines-header");
    // FR1 OC-7: 3, not 4 (the bundle is not counted).
    expect(header).toHaveTextContent(/^3 items won't come out of stock:$/);
    expect(within(screen.getByTestId("skipped-group-unmapped")).getByText("Not set up (2)")).toBeInTheDocument();
    expect(within(screen.getByTestId("skipped-group-unavailable")).getByText("Mapped but unavailable (1)")).toBeInTheDocument();
    expect(within(screen.getByTestId("skipped-group-bundle")).getByText("Bundles (1)")).toBeInTheDocument();
  });

  it("says the items won't come out of stock (plan F9, verbatim)", () => {
    renderAlert([UNMAPPED]);

    expect(screen.getByTestId("skipped-lines-header")).toHaveTextContent(/^1 item won't come out of stock:$/);
  });

  it("renders nothing at all for an empty list", () => {
    const { container } = renderAlert([]);
    expect(container).toBeEmptyDOMElement();
  });
});

// ---------------------------------------------------------------------------
// Map button — semantics unchanged, rendered only where it can act
// ---------------------------------------------------------------------------

describe("the Map button (F3 S1R-a: labelled \"Set up\")", () => {
  it("offers Set up on a truly-unmapped line for an admin", () => {
    renderAlert([UNMAPPED]);
    expect(screen.getByRole("button", { name: "Set up" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^map$/i })).not.toBeInTheDocument();
  });

  it("never offers Map on a bundle (it is already mapped)", () => {
    renderAlert([BUNDLE]);
    expect(screen.queryByRole("button", { name: /^(map|set up)$/i })).not.toBeInTheDocument();
  });

  it("never offers Map on a mapped-but-unavailable line (nothing to map)", () => {
    renderAlert([UNAVAILABLE]);
    expect(screen.queryByRole("button", { name: /^(map|set up)$/i })).not.toBeInTheDocument();
  });

  it("never offers Map to a non-admin", () => {
    (useSession as jest.Mock).mockReturnValue({ data: { user: { isAdmin: false } } });
    renderAlert([UNMAPPED]);
    expect(screen.queryByRole("button", { name: /^(map|set up)$/i })).not.toBeInTheDocument();
  });

  it("never offers Map without an integration", () => {
    renderAlert([UNMAPPED], { integrationId: undefined });
    expect(screen.queryByRole("button", { name: /^(map|set up)$/i })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Lines with no store product (hand-typed lines plan, C7)
// ---------------------------------------------------------------------------

describe("a line with no store product", () => {
  it.each([
    ['"0"', HAND_TYPED_ZERO],
    ['""', HAND_TYPED_EMPTY],
  ])("%s (admin): no Map button, the hint instead", (_label, line) => {
    renderAlert([line]);

    const group = screen.getByTestId("skipped-group-unmapped");
    expect(within(group).queryByRole("button", { name: /^(map|set up)$/i })).not.toBeInTheDocument();
    expect(within(group).getByText(NO_STORE_PRODUCT_LINE_HINT)).toBeInTheDocument();
  });

  it("the hint is information, not an admin action: a non-admin sees it too", () => {
    (useSession as jest.Mock).mockReturnValue({ data: { user: { isAdmin: false } } });
    renderAlert([HAND_TYPED_ZERO]);

    expect(screen.getByText(NO_STORE_PRODUCT_LINE_HINT)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(map|set up)$/i })).not.toBeInTheDocument();
  });

  it("a catalog unmapped line (admin) keeps its Map button and gets no hint", () => {
    renderAlert([CATALOG_UNMAPPED]);

    expect(screen.getByRole("button", { name: "Set up" })).toBeInTheDocument();
    expect(screen.queryByText(NO_STORE_PRODUCT_LINE_HINT)).not.toBeInTheDocument();
  });

  it("beside a catalog line, only the catalog line is offered Map", () => {
    renderAlert([CATALOG_UNMAPPED, HAND_TYPED_ZERO]);

    expect(screen.getAllByRole("button", { name: "Set up" })).toHaveLength(1);
    expect(screen.getAllByText(NO_STORE_PRODUCT_LINE_HINT)).toHaveLength(1);
  });

  it("the hint sits INSIDE the name column, under the meta row (HTL-QA-1: never squeezes the name)", () => {
    renderAlert([HAND_TYPED_ZERO]);

    const hint = screen.getByTestId("no-store-product-hint");
    expect(hint.tagName).toBe("P");
    const nameColumn = hint.parentElement as HTMLElement;
    expect(nameColumn).toHaveClass("min-w-0", "flex-1");
    expect(nameColumn).toHaveTextContent(HAND_TYPED_ZERO.name);
    // Not a sibling competing with the name column for the row's width.
    expect(hint.parentElement?.tagName).not.toBe("LI");
  });

  it.each([
    ["class-less (the heuristic)", UNAVAILABLE],
    ["stamped by the hook", UNAVAILABLE_STAMPED],
  ])("a mapped-but-unavailable line, %s, shows no hint", (_label, line) => {
    renderAlert([line]);

    expect(screen.getByTestId("skipped-group-unavailable")).toBeInTheDocument();
    expect(screen.queryByText(NO_STORE_PRODUCT_LINE_HINT)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(map|set up)$/i })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Facelift F0-1 (plan 2026-11-17-facelift-f0, part 4 + folds (a), (c)).
//
// The phone's cart sheet now renders THIS component, inside one scroll region
// it shares with the order list. So the list may not clip itself: the old
// `max-h-[600px] overflow-hidden` hid every line past roughly the twelfth, and
// the collapsed list sat in the DOM (focusable, read aloud) at `max-h-0`. The
// expanded list renders unclipped; the collapsed list is not rendered at all.
// ---------------------------------------------------------------------------

/** A mapped single with nothing in stock here, stamped the way the hook stamps it. */
const OUT_OF_STOCK = {
  name: "Empty Shelf 5mg",
  sku: "ES-5",
  quantity: 2,
  class: "out-of-stock" as const,
};

const manyLines = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    name: `Skipped line ${i + 1}`,
    quantity: 1,
    externalProductId: `wc-${i + 1}`,
    class: "unmapped" as const,
  }));

describe("F0-1 — the expanded list is never clipped; the collapsed one is not rendered", () => {
  it("12 skipped lines, expanded, render all 12 — with no height clip anywhere", () => {
    const { container } = renderAlert(manyLines(12), { defaultExpanded: true });

    expect(screen.getAllByRole("listitem")).toHaveLength(12);
    expect(screen.getByText("Skipped line 12 ×1")).toBeInTheDocument();
    expect(container.querySelector('[class*="max-h-"]')).toBeNull();
    expect(container.querySelector(".overflow-hidden")).toBeNull();
  });

  it("collapsed, the list is not in the DOM at all", () => {
    renderAlert(manyLines(4));

    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    expect(screen.queryByText(/Skipped line 1/)).toBeNull();
    // The header still counts them.
    expect(screen.getByTestId("skipped-lines-header")).toHaveTextContent("4 items won't come out of stock:");
  });

  it("opening it renders every line", async () => {
    const user = userEvent.setup();
    renderAlert(manyLines(4));

    await user.click(screen.getByTestId("skipped-lines-header"));
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
  });

  it("defaultExpanded={false} starts collapsed even for a short list; the default is unchanged", () => {
    const first = renderAlert([UNMAPPED], { defaultExpanded: false });
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    first.unmount();

    // Without the prop: 3 or fewer lines open, exactly as before.
    renderAlert([UNMAPPED]);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });
});

describe("F0-1 — the out-of-stock class on the page alert", () => {
  it("groups it under its own label with its own copy, and the header counts it", () => {
    renderAlert([OUT_OF_STOCK]);

    const group = screen.getByTestId("skipped-group-out-of-stock");
    expect(within(group).getByText("Out of stock here (1)")).toBeInTheDocument();
    expect(within(group).getByText("none in stock here — not deducted")).toBeInTheDocument();
    // F3 S1R-a (plan F9): the header counts items; the group keeps its label and copy.
    expect(screen.getByTestId("skipped-lines-header")).toHaveTextContent(
      "1 item won't come out of stock:"
    );
  });

  it("offers no Map button and no hand-typed hint (the line IS mapped)", () => {
    renderAlert([OUT_OF_STOCK]);

    expect(screen.queryByRole("button", { name: /^(map|set up)$/i })).not.toBeInTheDocument();
    expect(screen.queryByText(NO_STORE_PRODUCT_LINE_HINT)).not.toBeInTheDocument();
  });

  it("renders after the unavailable group and before the bundles", () => {
    renderAlert([BUNDLE, OUT_OF_STOCK, UNAVAILABLE_STAMPED]);

    const order = Array.from(
      document.querySelectorAll('[data-testid^="skipped-group-"]')
    ).map((el) => el.getAttribute("data-testid"));
    expect(order).toEqual([
      "skipped-group-unavailable",
      "skipped-group-out-of-stock",
      "skipped-group-bundle",
    ]);
  });
});

// ---------------------------------------------------------------------------
// F3 S1R-a (spec §15.2, §15.4; plan A6, F4, F9): one sentence per item not set
// up or linked to nothing; Set up on `unmapped` only; a link with no product
// sends an admin to the product-mappings screen, and gives a member nothing.
// ---------------------------------------------------------------------------

/** A link that names no internal product, stamped the way the hook stamps it. */
const LINKED_TO_NOTHING = {
  name: "Orphan Link 10mg",
  sku: "OL-10",
  quantity: 2,
  externalProductId: "wc-303",
  class: "link-without-product" as const,
};

const sentences = () => screen.queryAllByTestId("skipped-line-sentence").map((el) => el.textContent);

describe("F3 S1R-a — an item not set up and an item linked to nothing, in plain words", () => {
  it("an item not set up reads '[name] ×[qty] ' plus its tail (§15.2, verbatim)", () => {
    renderAlert([CATALOG_UNMAPPED]);
    expect(sentences()).toEqual([
      "Mystery Peptide 10mg ×1 isn't set up in this app, so its stock won't go down. Pack it as normal and tell an admin.",
    ]);
    expect(within(screen.getByTestId("skipped-group-unmapped")).getByText("Not set up (1)")).toBeInTheDocument();
  });

  it("an item linked to nothing renders (plan F4), under its own label, as one sentence", () => {
    renderAlert([LINKED_TO_NOTHING]);
    const group = screen.getByTestId("skipped-group-link-without-product");
    expect(within(group).getByText("Linked to nothing (1)")).toBeInTheDocument();
    expect(sentences()).toEqual([
      "Orphan Link 10mg ×2 is linked to nothing in stock. An admin needs to remove that link and set it up again.",
    ]);
    expect(screen.getByTestId("skipped-lines-header")).toHaveTextContent("1 item won't come out of stock:");
  });

  it("Set up is never offered on a link with no product (BV-2): an admin gets the product-mappings screen instead", () => {
    renderAlert([LINKED_TO_NOTHING]);
    expect(screen.queryByRole("button", { name: /^(map|set up)$/i })).not.toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Remove the link, then set it up" });
    expect(link).toHaveAttribute("href", "/admin/product-mappings");
  });

  it("[FR1 OC-9] the admin's link opens in a new tab, so the cart on this page survives", () => {
    renderAlert([LINKED_TO_NOTHING]);
    const link = screen.getByRole("link", { name: "Remove the link, then set it up" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("a member gets no control on it (the sentence already says to tell an admin)", () => {
    (useSession as jest.Mock).mockReturnValue({ data: { user: { isAdmin: false } } });
    renderAlert([LINKED_TO_NOTHING]);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(map|set up)$/i })).not.toBeInTheDocument();
    expect(sentences()).toHaveLength(1);
  });

  it("beside an item not set up: Set up on that one only, the link on the other, each in its own group, in order", () => {
    renderAlert([LINKED_TO_NOTHING, CATALOG_UNMAPPED]);
    const order = Array.from(document.querySelectorAll('[data-testid^="skipped-group-"]')).map((el) =>
      el.getAttribute("data-testid"),
    );
    expect(order).toEqual(["skipped-group-unmapped", "skipped-group-link-without-product"]);
    expect(
      within(screen.getByTestId("skipped-group-unmapped")).getByRole("button", { name: "Set up" }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("skipped-group-link-without-product")).queryByRole("button", { name: "Set up" }),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId("skipped-group-link-without-product")).getByRole("link", {
        name: "Remove the link, then set it up",
      }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("skipped-lines-header")).toHaveTextContent("2 items won't come out of stock:");
  });

  it("the other classes keep their layout and copy (S3): no sentence for them", () => {
    renderAlert([UNAVAILABLE_STAMPED, OUT_OF_STOCK, BUNDLE]);
    expect(sentences()).toEqual([]);
    expect(screen.getByText(SKIPPED_LINE_COPY.unavailable)).toBeInTheDocument();
    expect(screen.getByText(SKIPPED_LINE_COPY["out-of-stock"])).toBeInTheDocument();
    expect(screen.getByText(SKIPPED_LINE_COPY.bundle)).toBeInTheDocument();
  });
});
