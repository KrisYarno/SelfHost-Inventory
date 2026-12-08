/** @jest-environment jsdom */
//
// F3 PANEL-1 (plan REV 1.1; Kris P-1 "Collapsed when empty"; folds G1-4,
// G1-5) — THE ORDER QUEUE STARTS COLLAPSED WHEN NOTHING IS QUEUED, so the
// desktop panel's room goes to To pack.
//
//   - collapsed on mount with an empty queue, and its content is NOT rendered
//     (no hidden control in the tab order; G1-4); the header button is a
//     `type="button"` with `aria-expanded`;
//   - expanded on mount with a queued reference;
//   - the header button toggles both ways;
//   - a declared BELT (G1-5): it opens by itself when the queue goes from
//     empty to non-empty (today a reference is queued only from the queue's
//     own input, which is open), and it never closes by itself.
//
// The real workbench store drives it; each case starts from an empty queue
// and no reference.

import * as React from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

jest.mock("sonner", () => {
  const toast = jest.fn() as jest.Mock & Record<string, jest.Mock>;
  toast.error = jest.fn();
  toast.success = jest.fn();
  toast.info = jest.fn();
  toast.warning = jest.fn();
  toast.message = jest.fn();
  toast.dismiss = jest.fn();
  return { toast };
});

import { OrderQueue } from "@/components/workbench/order-queue";
import { useWorkbench } from "@/hooks/use-workbench";

const header = () => screen.getByRole("button", { name: /Order Queue/ });
const queueInput = () => screen.queryByPlaceholderText("Order reference...");

const expectCollapsed = () => {
  expect(header()).toHaveAttribute("aria-expanded", "false");
  // Not rendered at all, not merely clipped.
  expect(queueInput()).toBeNull();
  expect(screen.queryByRole("button", { name: /Add/ })).toBeNull();
  expect(screen.queryByText("Add order references to process them sequentially")).toBeNull();
};
const expectExpanded = () => {
  expect(header()).toHaveAttribute("aria-expanded", "true");
  expect(queueInput()).toBeInTheDocument();
};

beforeEach(() => {
  act(() => {
    useWorkbench.setState({ orderQueue: [], orderReference: "" });
  });
});

describe("F3 PANEL-1 (Kris P-1) — the Order Queue starts collapsed when nothing is queued", () => {
  it("collapsed on mount with an empty queue: aria-expanded false and its content not in the DOM", () => {
    render(<OrderQueue />);
    expect(header()).toHaveAttribute("type", "button");
    expectCollapsed();
  });

  it("expanded on mount with a queued reference", () => {
    act(() => {
      useWorkbench.setState({ orderReference: "A-100", orderQueue: ["B-200"] });
    });
    render(<OrderQueue />);
    expectExpanded();
    expect(screen.getByText("B-200")).toBeInTheDocument();
    expect(screen.getByText("1 queued")).toBeInTheDocument();
  });

  it("the header button toggles both ways", async () => {
    const user = userEvent.setup();
    render(<OrderQueue />);
    expectCollapsed();

    await user.click(header());
    expectExpanded();
    expect(screen.getByText("Add order references to process them sequentially")).toBeInTheDocument();

    await user.click(header());
    expectCollapsed();

    await user.click(header());
    expectExpanded();
  });

  it("the header button toggles a queue that started open, too", async () => {
    const user = userEvent.setup();
    act(() => {
      useWorkbench.setState({ orderReference: "A-100", orderQueue: ["B-200"] });
    });
    render(<OrderQueue />);
    expectExpanded();

    await user.click(header());
    expectCollapsed();
    // The header still says what is queued while collapsed.
    expect(screen.getByText("1 queued")).toBeInTheDocument();

    await user.click(header());
    expectExpanded();
  });

  it("CR-5: text typed in the queue's input survives collapsing and reopening (the content unmounts; its state does not)", async () => {
    const user = userEvent.setup();
    render(<OrderQueue />);
    await user.click(header());
    await user.type(queueInput() as HTMLElement, "C-300");

    await user.click(header());
    expectCollapsed();
    await user.click(header());
    expectExpanded();
    expect(queueInput()).toHaveValue("C-300");
    expect(screen.getByRole("button", { name: /Add/ })).toBeEnabled();
    // FD1-3: nothing was added on collapse (the first Add would set the reference, not the queue).
    expect(useWorkbench.getState().orderReference).toBe("");
    expect(useWorkbench.getState().orderQueue).toEqual([]);
  });

  it("the belt: it opens by itself when a reference is queued from outside (empty to non-empty)", () => {
    render(<OrderQueue />);
    expectCollapsed();

    // The first Add sets the reference and leaves the queue empty: still
    // collapsed (G1-5, accepted).
    act(() => {
      useWorkbench.getState().addToQueue("A-100");
    });
    expect(useWorkbench.getState().orderQueue).toEqual([]);
    expectCollapsed();

    // The second is queued: it opens.
    act(() => {
      useWorkbench.getState().addToQueue("B-200");
    });
    expect(useWorkbench.getState().orderQueue).toEqual(["B-200"]);
    expectExpanded();
    expect(screen.getByText("B-200")).toBeInTheDocument();
  });

  it("the belt reopens a queue the user collapsed once it goes empty and then non-empty again", async () => {
    const user = userEvent.setup();
    act(() => {
      useWorkbench.setState({ orderReference: "A-100", orderQueue: ["B-200"] });
    });
    render(<OrderQueue />);
    await user.click(header());
    expectCollapsed();

    act(() => {
      useWorkbench.getState().clearQueue();
    });
    expectCollapsed();

    act(() => {
      useWorkbench.getState().addToQueue("C-300");
    });
    expectExpanded();
  });

  it("never closes by itself when the queue empties (Complete advances it; Clear all empties it)", () => {
    act(() => {
      useWorkbench.setState({ orderReference: "A-100", orderQueue: ["B-200"] });
    });
    render(<OrderQueue />);
    expectExpanded();

    // Complete's path: the next reference becomes current and the queue empties.
    act(() => {
      useWorkbench.getState().advanceQueue();
    });
    expect(useWorkbench.getState().orderQueue).toEqual([]);
    expectExpanded();
    expect(screen.getByText("B-200")).toBeInTheDocument();

    act(() => {
      useWorkbench.setState({ orderReference: "" });
    });
    act(() => {
      useWorkbench.getState().clearQueue();
    });
    expectExpanded();
    expect(screen.getByText("Add order references to process them sequentially")).toBeInTheDocument();
  });
});
