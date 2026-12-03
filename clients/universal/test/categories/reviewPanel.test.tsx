// @vitest-environment jsdom
// ReviewPanel's four review outcomes (Apply/Dismiss/Later/Reject — the durable, server-backed review
// queue pass). The server side (filtering, Finance::AssistantFeedback persistence, the Reject learning
// hook) is covered by test/controllers/finance/categories_controller_test.rb; this covers only what
// each button actually calls, and that a `suggestedCategory` row offers Use this / Not this.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ReviewPanel } from "../../src/categories/ReviewPanel";
import { pageCopy } from "../../src/categories/categoriesMessages";
import type { ReviewRow } from "../../src/categories/model";

afterEach(() => cleanup());

const c = pageCopy("en");

function row(overrides: Partial<ReviewRow> = {}): ReviewRow {
  return {
    id: "1", description: "Flibberjab Odd Item", originalDescription: null, amount: "-15.00", currency: "USD",
    bookedOn: "2026-01-20", direction: "out", accountName: null, note: null, kind: "expense", suggestedCategory: null,
    ...overrides,
  };
}

const noop = () => {};

it("shows a live suggestion with its own Use this / Not this actions, distinct from the manual picker's Save/Later/Skip", () => {
  const onAccept = vi.fn();
  const onReject = vi.fn();
  render(
    <ReviewPanel rows={[row({ suggestedCategory: "Pets" })]} tree={[]} c={c} money={(a) => a} busy={false}
      onAccept={onAccept} onDismiss={noop} onLater={noop} onReject={onReject} onClose={noop} />,
  );
  expect(screen.getByText("Billie suggests: Pets")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use this" }));
  expect(onAccept).toHaveBeenCalledWith("1", "Pets");
  fireEvent.click(screen.getByRole("button", { name: "Not this" }));
  expect(onReject).toHaveBeenCalledWith("1");
});

it("never offers Use this / Not this for a row with no suggestion (nothing to agree with or reject)", () => {
  render(<ReviewPanel rows={[row()]} tree={[]} c={c} money={(a) => a} busy={false} onAccept={noop} onDismiss={noop} onLater={noop} onReject={noop} onClose={noop} />);
  expect(screen.queryByText(/Billie suggests/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Not this" })).toBeNull();
});

it("Later and Skip (Dismiss) call their own outcome, and hide the row from this visit right away", () => {
  const onDismiss = vi.fn();
  const onLater = vi.fn();
  render(
    <ReviewPanel rows={[row(), row({ id: "2", description: "Other" })]} tree={[]} c={c} money={(a) => a} busy={false}
      onAccept={noop} onDismiss={onDismiss} onLater={onLater} onReject={noop} onClose={noop} />,
  );
  const rows = screen.getAllByRole("listitem");
  fireEvent.click(within(rows[0]).getByRole("button", { name: "Later" }));
  expect(onLater).toHaveBeenCalledWith("1");
  fireEvent.click(within(rows[1]).getByRole("button", { name: "Skip" }));
  expect(onDismiss).toHaveBeenCalledWith("2");
  // Both rows hid themselves optimistically — the row's own disappearance does not wait on the parent
  // re-fetching after the server call resolves.
  expect(screen.queryByText("Flibberjab Odd Item")).toBeNull();
  expect(screen.queryByText("Other")).toBeNull();
  expect(screen.getByText("Nothing left to review.")).toBeTruthy();
});
