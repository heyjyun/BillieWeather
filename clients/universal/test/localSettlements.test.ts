import { newStore } from "./helpers";
import { awaitBankSettlement, confirmLocalSettlement, rejectSettlementMatch, reverseLocalSettlement, settlementReview } from "../src/services/localSettlements";
import { entryAmounts } from "../src/services/transactionAmounts";
import { createBackup, restoreInto } from "../src/services/backup";

async function fixture() {
  const { store, db } = await newStore();
  db.exec("PRAGMA foreign_keys=ON");
  const sql = store.sql;
  await store.ledger.setBookCurrency("USD");
  const account = await store.ledger.createAccount({ name: "Test card", type: "credit_card", currency: "USD" });
  const make = async (cents: number) => (await store.ledger.createEntry({ kind: "expense", amountCents: cents, occurredOn: "2026-11-20", accountId: account.id, category: "Shopping", description: "Test shop" }))[0];
  const id = await make(1000);
  const source = await make(1200);
  expect((await settlementReview(sql, id)).markable).toBe(true);
  await awaitBankSettlement(sql, id);
  await sql.execute("UPDATE transactions SET original_amount='-10.00',original_currency='EUR' WHERE id=?", [id]);
  const statement = (await sql.execute("INSERT INTO statements(filename,currency,sha256,transaction_count,imported_at,source_format) VALUES ('test.csv','USD','synthetic-bank',1,'2026-11-21','csv')")).lastInsertId!;
  await sql.execute("UPDATE transactions SET statement_id=?,booked_on='2026-11-21' WHERE id=?", [statement, source]);
  return { store, db, sql, id, source, statement };
}

it("records a bank row exactly once, preserves original and evidence, and restores from a backup", async () => {
  const { store, db, sql, id, source, statement } = await fixture();
  const restored = await newStore();
  try {
    expect((await settlementReview(sql, id)).candidates.map(r => r.id)).toEqual([source]);
    const attempts = await Promise.allSettled([confirmLocalSettlement(sql, id, { source }), confirmLocalSettlement(sql, id, { source })]);
    expect(attempts.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect((await entryAmounts(sql, id))?.resolution.effective_rate).toMatchObject({ source: "derived", from: "EUR", to: "USD" });
    expect((await entryAmounts(sql, id))?.resolution.original.amount).toBe("-10.00");
    expect(await sql.select("SELECT settled_into_id,amount_cents FROM transactions WHERE id=?", [source])).toEqual([{ settled_into_id: id, amount_cents: -1200 }]);
    const edit = {
      kind: "expense" as const, accountId: (await store.ledger.entry(id)).accountId!,
      amountCents: 1000, occurredOn: "2026-11-20", category: "Shopping"
    };
    await expect(store.ledger.updateEntry(id, { ...edit, amountCents: 1100 })).rejects.toThrow();
    await expect(store.ledger.deleteEntries([id])).rejects.toThrow();
    await expect(store.removeStatement(statement)).rejects.toThrow();
    await restoreInto(restored.store.sql, await createBackup(sql));
    const st = (await settlementReview(restored.store.sql, id)).settlementId!;
    await reverseLocalSettlement(restored.store.sql, id, st);
    expect((await settlementReview(restored.store.sql, id)).candidates).toEqual([]);
    expect(await restored.store.sql.select("SELECT settled_into_id FROM transactions WHERE id=?", [source])).toEqual([{ settled_into_id: null }]);
    const step = (await store.history.state()).undo!;
    expect(await store.history.step("undo", step.id)).toBe("done");
    expect((await settlementReview(sql, id)).candidates).toHaveLength(1);
    expect(await store.history.step("redo", step.id)).toBe("done");
    expect((await settlementReview(sql, id)).settlementId).toBe(st);
    await store.ledger.updateEntry(id, { ...edit, note: "Metadata edit" });
  } finally { db.close(); restored.db.close(); }
});

it("remembers a rejected pair and records a separate exact manual amount with a disclosed rate and fee", async () => {
  const { db, sql, id, source } = await fixture();
  try {
    await rejectSettlementMatch(sql, id, source);
    await expect(confirmLocalSettlement(sql, id, { source })).rejects.toThrow();
    await expect(confirmLocalSettlement(sql, id, { amount: "-12", currency: "USD", on: "2026-02-31" })).rejects.toThrow();
    await expect(confirmLocalSettlement(sql, id, { amount: "12", currency: "USD", on: "2026-11-21" })).rejects.toThrow();
    await expect(confirmLocalSettlement(sql, id, { amount: "-12.3456", currency: "USD", on: "2026-11-21" })).rejects.toThrow();
    await confirmLocalSettlement(sql, id, { amount: "-12.34", currency: "USD", on: "2026-11-21", fee: "0.1200", rate: "1.212345678912" });
    expect(await sql.select("SELECT settled_amount,effective_fx_rate,rate_source,fee_amount FROM settlements")).toEqual([
      { settled_amount: "-12.34", effective_fx_rate: "1.212345678912", rate_source: "disclosed", fee_amount: "0.1200" }]);
    expect(await sql.select("SELECT settled_into_id FROM transactions WHERE id=?", [source])).toEqual([{ settled_into_id: null }]);
  } finally { db.close(); }
});

it("guards partial retries and reverses both members of a grouped settlement while retaining earlier cash", async () => {
  const { store, db, sql, id, source } = await fixture();
  try {
    const review = await settlementReview(sql, id);
    const first = { revision: review.revision, amount: "-4.80", originalPortion: "-4.00", currency: "USD", on: "2026-11-20" };
    await confirmLocalSettlement(sql, id, first);
    await expect(confirmLocalSettlement(sql, id, first)).rejects.toThrow("entry_changed");
    expect((await entryAmounts(sql, id))?.resolution.estimated?.amount).toBe("-6.00");
    const account = (await store.ledger.entry(id)).accountId!;
    const [other] = await store.ledger.createEntry({ kind: "expense", accountId: account, occurredOn: "2026-11-21", category: "Shopping", description: "Second", amountCents: 1000 });
    await awaitBankSettlement(sql, other);
    await sql.execute("UPDATE transactions SET amount_cents=-1720 WHERE id=?", [source]);
    const latest = await settlementReview(sql, id);
    const evidence = latest.bankRows.find(row => row.id === source)!;
    await confirmLocalSettlement(sql, id, {
      revision: latest.revision, statementRow: source, sourceRevision: evidence.revision, amount: "-7.20", currency: "USD", on: "2026-11-21",
      parts: [{ id: other, revision: latest.partners.find(p => p.id === other)!.revision, amount: "-10.00" }]
    });
    expect((await entryAmounts(sql, id))?.resolution.confirmed?.amount).toBe("-12.00");
    expect(await sql.select("SELECT settled_into_id FROM transactions WHERE id=?", [source])).toEqual([{ settled_into_id: id }]);
    const group = (await settlementReview(sql, other)).settlementId!;
    await reverseLocalSettlement(sql, other, group);
    expect((await entryAmounts(sql, id))?.resolution.settlement_status).toBe("partially_settled");
    expect((await entryAmounts(sql, id))?.resolution.confirmed?.amount).toBe("-4.80");
    expect((await entryAmounts(sql, other))?.resolution.settlement_status).toBe("unsettled");
    expect(await sql.select("SELECT settled_into_id FROM transactions WHERE id=?", [source])).toEqual([{ settled_into_id: null }]);
  } finally { db.close(); }
});
