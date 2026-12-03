// Desktop loan repayments (src/recurring/loanRepayment.ts) against a real, disposable SQLite book: a loan
// schedule occurrence is never booked as one full-principal transfer. It is recorded as a pending repayment
// (cash leaves the paying account, the loan is untouched), allocated only with a stated interest, and undoable.
import { newStore } from "../helpers";
import { localBackend } from "../../src/recurring/localBackend";
import {
  AllocationError, allocate, allocatePending, pendingLoanRepayments, postDueSafely, undoAllocation, withLoanRepayments, type LoanRepaymentHost,
} from "../../src/recurring/loanRepayment";
import { loanPaymentFromJson } from "../../web/recurringBackend";

async function setup(initialToday = "2027-01-01") {
  const { store } = await newStore();
  await store.ledger.setBookCurrency("USD");
  const checking = await store.ledger.createAccount({ name: "Checking", type: "checking", openingBalanceCents: 500000 });
  const loan = await store.ledger.createAccount({ name: "Car loan", type: "loan", openingBalanceCents: -1200000 });
  const card = await store.ledger.createAccount({ name: "Card", type: "credit_card", openingBalanceCents: -50000 });
  const accounts = () => [checking, loan, card].map((a) => ({ id: String(a.id), name: a.name, currency: "USD" }));
  let today = initialToday;
  const host: LoanRepaymentHost = { ledger: store.ledger, recurringOccurrenceEntries: (ids) => store.recurringOccurrenceEntries(ids) };
  let opened = 0;
  const backend = withLoanRepayments(localBackend({ store, ledger: store.ledger, accounts, today: () => today, getToken: () => null }), host, () => today,
    { financingUrl: "https://example.test/app/financing?tool=loans", openFinancing: () => { opened += 1; } });
  const balance = async (id: number) => (await store.ledger.accounts({ includeArchived: true })).find((a) => a.id === id)!.balanceCents;
  return { store, host, backend, checking, loan, card, balance, setToday: (value: string) => { today = value; }, opened: () => opened };
}

const loanRule = (accountId: number, toAccountId: number, recordingMethod = "confirm_before_recording") => ({
  name: "Car loan payment", kind: "transfer" as const, amount: "300.00", currency: "USD", accountId: String(accountId), toAccountId: String(toAccountId),
  amountKind: "fixed" as const, recordingMethod: recordingMethod as "confirm_before_recording", frequency: "monthly" as const, interval: 1, startOn: "2027-01-01",
});

it("Mark as paid on a loan schedule records a pending repayment: cash leaves checking, the loan is not reduced, never twice", async () => {
  const { store, backend, checking, loan, balance } = await setup();
  const rule = await backend.create(loanRule(checking.id, loan.id));
  const row = await backend.confirmOccurrence(rule.id);
  expect(row.nextOn).toBe("2027-02-01");
  expect(await balance(checking.id)).toBe(500000 - 30000);
  expect(await balance(loan.id)).toBe(-1200000); // NOT reduced by the whole payment
  const live = await store.transactions();
  expect(live.filter((t) => t.kind === "transfer" || t.kind === "card_payment")).toHaveLength(0);
  expect(row.loanPayment?.status).toBe("pending_allocation");
  expect(row.loanPayment?.pendingCount).toBe(1);

  await expect(backend.confirmOccurrence(rule.id)).rejects.toThrow(); // nothing due yet: no duplicate
  expect(await balance(checking.id)).toBe(500000 - 30000);
});

it("allocation needs the interest; principal alone reduces the loan; undo restores the pending payment", async () => {
  const { host, backend, checking, loan, balance } = await setup();
  const rule = await backend.create(loanRule(checking.id, loan.id));
  await backend.confirmOccurrence(rule.id);
  const [pending] = await pendingLoanRepayments(host);
  expect(pending).toMatchObject({ paymentCents: 30000, loanAccountId: loan.id, fromAccountId: checking.id, on: "2027-01-01" });

  await expect(allocatePending(host, pending, { interestCents: null })).rejects.toBeInstanceOf(AllocationError);
  await expect(allocatePending(host, pending, { interestCents: 31000 })).rejects.toMatchObject({ problem: "parts_exceed_payment" });
  expect(await balance(loan.id)).toBe(-1200000);

  const result = await allocatePending(host, pending, { interestCents: 6000, feesCents: 500 });
  expect(result.principalCents).toBe(23500);
  expect(await balance(loan.id)).toBe(-1200000 + 23500);
  expect(await balance(checking.id)).toBe(500000 - 30000); // the same cash outflow, now split
  expect(await pendingLoanRepayments(host)).toHaveLength(0);

  await undoAllocation(host, result);
  expect(await balance(loan.id)).toBe(-1200000);
  expect(await balance(checking.id)).toBe(500000 - 30000);
  expect(await pendingLoanRepayments(host)).toHaveLength(1);
});

it("postDue / auto-post records loan occurrences as pending and still posts other schedules normally", async () => {
  const { store, host, backend, checking, loan, card, balance, setToday } = await setup();
  await backend.create(loanRule(checking.id, loan.id, "smart_match"));
  await backend.create({ ...loanRule(checking.id, card.id, "smart_match"), name: "Card payment" });
  await backend.create({ ...loanRule(checking.id, loan.id, "forecast_only"), name: "Forecast only loan" });
  setToday("2027-02-15");
  await backend.postDue();
  expect(await balance(loan.id)).toBe(-1200000);
  expect(await pendingLoanRepayments(host)).toHaveLength(2); // Jan + Feb of the smart_match loan schedule; forecast_only untouched
  expect(await balance(card.id)).toBe(-50000 + 60000); // a card payment is not a loan: still one transfer
  expect(await balance(checking.id)).toBe(500000 - 60000 - 60000);

  // Running it again (or the book-open auto-post) records nothing twice.
  await postDueSafely(host, "2027-02-15", { onlyAuto: true });
  await backend.postDue();
  expect(await pendingLoanRepayments(host)).toHaveLength(2);
  expect((await store.transactions()).filter((t) => t.kind === "transfer")).toHaveLength(0);
});

it("an unknown (0) loan payment is never recorded, as pending or as a transfer", async () => {
  const { host, backend, checking, loan, balance } = await setup();
  const rule = await backend.create({ ...loanRule(checking.id, loan.id, "forecast_only"), amount: null, amountKind: "unknown" });
  await expect(backend.confirmOccurrence(rule.id)).rejects.toThrow();
  expect(await pendingLoanRepayments(host)).toHaveLength(0);
  expect(await balance(loan.id)).toBe(-1200000);
  expect(await balance(checking.id)).toBe(500000);
});

it("allocate() never defaults interest to 0", () => {
  expect(allocate(30000, { interestCents: null })).toEqual({ ok: false, problem: "interest_required" });
  expect(allocate(30000, { interestCents: 0 })).toEqual({ ok: true, principalCents: 30000 });
  expect(allocate(30000, { interestCents: 100, escrowCents: -1 })).toEqual({ ok: false, problem: "negative_amount" });
});

it("the backend exposes the desktop allocation capability and opens the website's Financing page", async () => {
  const { backend, opened } = await setup();
  expect(backend.loanRepayments).toBeDefined();
  backend.loanRepayments!.openFinancing();
  expect(opened()).toBe(1);
});

it("maps the website's loan_payment as given (never recomputed)", () => {
  expect(loanPaymentFromJson({ loan_account_id: 7, date: "2027-01-05", status: "ok", basis: "schedule", principal: "199.1", interest: "1000.0",
    fees: null, escrow: "250.0", day_count: "periodic", financing_url: "/app/financing?tool=loans&account_id=7" }))
    .toEqual({ loanAccountId: "7", date: "2027-01-05", status: "ok", basis: "schedule", principal: "199.1", interest: "1000.0", fees: null,
      escrow: "250.0", dayCount: "periodic", financingUrl: "/app/financing?tool=loans&account_id=7" });
  expect(loanPaymentFromJson(null)).toBeNull();
  expect(loanPaymentFromJson({ loan_account_id: 7, status: "weird" })?.status).toBe("incomplete");
});
