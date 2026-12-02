/** @jest-environment jsdom */
//
// Facelift F3 S1R-a2 FR1 — THE COMPANIES BUTTON'S GATES THAT THE REAL STATE
// HOOK CANNOT ISOLATE, over a STUBBED `useToPackCompanies`. The un-mocked,
// end-to-end cases (FV-1 and the FR1 lines) live in
// `workbench-company-chooser.test.tsx`; this file stubs only what it names.
//
//   1. OC-5: the button needs `canChoose` (a signed-in user's key) as well as
//      2 or more memberships. With the real hook a session without a user id
//      holds no list at all (OC-2: the list is cached per user), so only a
//      stub can put a loaded list beside `canChoose: false` and show that the
//      gate itself holds: the session loading with a list loaded, and signed
//      out with a list cached. Each has its control with `canChoose: true`.
//   2. CR-7 (11): the belt under the disabled last box (`company-chooser.tsx`:
//      "a choice is never empty"). Radix never fires a disabled item, so the
//      belt is reached by calling the item's `onCheckedChange` directly: the
//      REAL `DropdownMenuCheckboxItem` renders, and a pass-through records the
//      props `CompanyChooser` gave it.
//
// The Radix menu needs the pointer shims of the existing menu suites
// (`__tests__/components/products/product-actions-menu.test.tsx`).

import * as React from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

jest.mock("@/hooks/use-to-pack-companies", () => ({ useToPackCompanies: jest.fn() }));

/** Every props object `CompanyChooser` handed a checkbox item, in render order. */
const mockCheckboxProps: Array<{ children?: unknown; onCheckedChange?: (checked: boolean) => void }> = [];
jest.mock("@/components/ui/dropdown-menu", () => {
  const actual = jest.requireActual("@/components/ui/dropdown-menu");
  const react = jest.requireActual("react");
  return {
    ...actual,
    DropdownMenuCheckboxItem: (props: { children?: unknown; onCheckedChange?: (checked: boolean) => void }) => {
      mockCheckboxProps.push(props);
      return react.createElement(actual.DropdownMenuCheckboxItem, props);
    },
  };
});

import { CompanyChooser } from "@/components/workbench/company-chooser";
import { ToPackList } from "@/components/workbench/to-pack-list";
import { useToPackCompanies } from "@/hooks/use-to-pack-companies";
import { makeQueueAllReply, makeQueueListReply, makeQueueRow } from "../../fixtures/workbench-queue";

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

// VERBATIM (spec §15.10, plan A2-6).
const COMPANIES = "Companies";

const ADVANCED = { id: "co-a", name: "Advanced Research Pep" };
const AWAKE = { id: "co-b", name: "Awake" };
const CEDAR = { id: "co-c", name: "Cedar" };

const companiesButton = () => screen.queryByRole("button", { name: COMPANIES });

type Choice = ReturnType<typeof useToPackCompanies>;
/** A loaded list of three, every box checked, signed in; a case overrides what it tests. */
const stub = (over: Partial<Choice>): Choice => ({
  ready: true,
  companies: null,
  list: [ADVANCED, AWAKE, CEDAR],
  loadFailed: false,
  chosen: ["co-a", "co-b", "co-c"],
  setChosen: jest.fn(),
  canChoose: true,
  choiceLost: false,
  listSettled: true,
  choiceUnavailable: false,
  ...over,
});

let client: QueryClient;
let fetchMock: jest.Mock;

beforeEach(() => {
  mockCheckboxProps.length = 0;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fetchMock = jest.fn(async (input: unknown) => {
    const url = new URL(String(input), "http://x");
    if (url.pathname !== "/api/workbench/queue") throw new Error(`unexpected fetch: ${url.pathname}`);
    const body =
      url.searchParams.get("view") === "all"
        ? makeQueueAllReply({ orders: [] })
        : makeQueueListReply({ orders: [makeQueueRow({ id: "a-1", orderNumber: "1001" })] });
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  client.clear();
});

function renderList() {
  render(
    <QueryClientProvider client={client}>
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
    </QueryClientProvider>,
  );
}

// ===========================================================================
// 1. OC-5: canChoose gates the button
// ===========================================================================

describe("[FR1 OC-5] the Companies button needs a signed-in user's key (canChoose), not only a list", () => {
  it.each<[string, Partial<Choice>]>([
    ["the session loading, with a list loaded", { ready: false, canChoose: false }],
    ["signed out, with a list cached", { ready: true, canChoose: false }],
  ])("%s: no Companies button", async (_label, over) => {
    (useToPackCompanies as jest.Mock).mockReturnValue(stub(over));
    renderList();
    if (over.ready) await screen.findByText("#1001");
    await act(async () => {});
    expect(companiesButton()).toBeNull();
  });

  it.each<[string, Partial<Choice>]>([
    ["the session loading", { ready: false, canChoose: true }],
    ["signed in", { ready: true, canChoose: true }],
  ])("control, %s, with canChoose: the button shows", async (_label, over) => {
    (useToPackCompanies as jest.Mock).mockReturnValue(stub(over));
    renderList();
    if (over.ready) await screen.findByText("#1001");
    await act(async () => {});
    expect(companiesButton()).not.toBeNull();
  });

  it("not ready: no queue read goes out, whatever the stub's list (the gate is `ready`, A2-5)", async () => {
    (useToPackCompanies as jest.Mock).mockReturnValue(stub({ ready: false, canChoose: false }));
    renderList();
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// 2. CR-7 (11): the belt under the disabled last box
// ===========================================================================

describe("[FR1 CR-7 (11)] CompanyChooser's belt: a change that would empty the choice never reaches onChange", () => {
  /** The props the latest render handed the item named `name`. */
  const itemProps = (name: string) => [...mockCheckboxProps].reverse().find((props) => props.children === name)!;

  it("a direct onCheckedChange(false) on the last checked box: onChange not called; one that keeps a company is", async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    render(<CompanyChooser companies={[ADVANCED, AWAKE]} chosen={["co-b"]} onChange={onChange} />);
    await user.click(companiesButton()!);
    // The box is disabled, so Radix would never fire it: only the direct call reaches the belt.
    expect(screen.getByRole("menuitemcheckbox", { name: "Awake" })).toHaveAttribute("aria-disabled", "true");

    act(() => itemProps("Awake").onCheckedChange!(false));
    expect(onChange).not.toHaveBeenCalled();

    // The same path with a company left does report: the call reaches the handler.
    act(() => itemProps("Advanced Research Pep").onCheckedChange!(true));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["co-a", "co-b"]);
  });
});
