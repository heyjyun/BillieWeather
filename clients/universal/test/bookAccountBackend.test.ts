import { bookAccountBackend } from "../src/accounts/bookAccountBackend";
import type { NewAccount } from "../src/accounts/backend";
import { newStore } from "./helpers";

const key = "f0564110-cb23-4cc4-bf96-40be7c3a12ae";
const row = (patch: Partial<NewAccount>): NewAccount => ({ name: "Cash", currency: "USD", type: "cash", institution: "", last4: "", amount: "", date: "2025-02-03", ...patch });
async function setup() {
  const { db, store } = await newStore();
  await store.ledger.setBookCurrency("USD");
  const backend = bookAccountBackend({ ledger: store.ledger, credit: store.credit, rows: () => [], today: () => "2025-02-03", primary: () => "USD", refresh: async () => {} });
  return { backend, db, store };
}

it("keeps reviewed native amounts, account identity, tags, holdings, and card links across a reorder and replay", async () => {
  const { backend, store } = await setup();
  const rows = [
    row({ name: "Card", type: "credit_card", currency: "JPY", amount: "100", creditLimit: "1000", availableCredit: "900", cards: [{ currency: "EUR", label: "Euro", settles_into: "JPY", settlement_mode: "partial" }] }),
    row({ name: "Trading", type: "investment", currency: "EUR", amount: "3.15", newTagName: "Travel", cryptoKind: "exchange", cryptoHoldings: [{ cryptoAssetId: "btc", quantity: "0.12345678" }] }),
  ];
  Object.assign(rows[1], { origins: { name: "edited", type: "text" } });
  const { ids } = await backend.createAccounts(rows, "text", key);
  const [card, trading] = ids.map(Number);
  const receipt = JSON.parse((await store.ledger.setting("account_capture:" + key))!);
  expect(JSON.parse(receipt.signature)[2]).toEqual([{}, { name: "edited", type: "text" }]);
  expect(await store.ledger.account(card)).toMatchObject({ currency: "JPY", openingBalanceCents: -10000 });
  await expect(store.credit.update(card, { availableCredit: "100.50" })).rejects.toThrow();
  expect(await store.credit.forAccount(card)).toMatchObject({ availableCredit: "900", cards: [{ currency: "EUR", settlesInto: "JPY", settlementMode: "partial" }] });
  expect(await store.ledger.account(trading)).toMatchObject({ currency: "EUR", openingBalanceCents: 315 });
  expect(await store.ledger.accountTagIds(trading)).toHaveLength(1);
  await store.ledger.setCryptoHoldings(trading, [{ cryptoAssetId: "eth", quantity: "2" }]);
  await store.ledger.reorderAccounts([trading, card]);
  expect(await backend.createAccounts(rows, "text", key)).toEqual({ ids });
  expect(await store.ledger.cryptoHoldings(trading)).toMatchObject([{ cryptoAssetId: "eth", quantity: "2" }]);
});
it("rolls back invalid credit, classification and holdings with the batch receipt, allowing a corrected retry", async () => {
  const { backend, db, store } = await setup();
  db.run("PRAGMA foreign_keys = ON");
  for (const invalid of [row({ name: "Yen", currency: "JPY", amount: "0.50" }),
    row({ name: "Yen Card", type: "credit_card", currency: "JPY", availableCredit: "12.50" }), row({ name: "Tagged", tagIds: [999] }), row({ name: "Crypto", cryptoHoldings: [{ cryptoAssetId: "unknown", quantity: "1" }] }),
    row({ name: "Card", type: "credit_card", creditLimit: "100", availableCredit: "101" })]) {
    await expect(backend.createAccounts([row({ name: "First" }), invalid], "text", key)).rejects.toThrow();
    expect(await store.ledger.accounts()).toHaveLength(0);
    expect(await store.ledger.setting("account_capture:" + key)).toBeNull();
  }
  await backend.createAccounts([row({ currency: "JPY", amount: "101" })], "text", key);
  expect((await store.ledger.accounts())[0]).toMatchObject({ currency: "JPY", openingBalanceCents: 10100 });
});
