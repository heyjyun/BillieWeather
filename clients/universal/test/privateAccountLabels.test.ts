import { bookAccountBackend } from "../src/accounts/bookAccountBackend";
import { recordedStore } from "../src/services/history/recorded";
import { newStore } from "./helpers";

async function open() {
  const { db, store: raw } = await newStore();
  db.run("PRAGMA foreign_keys=ON");
  const store = recordedStore(raw);
  await store.ledger.setBookCurrency("USD");
  async function step(direction: "undo" | "redo") {
    const group = (await store.history.state())[direction]!;
    expect(await store.history.step(direction, group.id)).toBe("done");
    expect(await store.sql.select("PRAGMA foreign_key_check")).toEqual([]);
  }
  return { db, store, ledger: store.ledger, step };
}

it("moves and hides categories and replays removing a parent with a child and a classified account", async () => {
  const { ledger, store, step } = await open();
  await ledger.createAccountCategory("Home");
  await ledger.createAccountCategory("Work");
  const id = async (name: string) => (await ledger.accountCategories()).find(row => row.name === name)!.id;
  const home = await id("Home"), work = await id("Work");
  await ledger.createAccountCategory("Expenses", home);
  const child = await id("Expenses");
  await expect(ledger.moveAccountCategory(home, child)).rejects.toThrow();
  await expect(ledger.createAccountCategory("Third level", child)).rejects.toThrow();
  await ledger.moveAccountCategory(child, work);
  await ledger.setAccountCategoryHidden(work, true);
  const backend = bookAccountBackend({ ledger, credit: store.credit, rows: () => [], today: () => "2025-01-01", primary: () => "USD", refresh: async () => {} });
  const visible = (await backend.classification!.categories()).map(row => row.id);
  expect(visible).toContain(home);
  expect(visible).not.toContain(work);
  expect(visible).not.toContain(child);
  const account = await ledger.createAccount({ type: "cash", name: "Office", accountCategoryId: work });
  await ledger.removeAccountCategory(work);
  const links = async () => [
    (await ledger.accountCategories()).find(row => row.id === child)?.parentId,
    (await ledger.accounts()).find(row => row.id === account.id)?.accountCategoryId,
  ];
  expect(await links()).toEqual([null, null]);
  await step("undo");
  expect(await links()).toEqual([work, work]);
  await step("redo");
  expect(await links()).toEqual([null, null]);
});

it("restores institution references and holdings exactly through undo and redo", async () => {
  const { ledger, step } = await open();
  const from = await ledger.createUserInstitution("First"), target = await ledger.createUserInstitution("Second");
  const wallet = await ledger.createAccount({ name: "Wallet", type: "investment", cryptoKind: "exchange", institutionPick: "First",
    cryptoHoldings: [{ cryptoAssetId: "btc", quantity: "1", costBasis: "900.00" }] });
  const institution = async () => (await ledger.accounts()).find(row => row.id === wallet.id)?.userInstitutionId;
  await ledger.mergeUserInstitution(from, target);
  expect(await institution()).toBe(target);
  await step("undo");
  expect(await institution()).toBe(from);
  await step("redo");
  expect(await institution()).toBe(target);
  const before = await ledger.cryptoHoldings(wallet.id);
  await ledger.setCryptoHoldings(wallet.id, [{ cryptoAssetId: "eth", quantity: "2", costBasis: "400.00" }], "user", before);
  const after = await ledger.cryptoHoldings(wallet.id);
  await expect(ledger.setCryptoHoldings(wallet.id, [], "user", before)).rejects.toThrow();
  await step("undo");
  expect(await ledger.cryptoHoldings(wallet.id)).toEqual(before);
  await step("redo");
  expect(await ledger.cryptoHoldings(wallet.id)).toEqual(after);
});

it("merges both kinds of tag membership, equivalent rules and explicit exclusions reversibly", async () => {
  const { ledger, db, store, step } = await open();
  const from = await ledger.createDimension("tag", "Original"), into = await ledger.createDimension("tag", "Kept");
  const account = await ledger.createAccount({ type: "cash", name: "Wallet", tagIds: [from.id, into.id] });
  const [entry] = await ledger.createEntry({ kind: "expense", amountCents: 100, occurredOn: "2025-01-01", accountId: account.id, tags: ["Original", "Kept"] });
  db.run("INSERT INTO tag_rules(id,tag_id,merchant_key,active) VALUES (11,?,'coffee',1),(12,?,'coffee',0),(13,?,'tea',1)", [from.id,into.id,from.id]);
  db.run("INSERT INTO tag_rule_suppressions VALUES (11,?)", [entry]);
  const state = () => Promise.all([
    store.sql.select("SELECT * FROM account_tags ORDER BY tag_id"), store.sql.select("SELECT * FROM transaction_tags ORDER BY tag_id"),
    store.sql.select("SELECT id,tag_id,merchant_key,active FROM tag_rules ORDER BY id"), store.sql.select("SELECT * FROM tag_rule_suppressions ORDER BY rule_id"),
  ]);
  const before = await state();
  await ledger.mergeDimension("tag", from.id, into.id);
  const after = await state();
  expect(after).toEqual([[{ account_id: account.id, tag_id: into.id }], [{ transaction_id: entry, tag_id: into.id }],
    [{ id: 12, tag_id: into.id, merchant_key: "coffee", active: 1 }, { id: 13, tag_id: into.id, merchant_key: "tea", active: 1 }],
    [{ rule_id: 12, transaction_id: entry }]]);
  await step("undo");
  expect(await state()).toEqual(before);
  await step("redo");
  expect(await state()).toEqual(after);
});

it("copies only a selected shared category and its parent to local IDs as one reversible edit", async () => {
  const { store, ledger, step } = await open();
  const { copySharedAccountLabel } = await import("../src/services/copySharedAccountLabel");
  const parent = { id: 500, name: "Inbox", revision: "1" };
  const row = { id: 501, parent_id: 500, name: "Travel", revision: "1" };
  await copySharedAccountLabel(store, "account_categories", row, [parent, row]);
  const categories = await ledger.accountCategories();
  const localParent = categories.find(item => item.name === "Inbox")!;
  expect(localParent.id).not.toBe(500);
  expect(categories.find(item => item.name === "Travel")?.parentId).toBe(localParent.id);
  await copySharedAccountLabel(store, "account_categories", row, [parent, row]);
  await step("undo");
  expect(await ledger.accountCategories()).toEqual([]);
  await step("redo");
  expect(await ledger.accountCategories()).toEqual(categories);
});
