// SEM-1 (ADR-009): the store reads this database's own accounts as an AccountContext. Read-only; nothing consults it
// unless a V3 flag is on.
import { newStore } from "./helpers";

it("builds the account context from the accounts table", async () => {
  const { db, store } = await newStore();
  await store.ledger.createAccounts([
    { name: "Wallet", type: "cash", currency: "USD" },
    { name: "Venmo", type: "payment_app", currency: "USD" },
    { name: "Home", type: "mortgage", currency: "USD", openingBalanceCents: -25000000 },
    { name: "Checking", type: "checking", currency: "USD" },
  ]);
  const checking = db.exec("SELECT account_key FROM accounts WHERE name = 'Checking'")[0].values[0][0] as string | null;
  const context = await store.accountContext(checking);
  expect(context).toMatchObject({ accountType: checking ? "checking" : null, hasCashAccount: true, paymentApps: ["Venmo"], paired: false });
  expect(context.loans).toEqual([{ name: "Home", subtype: "mortgage", hasTerms: false }]);
  const none = await store.accountContext(null);
  expect(none.accountType).toBeNull();
});
