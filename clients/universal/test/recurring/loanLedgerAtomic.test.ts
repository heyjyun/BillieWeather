import { expect, it } from "vitest";
import { newStore } from "../helpers";
import { recordedStore } from "../../src/services/history/recorded";

async function book() {
  const { store } = await newStore();
  await store.ledger.setBookCurrency("USD");
  const from = await store.ledger.createAccount({ name: "Bank", type: "checking", openingBalanceCents: 100000 });
  const loan = await store.ledger.createAccount({ name: "Loan", type: "loan", openingBalanceCents: -80000 });
  const input = { fromAccountId: from.id, loanAccountId: loan.id, paymentCents: 10000, on: "2027-01-02" };
  const balances = async () => Promise.all([from.id, loan.id].map(async (id) => (await store.ledger.account(id)).balanceCents));
  return { store, from, loan, input, balances };
}

it("defers a payment made through the ordinary entry form and commits a split only once under contention", async () => {
  const { store, from, loan, input, balances } = await book();
  const [pending] = await store.ledger.createEntry({ kind: "transfer", accountId: from.id, toAccountId: loan.id, occurredOn: input.on, amountCents: 10000 });
  expect(await balances()).toEqual([90000, -80000]);
  const results = await Promise.allSettled([1, 2].map(() => store.ledger.loans.allocate(pending, { interestCents: 1700, feesCents: 300 })));
  const success = results.filter((result) => result.status === "fulfilled");
  expect(success).toHaveLength(1);
  expect(success[0].value.principalCents).toBe(8000);
  expect(await balances()).toEqual([90000, -72000]);
  expect(await store.ledger.loans.verify()).toEqual([]);
  await store.ledger.loans.undo(success[0].value.key);
  expect(await balances()).toEqual([90000, -80000]);
  expect((await store.ledger.loans.pending()).map((row) => row.entryId)).toEqual([pending]);
});

it("rolls back principal, costs, journal and trash together on a failed write, then permits retry", async () => {
  const { store, input, balances } = await book();
  const { pendingId } = await store.ledger.loans.recordPending(input);
  await store.sql.execute("CREATE TEMP TRIGGER fail_interest BEFORE INSERT ON transactions WHEN NEW.kind = 'expense' BEGIN SELECT RAISE(ABORT, 'injected failure'); END");
  await expect(store.ledger.loans.allocate(pendingId, { interestCents: 1000 })).rejects.toThrow();
  expect(await store.ledger.loans.records("allocation")).toHaveLength(0);
  expect(await balances()).toEqual([90000, -80000]);
  expect(await store.transactions()).toHaveLength(1);
  await store.sql.execute("DROP TRIGGER fail_interest");
  expect((await store.ledger.loans.allocate(pendingId, { interestCents: 1000 })).principalCents).toBe(9000);
});

it("edits through the recorded store undo repayment metadata and journal legs together", async () => {
  const { store, from, loan, balances } = await book();
  const client = recordedStore(store);
  const [pending] = await client.ledger.createEntry({ kind: "transfer", accountId: from.id, toAccountId: loan.id, occurredOn: "2027-01-02", amountCents: 10000 });
  await client.ledger.loans.allocate(pending, { interestCents: 1000 });
  await store.history.step("undo", (await store.history.state()).undo!.id);
  expect(await store.ledger.loans.records("allocation")).toHaveLength(0);
  expect((await store.ledger.loans.pending()).map((row) => row.entryId)).toEqual([pending]);
  expect(await balances()).toEqual([90000, -80000]);
  await store.history.step("redo", (await store.history.state()).redo!.id);
  expect(await store.ledger.loans.records("allocation")).toHaveLength(1);
  expect(await balances()).toEqual([90000, -71000]);
});

it("retires one matching bank row and keeps that cash evidence attached through allocation and reversal", async () => {
  const { store, input, balances } = await book();
  const { pendingId } = await store.ledger.loans.recordPending(input);
  const [bankRow] = await store.ledger.createEntry({ kind: "expense", accountId: input.fromAccountId, occurredOn: input.on, amountCents: input.paymentCents });
  await store.sql.execute("INSERT INTO statements (filename, currency, sha256, transaction_count, imported_at, source_format) VALUES ('Synthetic.csv','USD','test-loan-cash',1,'2027-01-02','csv')");
  await store.sql.execute("UPDATE transactions SET statement_id = (SELECT id FROM statements WHERE sha256 = 'test-loan-cash') WHERE id = ?", [bankRow]);
  await store.ledger.loans.linkBankRow(pendingId, bankRow, input);
  expect(await balances()).toEqual([90000, -80000]);
  const split = await store.ledger.loans.allocate(pendingId, { interestCents: 2000 }, { source: "statement_verified" });
  expect(await balances()).toEqual([90000, -72000]);
  expect((await store.ledger.loans.records("allocation"))[0].value.source).toBe("statement_verified");
  expect(await store.sql.select("SELECT settled_into_id FROM transactions WHERE id = ?", [bankRow])).toEqual([{ settled_into_id: split.createdIds[0] }]);
  await store.ledger.loans.undo(split.key);
  expect(await store.sql.select("SELECT settled_into_id FROM transactions WHERE id = ?", [bankRow])).toEqual([{ settled_into_id: pendingId }]);
  await store.ledger.loans.unlinkBankRow(bankRow);
  expect((await store.ledger.loans.bankRowCandidates(input)).map((row) => row.id)).toEqual([bankRow]);
});

it("refuses to trash an edited allocation on undo", async () => {
  const { store, input, from, balances } = await book();
  const split = await store.ledger.loans.recordSplit(input, { interestCents: 1000 });
  const interest = split.createdIds[2];
  await store.ledger.updateEntry(interest, { kind: "expense", accountId: from.id, amountCents: 1000, occurredOn: input.on, description: "Owner revised memo" });
  await expect(store.ledger.loans.undo(split.key)).rejects.toMatchObject({ reason: "changed_since" });
  expect(await balances()).toEqual([90000, -71000]);
});

it("replays an explicit principal-only payment with the same key and rejects a different amount", async () => {
  const { store, input, balances } = await book();
  const request = { ...input, idempotencyKey: "manual-repayment-1" };
  const [one, two] = await Promise.all([store.ledger.loans.recordPrincipalOnly(request), store.ledger.loans.recordPrincipalOnly(request)]);
  expect(one.createdIds).toEqual(two.createdIds);
  expect(await balances()).toEqual([90000, -70000]);
  await expect(store.ledger.loans.recordPrincipalOnly({ ...request, paymentCents: 9500 })).rejects.toMatchObject({ reason: "duplicate" });
});
