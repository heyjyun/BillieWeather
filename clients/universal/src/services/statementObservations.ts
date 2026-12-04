import type { FinanceStore } from "./store";

export type StatementObservation = {id:number; filename:string; day:string; cents:number};
// Only the latest dated cash statement may offer a balance. An undated or newer
// incomplete statement prevents the older observation from appearing current.
export function statementObservations(store: FinanceStore, today: string) {
  return store.sql.select<StatementObservation>(`
    WITH dated AS (
      SELECT s.*,COALESCE(s.closing_balance_on,(SELECT MAX(t.booked_on) FROM transactions t WHERE t.statement_id=s.id)) AS observed
      FROM statements s WHERE s.account_id IS NOT NULL
    ), ranked AS (
      SELECT dated.*,ROW_NUMBER() OVER (PARTITION BY account_id ORDER BY observed IS NULL DESC,observed DESC,id DESC) AS rank FROM dated
    )
    SELECT a.id,r.filename,r.closing_balance_on AS day,r.closing_balance_cents AS cents
    FROM ranked r JOIN accounts a ON a.id=r.account_id WHERE rank=1 AND a.archived_at IS NULL AND a.account_type IN ('checking','savings')
    AND r.currency=a.currency AND r.closing_balance_cents IS NOT NULL AND r.closing_balance_on=r.observed AND r.observed<=?
    AND (a.balance_snapshot=0 OR a.opening_balance_on<=r.observed)
    AND (a.opening_balance_source='unknown' OR r.closing_balance_cents<>a.opening_balance_cents+
      (SELECT COALESCE(SUM(t.amount_cents),0) FROM transactions t WHERE t.account_id=a.id AND t.deleted_at IS NULL
      AND t.booked_on<=r.observed AND (a.balance_snapshot=0 OR t.booked_on>a.opening_balance_on)))`,[today]);
}

export type CoverageStatus = "complete" | "partial" | "missing" | "not_due" | "unknown" | "not_applicable";
export type AccountCoverage = { id: number; name: string; institution: string | null; last4: string | null; months: Array<{ month: string; status: CoverageStatus }> };

// Account types whose institutions issue periodic statements or support a sync cadence at all; cash,
// payment-app, receivable and "other" accounts are hand-tracked and have no coverage concept (financial-
// data-hub-20261203 §10.2: "do not assume every account has monthly statement cycles" — these simply
// never get a cycle, applicable ones aren't assumed to be monthly either, see below).
const COVERAGE_APPLICABLE_TYPES = new Set(["checking", "savings", "credit_card", "loan", "investment"]);

function monthsBetween(from: string, to: string): string[] {
  const [fromYear, fromMonth] = from.split("-").map(Number);
  const [toYear, toMonth] = to.split("-").map(Number);
  const months: string[] = [];
  for (let cursor = fromYear * 12 + (fromMonth - 1); cursor <= toYear * 12 + (toMonth - 1); cursor++) {
    months.push(`${Math.floor(cursor / 12)}-${String((cursor % 12) + 1).padStart(2, "0")}`);
  }
  return months;
}

/**
 * Per-account, per-month coverage for the §10.2 Account Data Coverage Matrix, over the closed interval
 * [from, to] (each "YYYY-MM"). A month is "complete" when a real (non-manual) statement's closing date
 * (or import date, if no closing date) falls in it; "partial" when only loose transactions do; "missing"
 * when neither does for a month that's over and the account was open; "not_due" for the current month in
 * progress; "unknown" when the account could have a cycle but has never had a single real statement or a
 * configured statement day, so there is no basis to call a gap "missing" rather than just an uncommon
 * cadence; "not_applicable" before the account existed, after it closed, or for a type with no coverage
 * concept at all.
 */
export async function accountCoverage(store: FinanceStore, from: string, to: string, today: string): Promise<AccountCoverage[]> {
  const accounts = await store.sql.select<{ id: number; name: string; institution: string | null; last4: string | null; account_type: string; created_at: string; archived_at: string | null; statement_day: number | null }>(
    "SELECT id, name, institution, last4, account_type, created_at, archived_at, statement_day FROM accounts ORDER BY sort_order, id");
  const statementRows = await store.sql.select<{ account_id: number; period: string }>(
    "SELECT account_id, substr(COALESCE(closing_balance_on, imported_at), 1, 7) AS period FROM statements WHERE account_id IS NOT NULL AND COALESCE(source_format, '') <> 'manual'");
  const transactionRows = await store.sql.select<{ account_id: number; period: string }>(
    "SELECT account_id, substr(booked_on, 1, 7) AS period FROM transactions WHERE deleted_at IS NULL AND account_id IS NOT NULL");

  const statementPeriods = new Map<number, Set<string>>();
  for (const row of statementRows) {
    const set = statementPeriods.get(row.account_id) ?? new Set<string>();
    set.add(row.period);
    statementPeriods.set(row.account_id, set);
  }
  const transactionPeriods = new Map<number, Set<string>>();
  for (const row of transactionRows) {
    const set = transactionPeriods.get(row.account_id) ?? new Set<string>();
    set.add(row.period);
    transactionPeriods.set(row.account_id, set);
  }

  const currentMonth = today.slice(0, 7);
  const months = monthsBetween(from, to);
  return accounts.map((account) => {
    const applicable = COVERAGE_APPLICABLE_TYPES.has(account.account_type);
    const createdMonth = account.created_at.slice(0, 7);
    const archivedMonth = account.archived_at ? account.archived_at.slice(0, 7) : null;
    const everHadStatement = statementPeriods.has(account.id);
    return {
      id: account.id, name: account.name, institution: account.institution, last4: account.last4,
      months: months.map((month) => {
        let status: CoverageStatus;
        if (!applicable || month < createdMonth || (archivedMonth !== null && month > archivedMonth)) status = "not_applicable";
        else if (month === currentMonth) status = "not_due";
        else if (statementPeriods.get(account.id)?.has(month)) status = "complete";
        else if (transactionPeriods.get(account.id)?.has(month)) status = "partial";
        else if (!everHadStatement && account.statement_day === null) status = "unknown";
        else status = "missing";
        return { month, status };
      }),
    };
  });
}

export type AccountEvidence = { id: number; lastEntryOn: string | null; lastAdjustmentOn: string | null; statementOn: string | null; statementMatches: boolean; imported: boolean };
// Dates behind each account's balance, for the Accounts table. Read-only. A statement confirms a
// balance only when the latest dated statement (same rule as above) equals the ledger on its date.
export async function accountEvidence(store: FinanceStore, today: string): Promise<Map<number, AccountEvidence>> {
  const dates = await store.sql.select<{ id: number; last_entry_on: string | null; last_adjustment_on: string | null; imported: number }>(`
    SELECT a.id,
      (SELECT MAX(t.booked_on) FROM transactions t WHERE t.account_id=a.id AND t.deleted_at IS NULL) AS last_entry_on,
      (SELECT MAX(t.booked_on) FROM transactions t WHERE t.account_id=a.id AND t.deleted_at IS NULL AND t.kind='adjustment' AND t.booked_on<=?) AS last_adjustment_on,
      EXISTS(SELECT 1 FROM statements s WHERE s.account_id=a.id AND COALESCE(s.source_format,'')<>'manual') AS imported
    FROM accounts a`, [today]);
  const statements = await store.sql.select<{ id: number; day: string; matches: number }>(`
    WITH dated AS (
      SELECT s.*,COALESCE(s.closing_balance_on,(SELECT MAX(t.booked_on) FROM transactions t WHERE t.statement_id=s.id)) AS observed
      FROM statements s WHERE s.account_id IS NOT NULL
    ), ranked AS (
      SELECT dated.*,ROW_NUMBER() OVER (PARTITION BY account_id ORDER BY observed IS NULL DESC,observed DESC,id DESC) AS rank FROM dated
    )
    SELECT a.id,r.closing_balance_on AS day,
      CASE WHEN r.closing_balance_cents=a.opening_balance_cents+(SELECT COALESCE(SUM(t.amount_cents),0) FROM transactions t WHERE t.account_id=a.id AND t.deleted_at IS NULL
        AND t.booked_on<=r.observed AND (a.balance_snapshot=0 OR t.booked_on>a.opening_balance_on)) THEN 1 ELSE 0 END AS matches
    FROM ranked r JOIN accounts a ON a.id=r.account_id WHERE rank=1 AND a.account_type IN ('checking','savings')
    AND r.currency=a.currency AND r.closing_balance_cents IS NOT NULL AND r.closing_balance_on=r.observed AND r.observed<=?
    AND a.opening_balance_source<>'unknown' AND (a.balance_snapshot=0 OR a.opening_balance_on<=r.observed)`, [today]);
  const byId = new Map(statements.map((row) => [Number(row.id), row]));
  return new Map(dates.map((row) => {
    const statement = byId.get(Number(row.id));
    return [Number(row.id), { id: Number(row.id), lastEntryOn: row.last_entry_on, lastAdjustmentOn: row.last_adjustment_on,
      statementOn: statement?.day ?? null, statementMatches: Number(statement?.matches) === 1, imported: Number(row.imported) === 1 }];
  }));
}
