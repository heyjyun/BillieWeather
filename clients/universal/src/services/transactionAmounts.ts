// Amount facts of one entry on this device, resolved with the shared resolver
// (packages/finance-core/src/amounts.ts, the port of Finance::Amounts::Resolver). Read-only.
import { minorToDecimalString } from "@billie/finance-core";
import { resolveAmounts, type AmountFacts, type AmountResolution, type BankPostingStatus, type RateSource, type SettlementStatus } from "../../../../packages/finance-core/src/amounts";
import { liveSql } from "./fxLedger";
import type { SqlDriver } from "./store";

const USER_ENTERED = new Set(["manual", "receipt", "recurring"]);

export type EntryStatus = "pending" | "posted" | "partially_settled" | "cancelled" | "reversed";

/** The one chip shown for an entry: cancelled/reversed, partially settled, pending (or unsettled), else posted. */
export function entryStatus(posting: string | null | undefined, settlement: string | null | undefined): EntryStatus {
  if (posting === "cancelled" || posting === "reversed") return posting;
  if (settlement === "partially_settled") return "partially_settled";
  if (posting === "pending" || settlement === "unsettled") return "pending";
  return "posted";
}

export interface EntryAmounts { resolution: AmountResolution; settledOn: string | null }

type FactRow = { remote_id:number|null; web_allocations:string|null; amount_cents: number; currency: string | null; original_amount: string | null; original_currency: string | null; entry_origin: string | null;
  bank_posting_status: string | null; settlement_status: string | null; settled_on: string | null };
type AllocationRow = { settled_amount: string; original_amount: string | null; settled_currency: string; settlement_date: string; effective_fx_rate: string | null;
  rate_from_currency: string | null; rate_source: string };

/** Null when the entry does not exist or the book has no lifecycle columns yet (before migration 0017). */
export async function entryAmounts(db: SqlDriver, id: number): Promise<EntryAmounts | null> {
  let row: FactRow | undefined;
  let allocations: AllocationRow[] = [];
  try {
    [row] = await db.select<FactRow>(`SELECT t.amount_cents,t.remote_id,e.settlement_allocations AS web_allocations,
        CASE WHEN e.transaction_id IS NOT NULL THEN e.currency ELSE COALESCE(NULLIF(t.currency,''), s.currency, a.currency) END AS currency,
        t.original_amount, t.original_currency, t.entry_origin, t.bank_posting_status, t.settlement_status, t.settled_on
      FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id LEFT JOIN fx_transaction_evidence e ON e.transaction_id=t.id LEFT JOIN statements s ON s.id=t.statement_id
      WHERE t.id=?`, [id]);
    if (!row) return null;
    allocations = await db.select<AllocationRow>(`SELECT sa.settled_amount, sa.original_amount, st.settled_currency, st.settlement_date, st.effective_fx_rate, st.rate_from_currency, st.rate_source
      FROM settlement_allocations sa JOIN settlements st ON st.id=sa.settlement_id WHERE sa.transaction_id=? AND st.status='confirmed' ORDER BY st.settlement_date, sa.id`, [id]);
  } catch {
    return null;
  }
  const facts: AmountFacts = {
    recorded: { amount: minorToDecimalString(Number(row.amount_cents), 2), currency: row.currency ?? null },
    original: row.original_currency ? { amount: row.original_amount ?? null, currency: row.original_currency } : null,
    user_entered: USER_ENTERED.has(String(row.entry_origin ?? "")),
    bank_posting_status: (row.bank_posting_status ?? "posted") as BankPostingStatus,
    settlement_status: (row.settlement_status ?? "not_required") as SettlementStatus,
    allocations: row.remote_id!==null && row.web_allocations ? JSON.parse(row.web_allocations) : allocations.map((a) => ({ settled_amount: String(a.settled_amount), settled_currency: a.settled_currency, original_amount: a.original_amount ?? null,
      settlement_date: a.settlement_date, rate: a.effective_fx_rate ?? null, rate_from: a.rate_from_currency ?? null, rate_source: a.rate_source as RateSource })),
  };
  try {
    return { resolution: resolveAmounts(facts), settledOn: row.settled_on ?? null };
  } catch {
    return null;
  }
}

/** {id => status} of live entries that are not plainly posted, for the "Pending" marker in lists. */
export async function unpostedEntries(db: SqlDriver): Promise<Map<number, EntryStatus>> {
  try {
    const rows = await db.select<{ id: number; bank_posting_status: string; settlement_status: string }>(`SELECT t.id, t.bank_posting_status, t.settlement_status FROM transactions t
      WHERE ${liveSql()} AND (t.bank_posting_status='pending' OR t.settlement_status IN ('unsettled','partially_settled'))`);
    return new Map(rows.map((r) => [Number(r.id), entryStatus(r.bank_posting_status, r.settlement_status)]));
  } catch {
    return new Map();
  }
}
