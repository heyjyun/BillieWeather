// @vitest-environment jsdom
// QuickAddRecurring (src/recurring/QuickAddRecurring.tsx): an "unknown" amount is never submitted as
// the string/number "0" — it must be sent as null with amount_kind "unknown".
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QuickAddRecurring } from "../../src/recurring/QuickAddRecurring";
import { pageCopy } from "../../src/recurring/recurringMessages";

afterEach(cleanup);

const accounts = [{ id: "1", name: "Checking", currency: "USD" }, { id: "2", name: "Savings", currency: "USD" }];

function setup() {
  const onSave = vi.fn();
  const onClose = vi.fn();
  render(<QuickAddRecurring open onClose={onClose} onSave={onSave} c={pageCopy("en")} accounts={accounts} categories={["Rent"]} template={null} saving={false} error={null} />);
  // jsdom doesn't implement HTMLDialogElement.showModal(); QuickAddRecurring calls it on open, so stub it.
  return { onSave, onClose };
}

beforeAll(() => {
  // jsdom doesn't implement dialog behavior; stub it so showModal()/close() don't throw.
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});

it("never submits an unknown amount as 0 — sends null with amount_kind unknown", async () => {
  const { onSave } = setup();
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Gym" } });
  const detailsToggle = screen.getByText("Additional details");
  fireEvent.click(detailsToggle);
  fireEvent.change(screen.getByLabelText("Amount type") as HTMLSelectElement, { target: { value: "unknown" } });
  fireEvent.submit(document.querySelector("form")!);
  await waitFor(() => expect(onSave).toHaveBeenCalled());
  const [draft] = onSave.mock.calls[0];
  expect(draft.amount).toBeNull();
  expect(draft.amountKind).toBe("unknown");
  expect(JSON.stringify(draft)).not.toMatch(/"amount":"0"/);
});

it("requires a name and an account before saving", async () => {
  const { onSave } = setup();
  fireEvent.submit(document.querySelector("form")!);
  expect(onSave).not.toHaveBeenCalled();
  expect(screen.getByText("Enter a name.")).toBeTruthy();
});
