// Account Data Coverage Matrix (financial-data-hub-20261203 §10.2): per-account, per-month status
// over a real local database, no mocking. Covers the six states and the "do not assume a monthly
// cycle" rule (unknown vs missing) described in services/statementObservations.ts's accountCoverage.
import { expect, it } from "vitest";
import { accountCoverage } from "../src/services/statementObservations";
import { newStore } from "./helpers";

async function book() {
  const { store } = await newStore();
  await store.ledger.setBookCurrency("USD");
  return store;
}

it("marks months before an account existed, and the type's whole history, as not applicable", async () => {
  const store = await book();
  const checking = await store.ledger.createAccount({ name: "ZXQ Checking", type: "checking", openingBalanceCents: 0 });
  const cash = await store.ledger.createAccount({ name: "ZXQ Wallet", type: "cash", openingBalanceCents: 0 });
  await store.sql.execute("UPDATE accounts SET created_at = ? WHERE id = ?", ["2026-11-15T00:00:00.000Z", checking.id]);

  const coverage = await accountCoverage(store, "2026-09", "2026-12", "2026-12-10");
  const checkingRow = coverage.find((row) => row.id === checking.id)!;
  expect(checkingRow.months.filter((m) => m.month < "2026-11").every((m) => m.status === "not_applicable")).toBe(true);

  const cashRow = coverage.find((row) => row.id === cash.id)!;
  expect(cashRow.months.every((m) => m.status === "not_applicable")).toBe(true);
});

it("distinguishes complete, partial and not_due for an applicable account with a statement history", async () => {
  const store = await book();
  const account = await store.ledger.createAccount({ name: "ZXQ Checking", type: "checking", openingBalanceCents: 0 });
  await store.sql.execute("UPDATE accounts SET created_at = ? WHERE id = ?", ["2026-08-01T00:00:00.000Z", account.id]);
  // October: a real (non-manual) statement closes it out -> complete.
  await store.sql.execute(
    "INSERT INTO statements (sha256, filename, currency, source, source_format, account_id, closing_balance_on, closing_balance_cents, imported_at, transaction_count) VALUES ('h1','oct.csv','USD','local','csv',?,'2026-10-31',0,'2026-10-31T00:00:00.000Z',1)",
    [account.id],
  );
  // November: a manual entry only, no statement -> partial.
  await store.ledger.createEntry({ kind: "expense", amountCents: 500, occurredOn: "2026-11-05", accountId: account.id, category: "Shopping", description: "ZXQ Nov" });

  const coverage = await accountCoverage(store, "2026-08", "2026-12", "2026-12-10");
  const byMonth = Object.fromEntries(coverage[0].months.map((m) => [m.month, m.status]));
  expect(byMonth["2026-08"]).toBe("missing"); // before Oct's statement, but the account has since shown it does get statements
  expect(byMonth["2026-10"]).toBe("complete");
  expect(byMonth["2026-11"]).toBe("partial");
  expect(byMonth["2026-12"]).toBe("not_due"); // current month, "today" is 2026-12-10
});

it("calls an applicable account unknown, not missing, until it has ever shown a real statement", async () => {
  const store = await book();
  const account = await store.ledger.createAccount({ name: "ZXQ Savings", type: "savings", openingBalanceCents: 0 });
  await store.sql.execute("UPDATE accounts SET created_at = ? WHERE id = ?", ["2026-08-01T00:00:00.000Z", account.id]);
  const coverage = await accountCoverage(store, "2026-08", "2026-11", "2026-12-10");
  expect(coverage[0].months.every((m) => m.status === "unknown")).toBe(true);
});

it("calls a past gap missing once the account has a statement history to compare against", async () => {
  const store = await book();
  const account = await store.ledger.createAccount({ name: "ZXQ Card", type: "credit_card", openingBalanceCents: 0 });
  await store.sql.execute("UPDATE accounts SET created_at = ? WHERE id = ?", ["2026-08-01T00:00:00.000Z", account.id]);
  await store.sql.execute(
    "INSERT INTO statements (sha256, filename, currency, source, source_format, account_id, closing_balance_on, closing_balance_cents, imported_at, transaction_count) VALUES ('h1','oct.csv','USD','local','csv',?,'2026-10-31',0,'2026-10-31T00:00:00.000Z',1)",
    [account.id],
  );
  const coverage = await accountCoverage(store, "2026-08", "2026-11", "2026-12-10");
  const byMonth = Object.fromEntries(coverage[0].months.map((m) => [m.month, m.status]));
  expect(byMonth["2026-08"]).toBe("missing"); // before Oct's statement existed, but the account has since shown it does get statements
  expect(byMonth["2026-11"]).toBe("missing");
});
