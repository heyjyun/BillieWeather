// @vitest-environment jsdom
// The command bar's editable account.create_batch preview (AccountBatchEditor) and its read-only result card,
// with a card shaped like BillieCommand::Handlers::AccountCreateBatch's preview (the server side is tested in
// test/services/billie_command/intelligence/gateway_intelligence_test.rb).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AccountBatchEditor, CardView, reduce, INITIAL, type BatchEdit } from "../src/web/CommandPanel";
import { panelEn } from "../src/web/panelMessages";

afterEach(cleanup);

const f = (value: string | null, state = "stated", editable = true) => ({ value, state: value === null ? "unknown" : state, editable });
const CARD = {
  type: "account_batch", intent: "account.create_batch", accounts: 2, liabilities: 1,
  items: [
    { ref: "op1", entity: "account", selected: true, depends_on: [], unknown: ["last4"], fields: { name: f("CMB Savings", "inferred"), institution: f("China Merchants Bank"), currency: f("CNY", "inferred"), balance: f("338950.46") } },
    { ref: "op2", entity: "credit_facility", selected: true, depends_on: [], unknown: ["outstanding_balance", "interest_rate"],
      fields: { name: f("CMB Credit card", "inferred"), institution: f("China Merchants Bank"), currency: f("CNY", "inferred"), credit_limit: f("170000.00"), available_credit: f("99251.30"),
        utilized_credit: f("70748.70", "derived", false), outstanding_balance: f(null) } },
    { ref: "op3", entity: "payment_instrument", selected: true, depends_on: ["op2"], fields: { label: f("CNY Credit card"), currency: f("CNY") } },
    { ref: "op4", entity: "payment_instrument", selected: true, depends_on: ["op2"], settles: { currency: "CNY", mode: "partial" }, fields: { label: f("USD Credit card"), currency: f("USD") } },
  ],
};

function setup() {
  const changes: BatchEdit[][] = [];
  render(<AccountBatchEditor card={CARD} p={panelEn} locale="en" onChange={(edits) => changes.push(edits)} />);
  return { last: () => changes[changes.length - 1] };
}

it("shows every proposed record with derived utilized credit and the unknown amount owed", () => {
  setup();
  expect(screen.getAllByRole("checkbox")).toHaveLength(4);
  expect(document.querySelector("[data-utilized]")!.textContent).toBe("CN¥70,748.70");
  expect((screen.getAllByLabelText("Amount owed")[0] as HTMLInputElement).value).toBe("");
  expect(screen.getByText("Partly settled in CNY")).toBeTruthy();
  expect(screen.getByText(/Not given, kept unknown: amount owed, interest rate/)).toBeTruthy();
});

it("edits update the derived value locally and are reported as billie-actions/1 edits", () => {
  const { last } = setup();
  fireEvent.change(screen.getByLabelText("Available credit"), { target: { value: "100000" } });
  expect(document.querySelector("[data-utilized]")!.textContent).toBe("CN¥70,000.00");
  expect(last()).toEqual([{ ref: "op2", field: "available_credit", value: "100000" }]);
});

it("deselecting the credit line deselects its cards; selecting a card brings the line back", () => {
  const { last } = setup();
  const boxes = () => screen.getAllByRole("checkbox") as HTMLInputElement[];
  fireEvent.click(boxes()[1]);
  expect(boxes().map((b) => b.checked)).toEqual([true, false, false, false]);
  expect(last()).toEqual([{ ref: "op2", selected: false }, { ref: "op3", selected: false }, { ref: "op4", selected: false }]);
  fireEvent.click(boxes()[3]);
  expect(boxes().map((b) => b.checked)).toEqual([true, true, false, true]);
  expect(last()).toEqual([{ ref: "op3", selected: false }]);
});

it("the confirmation event carries HYBRID answers, and the result card is read-only", () => {
  const state = reduce({ ...INITIAL, open: true, phase: "running" }, { type: "event", event: { event: "command.confirmation_required", status: "confirmation", execution_id: "x", params: {},
    payload: { cards: [CARD], answers: [{ type: "query", metric: "spending", amount: "400.00", currency: "USD" }], token: "t", risk: "medium", confirmation: "confirm", undo: "available" } } as never });
  expect(state.answers).toHaveLength(1);
  expect(state.cards[0].type).toBe("account_batch");
  render(<CardView card={CARD} p={panelEn} locale="en" />);
  expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  expect(screen.getByText("CMB Savings")).toBeTruthy();
  expect(screen.getByText("Unknown")).toBeTruthy();
});
