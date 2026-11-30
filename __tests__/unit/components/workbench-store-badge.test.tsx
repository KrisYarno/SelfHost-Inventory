/** @jest-environment jsdom */
//
// Facelift F3 S1, plan REV 4 M3-1 (OC-16) — `StoreBadge`, which replaces the
// "WOO" platform chip on the To pack rows, the selected banner, the phone's
// cart sheet and the completion dialog. Two Woo stores on one account read the
// same under "WOO"; the badge names the store.

import * as React from "react";
import { act, render, screen } from "@testing-library/react";

jest.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { isAdmin: false } } }),
}));
jest.mock("sonner", () => ({
  toast: { error: jest.fn(), warning: jest.fn(), success: jest.fn(), info: jest.fn(), message: jest.fn() },
}));
jest.mock("@/components/products/product-map-dialog", () => ({ ProductMapDialog: () => null }));

import { StoreBadge } from "@/components/orders/store-badge";
import { MobileCartSheet } from "@/components/workbench/mobile-cart-sheet";
import { toneClasses } from "@/components/ui/tone-classes";
import { useWorkbench } from "@/hooks/use-workbench";
import type { ExternalOrder } from "@/types/external-orders";

describe("M3-1 — StoreBadge", () => {
  it("the FULL name, cut to fit, with the whole name in the tooltip and for a screen reader", () => {
    render(<StoreBadge name="Advanced Research Pep" />);
    const badge = screen.getByTitle("Advanced Research Pep");
    expect(badge).toHaveClass("max-w-[9rem]");
    // The visible copy truncates and is hidden from the accessibility tree;
    // the sr-only copy carries the whole name.
    const [visible, spoken] = Array.from(badge.children) as HTMLElement[];
    expect(visible).toHaveTextContent("Advanced Research Pep");
    expect(visible).toHaveClass("truncate");
    expect(visible).toHaveAttribute("aria-hidden", "true");
    expect(spoken).toHaveTextContent("Advanced Research Pep");
    expect(spoken).toHaveClass("sr-only");
  });

  it("12 px, in the neutral tone", () => {
    render(<StoreBadge name="Awake" />);
    const badge = screen.getByTitle("Awake");
    expect(badge).toHaveClass("text-xs");
    for (const cls of toneClasses.neutral.split(" ")) expect(badge).toHaveClass(cls);
  });

  it.each<[string, string | null | undefined]>([
    ["undefined", undefined],
    ["null", null],
    ["empty", ""],
  ])("a missing name (%s) renders nothing", (_label, name) => {
    const { container } = render(<StoreBadge name={name} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("M3-1 — the phone's cart sheet names the store, not the platform", () => {
  const ORDER = {
    id: "ord-1",
    companyId: "co-1",
    integrationId: "int-1",
    integration: { id: "int-1", platform: "WOOCOMMERCE", name: "Awake", storeUrl: "https://x.test" },
    externalId: "9001",
    orderNumber: "9001",
    total: 1,
    customerName: "Ada L",
    internalStatus: "processing",
    nativeStatus: "processing",
    items: [],
  } as unknown as ExternalOrder;

  beforeEach(() => {
    act(() => {
      useWorkbench.getState().clearOrder();
      useWorkbench.setState({ orderSource: "manual" });
    });
    localStorage.clear();
  });

  it("the store's badge beside the number; no WOO", () => {
    act(() => {
      useWorkbench.getState().selectExternalOrder(ORDER, [], 1);
    });
    render(
      <MobileCartSheet
        open
        onOpenChange={jest.fn()}
        orderReference="9001"
        onOrderReferenceChange={jest.fn()}
        totalItems={0}
        totalQuantity={0}
        onClearOrder={jest.fn()}
        onCompleteOrder={jest.fn()}
        canComplete={false}
        queuePosition={null}
      />
    );
    expect(screen.getByText("#9001")).toBeInTheDocument();
    expect(screen.getByTitle("Awake")).toBeInTheDocument();
    expect(screen.queryByText("WOO")).toBeNull();
  });
});
