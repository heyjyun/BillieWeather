import { randomId } from "./ids";
import type { SqlDriver } from "./store";

/** Confirm an unsettled entry at its recorded amount. An existing allocation must be resolved separately. */
export async function postAsEntered(db: SqlDriver, id: number): Promise<boolean> {
  const event = randomId();
  const at = new Date().toISOString();
  const currency = "COALESCE(NULLIF(t.original_currency,''), CASE WHEN e.transaction_id IS NOT NULL THEN e.currency ELSE COALESCE(NULLIF(t.currency,''), s.currency, a.currency) END)";
  const results = await db.transaction([
    {
      sql: `INSERT INTO audit_events(uuid, at, actor, action, subject_type, subject_id, summary, changes)
        SELECT ?, ?, 'user', 'update', 'Transaction', CAST(t.id AS TEXT), 'Posted as entered',
          json_object('bank_posting_status',json_array(t.bank_posting_status,'posted'),
                      'settlement_status',json_array(t.settlement_status,'not_required'))
        FROM transactions t JOIN accounts a ON a.id=t.account_id JOIN statements s ON s.id=t.statement_id
        LEFT JOIN fx_transaction_evidence e ON e.transaction_id=t.id
        WHERE t.id=? AND t.deleted_at IS NULL AND t.settled_into_id IS NULL
          AND t.settlement_status='unsettled' AND t.bank_posting_status IN ('pending','posted')
          AND length(${currency})=3 AND t.settled_amount IS NULL
          AND NOT EXISTS (SELECT 1 FROM settlement_allocations WHERE transaction_id=t.id)`,
      params: [event, at, id],
    },
    {
      sql: `INSERT INTO account_currency_ledgers(account_id,currency_code,status,origin,created_at,updated_at)
        SELECT a.id, ${currency}, 'active', CASE WHEN a.currency=${currency} THEN 'primary' ELSE 'user' END, ?, ?
        FROM transactions t JOIN accounts a ON a.id=t.account_id JOIN statements s ON s.id=t.statement_id
        LEFT JOIN fx_transaction_evidence e ON e.transaction_id=t.id
        WHERE t.id=? AND EXISTS (SELECT 1 FROM audit_events WHERE uuid=?)
        ON CONFLICT(account_id,currency_code) DO NOTHING`,
      params: [at, at, id, event],
    },
    {
      sql: `UPDATE transactions SET bank_posting_status='posted', settlement_status='not_required',
        reconciliation_status='reconciled', updated_at=? WHERE id=? AND EXISTS (SELECT 1 FROM audit_events WHERE uuid=?)`,
      params: [at, id, event],
    },
    {
      sql: `UPDATE transaction_links SET status='rejected', decided_by='user'
        WHERE from_transaction_id=? AND link_type='pending_to_posted' AND status='suggested'
          AND EXISTS (SELECT 1 FROM audit_events WHERE uuid=?)`,
      params: [id, event],
    },
  ]);
  return results[0].rowsAffected === 1;
}
