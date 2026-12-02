// Structured credit lines on the device (migration 0019, src/services/creditFacilities.ts), against a real SQLite
// database with every migration applied: one liability with linked cards, unknown values kept unknown, utilized credit
// derived and never the amount owed, edits validated, undo/delete cascade, and the legacy note backfill.
import { facilityNote, type Operation } from "@billie/commands";
import { localBackend } from "../src/accounts/localBackend";
import { parseFacilityNote } from "../src/services/creditFacilities";
import { newStore } from "./helpers";

async function line() {
  const { db, store } = await newStore();
  const [account] = await store.ledger.createAccounts([{ name: "招商银行信用卡", type: "credit_card", currency: "CNY", creditLimitCents: 17_000_000,
    openingBalanceCents: null, cards: [{ currency: "CNY", label: "CNY 信用卡" }, { currency: "USD", label: "USD 信用卡" }] }]);
  return { db, store, account };
}

describe("credit-line profiles on the device ledger", () => {
  it("saves one profile with both cards linked; unknown stays unknown and utilized credit is derived", async () => {
    const { db, store, account } = await line();
    await store.credit.save({ accountId: account.id, shared: true, availableCredit: "99251.30", availableCreditOn: "2026-12-02", outstandingKnown: false, installments: "present", source: "text",
      cards: [{ currency: "CNY", label: "CNY 信用卡" }, { currency: "USD", label: "USD 信用卡", settlesInto: "CNY", settlementMode: "partial" }] });
    const facility = (await store.credit.forAccount(account.id))!;
    expect(facility).toMatchObject({ shared: true, availableCredit: "99251.30", utilizedCredit: "70748.70", outstandingStatus: "unknown", installmentStatus: "present" });
    expect(facility.cards.map((c) => [c.currency, c.settlesInto, c.settlementMode])).toEqual([["CNY", null, null], ["USD", "CNY", "partial"]]);
    expect(db.exec("SELECT count(*) FROM accounts")[0].values[0][0]).toBe(1);
  });

  it("refuses available credit above the limit and non-credit accounts; edits are validated and saved", async () => {
    const { store, account } = await line();
    const base = { accountId: account.id, shared: true, availableCreditOn: "2026-12-02", outstandingKnown: false, installments: "unknown" as const, source: "text" as const, cards: [] };
    await expect(store.credit.save({ ...base, availableCredit: "200000" })).rejects.toThrow(/above the credit limit/);
    await store.credit.save({ ...base, availableCredit: "99251.30" });
    expect((await store.credit.update(account.id, { availableCredit: "100000" })).utilizedCredit).toBe("70000.00");
    const [savings] = await store.ledger.createAccounts([{ name: "Savings", type: "savings", currency: "CNY" }]);
    await expect(store.credit.save({ ...base, accountId: savings.id, availableCredit: null })).rejects.toThrow();
  });

  it("deleting the account removes its profile and card links (cascade), so undo leaves nothing behind", async () => {
    const { db, store, account } = await line();
    await store.credit.save({ accountId: account.id, shared: true, availableCredit: null, availableCreditOn: null, outstandingKnown: false, installments: "unknown", source: "text",
      cards: [{ currency: "CNY", label: "CNY 信用卡" }, { currency: "USD", label: "USD 信用卡" }] });
    db.run("PRAGMA foreign_keys = ON");
    db.run("DELETE FROM accounts WHERE id = ?", [account.id]);
    expect(db.exec("SELECT count(*) FROM credit_facility_profiles")[0].values[0][0]).toBe(0);
    expect(db.exec("SELECT count(*) FROM credit_facility_instruments")[0].values[0][0]).toBe(0);
  });

  it("the Accounts assistant's local backend saves the profile instead of a note", async () => {
    const { db, store } = await newStore();
    const backend = localBackend({ ledger: store.ledger, credit: store.credit, rows: () => [], today: () => "2026-12-02", primary: () => "CNY", refresh: async () => {} });
    const { ids } = await backend.createAccounts([{ name: "招商银行信用卡", type: "credit_card", currency: "CNY", institution: "招商银行", last4: "", amount: "", date: "", creditLimit: "170000.00",
      availableCredit: "99251.30", sharedCredit: true, installments: true, note: "共享信用额度；卡：CNY、USD（部分结算为CNY）",
      cards: [{ currency: "CNY", label: "CNY 信用卡" }, { currency: "USD", label: "USD 信用卡", settles_into: "CNY", settlement_mode: "partial" }] } as never], "text", "8d7f2b8e-1c55-4a52-9a8b-6f7e1a1f2c3d");
    const id = Number(ids[0]);
    expect(db.exec("SELECT note FROM accounts WHERE id = ?", [id])[0].values[0][0]).toBeNull();
    expect(await store.credit.forAccount(id)).toMatchObject({ availableCredit: "99251.30", utilizedCredit: "70748.70", outstandingStatus: "unknown", installmentStatus: "present" });
  });

  it("backfills credit lines whose facts were kept in the note, once, and keeps the note", async () => {
    const { db, store } = await newStore();
    const facility = { ref: "op2", operation: "credit_facility.create", entity: "credit_facility", relationships: [], dependsOn: [], unknown: [], selected: true,
      fields: { currency: { value: "CNY", state: "stated", editable: true }, shared: { value: "true", state: "stated", editable: true }, available_credit: { value: "99251.30", state: "stated", editable: true },
        balance_date: { value: "2026-12-02", state: "inferred", editable: true }, utilized_credit: { value: "70748.70", state: "derived", editable: false }, installments: { value: "true", state: "stated", editable: true } } } as unknown as Operation;
    const card = (currency: string, settles?: string) => ({ ref: currency, operation: "payment_instrument.create", entity: "payment_instrument", relationships: [], dependsOn: ["op2"], unknown: [], selected: true,
      fields: { currency: { value: currency, state: "stated", editable: true }, ...(settles ? { settles_into: { value: settles, state: "stated", editable: true }, settlement_mode: { value: "partial", state: "stated", editable: true } } : {}) } }) as unknown as Operation;
    for (const locale of ["zh-CN", "en"]) {
      const note = facilityNote(facility, [card("CNY"), card("USD", "CNY")], locale);
      const parsed = parseFacilityNote(note)!;
      expect(parsed).toMatchObject({ shared: true, availableCredit: "99251.30", availableCreditOn: "2026-12-02", installments: "present", cardCurrencies: ["CNY", "USD"], settlesInto: [null, "CNY"], settlementModes: [null, "partial"] });
      const [legacy] = await store.ledger.createAccounts([{ name: `Legacy ${locale}`, type: "credit_card", currency: "CNY", creditLimitCents: 17_000_000, note,
        cards: [{ currency: "CNY", label: "a" }, { currency: "USD", label: "b" }] }]);
      expect(await store.credit.backfillFromNotes()).toBe(1);
      expect(await store.credit.backfillFromNotes()).toBe(0);
      expect(await store.credit.forAccount(legacy.id)).toMatchObject({ source: "note", availableCredit: "99251.30", utilizedCredit: "70748.70", outstandingStatus: "unknown" });
      expect(db.exec("SELECT note FROM accounts WHERE id = ?", [legacy.id])[0].values[0][0]).toBe(note);
    }
    expect(parseFacilityNote("Joint account with my partner")).toBeNull();
  });
});
