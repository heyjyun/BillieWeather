// Local SQLite equivalents of the Rails accounts-redesign features (migration 0018): personal
// institutions, account categories (with auto-assignment and built-in defaults), account tags and
// crypto holdings. Mirrors the Ruby model tests (test/models/finance/{user_institution,account_category,
// crypto_holding}_test.rb) at the LedgerStore level.
import { newStore } from "./helpers";
import { builtInCategoryKeyFor } from "../src/services/ledger";

it("resolves a global institution by id and keeps the free-text institution column", async () => {
  const { store } = await newStore();
  const account = await store.ledger.createAccount({ name: "Checking", type: "checking", currency: "USD", institution: "Chase", globalInstitutionId: "chase" });
  expect(account.globalInstitutionId).toBe("chase");
  expect(account.userInstitutionId).toBeNull();
  expect(account.institution).toBe("Chase");
});

it("rejects an unknown global institution id", async () => {
  const { store } = await newStore();
  await expect(store.ledger.createAccount({ name: "Checking", type: "checking", currency: "USD", globalInstitutionId: "not-a-real-bank" })).rejects.toThrow();
});

it("creates a personal institution on first use and reuses it by name afterward (case-insensitive)", async () => {
  const { store } = await newStore();
  const a = await store.ledger.createAccount({ name: "A", type: "checking", currency: "USD", institutionPick: "My Credit Union" });
  const b = await store.ledger.createAccount({ name: "B", type: "savings", currency: "USD", institutionPick: "my credit union" });
  expect(a.userInstitutionId).not.toBeNull();
  expect(b.userInstitutionId).toBe(a.userInstitutionId);
  const institutions = await store.ledger.userInstitutions();
  expect(institutions).toHaveLength(1);
  expect(institutions[0].accountCount).toBe(2);
});

it("rejects choosing both a global and a personal institution", async () => {
  const { store } = await newStore();
  await expect(store.ledger.createAccount({ name: "A", type: "checking", currency: "USD", globalInstitutionId: "chase", institutionPick: "Custom" })).rejects.toThrow();
});

it("auto-assigns the built-in category matching the account's financial nature, creating the defaults on first use", async () => {
  const { store } = await newStore();
  const checking = await store.ledger.createAccount({ name: "Checking", type: "checking", currency: "USD" });
  const loan = await store.ledger.createAccount({ name: "Loan", type: "loan", currency: "USD" });
  const invest = await store.ledger.createAccount({ name: "Invest", type: "investment", currency: "USD" });
  expect(checking.categoryAutoAssigned).toBe(true);
  expect(loan.categoryAutoAssigned).toBe(true);
  const categories = await store.ledger.accountCategories();
  const byKey = Object.fromEntries(categories.filter((c) => c.builtInKey).map((c) => [c.builtInKey, c.id]));
  expect(checking.accountCategoryId).toBe(byKey.liquid);
  expect(loan.accountCategoryId).toBe(byKey.liabilities);
  expect(invest.accountCategoryId).toBe(byKey.financial);
});

it("a crypto-kind account auto-assigns to the crypto category instead of financial", async () => {
  const { store } = await newStore();
  const wallet = await store.ledger.createAccount({ name: "Wallet", type: "investment", currency: "USD", cryptoKind: "self_custody" });
  const categories = await store.ledger.accountCategories();
  const crypto = categories.find((c) => c.builtInKey === "crypto")!;
  expect(wallet.accountCategoryId).toBe(crypto.id);
  expect(wallet.cryptoKind).toBe("self_custody");
});

it("rejects a crypto_kind on a non-investment account", async () => {
  const { store } = await newStore();
  await expect(store.ledger.createAccount({ name: "Checking", type: "checking", currency: "USD", cryptoKind: "exchange" })).rejects.toThrow();
});

it("an explicit category pick, or a typed new category, stops auto-assignment", async () => {
  const { store } = await newStore();
  const picked = await store.ledger.createAccount({ name: "A", type: "checking", currency: "USD", newCategoryName: "Family" });
  expect(picked.categoryAutoAssigned).toBe(false);
  const categories = await store.ledger.accountCategories();
  const family = categories.find((c) => c.name === "Family")!;
  expect(picked.accountCategoryId).toBe(family.id);

  const second = await store.ledger.createAccount({ name: "B", type: "checking", currency: "USD", accountCategoryId: family.id });
  expect(second.categoryAutoAssigned).toBe(false);
  expect(second.accountCategoryId).toBe(family.id);
});

it("restoring defaults recreates a removed built-in without duplicating what is kept", async () => {
  const { store, db } = await newStore();
  await store.ledger.createAccount({ name: "A", type: "checking", currency: "USD" }); // seeds the defaults
  const before = await store.ledger.accountCategories();
  const liquid = before.find((c) => c.builtInKey === "liquid")!;
  db.run("DELETE FROM account_categories WHERE built_in_key = 'other'");
  await store.ledger.restoreAccountCategoryDefaults();
  const after = await store.ledger.accountCategories();
  // What was removed comes back once, by key — not duplicated and not confused with what was kept.
  expect(after.filter((c) => c.builtInKey === "other")).toHaveLength(1);
  expect(after.filter((c) => c.builtInKey === "liquid")).toHaveLength(1);
  expect(after.find((c) => c.builtInKey === "liquid")!.id).toBe(liquid.id);
});

it("sets and reuses account tags, including a tag typed inline", async () => {
  const { store } = await newStore();
  const account = await store.ledger.createAccount({ name: "A", type: "checking", currency: "USD", newTagName: "Joint" });
  const ids = await store.ledger.accountTagIds(account.id);
  expect(ids).toHaveLength(1);
  const tags = await store.ledger.dimensions("tag");
  expect(tags.map((t) => t.name)).toContain("Joint");

  await store.ledger.setAccountTags(account.id, ids, "Shared");
  const updated = await store.ledger.accountTagIds(account.id);
  expect(updated).toHaveLength(2);
});

it("replaces crypto holdings on an account, validating the asset id and the decimal quantity", async () => {
  const { store } = await newStore();
  const account = await store.ledger.createAccount({ name: "Wallet", type: "investment", currency: "USD", cryptoKind: "self_custody" });
  await store.ledger.setCryptoHoldings(account.id, [{ cryptoAssetId: "btc", quantity: "0.00000001" }, { cryptoAssetId: "eth", quantity: "2.5", costBasis: "4000.00" }]);
  const holdings = await store.ledger.cryptoHoldings(account.id);
  expect(holdings).toHaveLength(2);
  expect(holdings.find((h) => h.cryptoAssetId === "eth")?.costBasis).toBe("4000.00");

  await store.ledger.setCryptoHoldings(account.id, [{ cryptoAssetId: "btc", quantity: "1" }]);
  expect(await store.ledger.cryptoHoldings(account.id)).toHaveLength(1);

  await expect(store.ledger.setCryptoHoldings(account.id, [{ cryptoAssetId: "not-a-real-coin", quantity: "1" }])).rejects.toThrow();
  await expect(store.ledger.setCryptoHoldings(account.id, [{ cryptoAssetId: "btc", quantity: "not-a-number" }])).rejects.toThrow();
  await expect(store.ledger.setCryptoHoldings(account.id, [{ cryptoAssetId: "btc", quantity: "1" }, { cryptoAssetId: "btc", quantity: "2" }])).rejects.toThrow();
});

it("updateAccount can change the institution, category and crypto_kind after creation", async () => {
  const { store } = await newStore();
  const account = await store.ledger.createAccount({ name: "A", type: "investment", currency: "USD" });
  const updated = await store.ledger.updateAccount(account.id, { globalInstitutionId: "coinbase", cryptoKind: "exchange" });
  expect(updated.globalInstitutionId).toBe("coinbase");
  expect(updated.cryptoKind).toBe("exchange");

  const switched = await store.ledger.updateAccount(account.id, { institutionPick: "Local Credit Union" });
  expect(switched.globalInstitutionId).toBeNull();
  expect(switched.userInstitutionId).not.toBeNull();
});

it("builtInCategoryKeyFor matches the Rails AccountCategoryAssignment rule", () => {
  expect(builtInCategoryKeyFor("checking", null)).toBe("liquid");
  expect(builtInCategoryKeyFor("cash", null)).toBe("liquid");
  expect(builtInCategoryKeyFor("loan", null)).toBe("liabilities");
  expect(builtInCategoryKeyFor("credit_card", null)).toBe("liabilities");
  expect(builtInCategoryKeyFor("investment", null)).toBe("financial");
  expect(builtInCategoryKeyFor("receivable", null)).toBe("financial");
  expect(builtInCategoryKeyFor("investment", "exchange")).toBe("crypto");
  expect(builtInCategoryKeyFor("other", null)).toBe("other");
});
