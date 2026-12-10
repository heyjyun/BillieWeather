// Verification lead vl2: adversarial cases for decf7c89 (PWA-199 device half: settlement reversal memory).
// Copy to clients/universal/test/ in an export of decf7c89 or later and run:
//   npx vitest run test/decf7c89_settlement_reversal.test.ts
import { newStore } from "./helpers";
import { awaitBankSettlement, confirmLocalSettlement, reverseLocalSettlement, settlementReview } from "../src/services/localSettlements";
import { createBackup, restoreInto } from "../src/services/backup";

async function fixture() {
  const { store, db } = await newStore();
  db.exec("PRAGMA foreign_keys=ON");
  const sql = store.sql;
  await store.ledger.setBookCurrency("USD");
  const account = await store.ledger.createAccount({ name: "Synthetic card", type: "credit_card", currency: "USD" });
  const [id] = await store.ledger.createEntry({ kind: "expense", amountCents: 1000, occurredOn: "2026-11-20", accountId: account.id, category: "Shopping", description: "Synthetic shop" });
  await awaitBankSettlement(sql, id);
  await sql.execute("UPDATE transactions SET original_amount='-10.00',original_currency='EUR' WHERE id=?", [id]);
  return { store, db, sql, id };
}
const lifecycle = (sql: Awaited<ReturnType<typeof fixture>>["sql"], id: number) =>
  sql.select("SELECT bank_posting_status,settlement_status,reconciliation_status,settled_amount FROM transactions WHERE id=?", [id]);

describe("vl2 decf7c89: settlement reversal memory", () => {
  it("reversing the FINAL allocation while an earlier partial one remains leaves the entry partially settled, not settled", async () => {
    const { db, sql, id } = await fixture();
    try {
      let review = await settlementReview(sql, id);
      await confirmLocalSettlement(sql, id, { revision: review.revision, amount: "-4.80", originalPortion: "-4.00", currency: "USD", on: "2026-11-20" });
      review = await settlementReview(sql, id);
      await confirmLocalSettlement(sql, id, { revision: review.revision, amount: "-7.20", currency: "USD", on: "2026-11-22" });
      const ids = (await settlementReview(sql, id)).settlementIds!;
      const finalId = ids[ids.length - 1];
      const rows = await sql.select<{ settlement_id: number; final: number }>("SELECT settlement_id, final FROM settlement_allocations WHERE transaction_id=? ORDER BY id", [id]);
      expect(rows.map((r) => r.final)).toEqual([0, 1]);
      await reverseLocalSettlement(sql, id, rows[1].settlement_id ?? finalId);
      expect(await lifecycle(sql, id)).toEqual([{ bank_posting_status: "pending", settlement_status: "partially_settled", reconciliation_status: "reconciled", settled_amount: "-4.8000" }]);
      // and the last one reversed: back to what the entry was before its first settlement
      await reverseLocalSettlement(sql, id, rows[0].settlement_id);
      expect(await lifecycle(sql, id)).toEqual([{ bank_posting_status: "pending", settlement_status: "unsettled", reconciliation_status: "unreconciled", settled_amount: null }]);
    } finally { db.close(); }
  });

  it("the remembered lifecycle survives a backup and restore, and the restored book reverses to it", async () => {
    const { db, sql, id } = await fixture();
    const restored = await newStore();
    try {
      await sql.execute("UPDATE transactions SET bank_posting_status='posted' WHERE id=?", [id]);
      const review = await settlementReview(sql, id);
      await confirmLocalSettlement(sql, id, { revision: review.revision, amount: "-12.00", currency: "USD", on: "2026-11-21" });
      const before = await sql.select<{ final: number; prior_lifecycle: string }>("SELECT final, prior_lifecycle FROM settlement_allocations WHERE transaction_id=?", [id]);
      expect(before[0].final).toBe(1);
      expect(JSON.parse(before[0].prior_lifecycle)).toMatchObject({ bank_posting_status: "posted", settlement_status: "unsettled" });
      await restoreInto(restored.store.sql, await createBackup(sql));
      const after = await restored.store.sql.select<{ final: number; prior_lifecycle: string }>("SELECT final, prior_lifecycle FROM settlement_allocations");
      expect(after).toEqual(before);
      const rid = (await restored.store.sql.select<{ id: number }>("SELECT transaction_id AS id FROM settlement_allocations"))[0].id;
      await reverseLocalSettlement(restored.store.sql, rid, (await settlementReview(restored.store.sql, rid)).settlementId!);
      expect(await lifecycle(restored.store.sql, rid)).toEqual([{ bank_posting_status: "posted", settlement_status: "unsettled", reconciliation_status: "unreconciled", settled_amount: null }]);
    } finally { db.close(); restored.db.close(); }
  });

  it("a hand-edited prior_lifecycle naming an impossible state falls back to awaiting the bank", async () => {
    const { db, sql, id } = await fixture();
    try {
      const review = await settlementReview(sql, id);
      await confirmLocalSettlement(sql, id, { revision: review.revision, amount: "-12.00", currency: "USD", on: "2026-11-21" });
      await sql.execute("UPDATE settlement_allocations SET prior_lifecycle=? WHERE transaction_id=?", [JSON.stringify({ bank_posting_status: "posted", settlement_status: "settled", reconciliation_status: "reconciled" }), id]);
      await reverseLocalSettlement(sql, id, (await settlementReview(sql, id)).settlementId!);
      expect(await lifecycle(sql, id)).toEqual([{ bank_posting_status: "pending", settlement_status: "unsettled", reconciliation_status: "unreconciled", settled_amount: null }]);
    } finally { db.close(); }
  });
});
