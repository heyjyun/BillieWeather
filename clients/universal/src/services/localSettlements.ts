import { randomId } from "./ids";
import { convertFx, type FxSnapshot, isIsoDate, minorToDecimalString, valuationCurrencies } from "@billie/finance-core";
import { sha256Hex } from "../../../../packages/finance-core/src/importer";
import { deriveRate } from "../../../../packages/finance-core/src/amounts";
import { decimalToStorageCents } from "./fxLedger";
import { FxCache } from "./fxCache";
import { recordingDriver } from "./history/history";
import type { SqlDriver, SqlStatement } from "./store";

/** Confirm an unsettled entry at its recorded amount. An existing allocation must be resolved separately. */
export async function postAsEntered(db: SqlDriver, id: number): Promise<boolean> {
  const event = randomId();
  const at = new Date().toISOString();
  const currency = "COALESCE(NULLIF(t.original_currency,''), CASE WHEN e.transaction_id IS NOT NULL THEN e.currency ELSE COALESCE(NULLIF(t.currency,''), s.currency, a.currency) END)";
  const results = await recordingDriver(db, "link").transaction([
    {
      sql: `INSERT INTO audit_events(uuid, at, actor, action, subject_type, subject_id, summary, changes)
        SELECT ?, ?, 'user', 'update', 'Transaction', CAST(t.id AS TEXT), 'Posted as entered',
          json_object('bank_posting_status',json_array(t.bank_posting_status,'posted'),
                      'settlement_status',json_array(t.settlement_status,'not_required'))
        FROM transactions t JOIN accounts a ON a.id=t.account_id JOIN statements s ON s.id=t.statement_id
        LEFT JOIN fx_transaction_evidence e ON e.transaction_id=t.id
        WHERE t.id=? AND t.remote_id IS NULL AND t.deleted_at IS NULL AND t.settled_into_id IS NULL
          AND t.settlement_status='unsettled' AND t.bank_posting_status IN ('pending','posted')
          AND length(${currency})=3 AND t.settled_amount IS NULL
          AND NOT EXISTS (SELECT 1 FROM settlement_allocations sa JOIN settlements st ON st.id=sa.settlement_id WHERE sa.transaction_id=t.id AND st.status='confirmed')`,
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

type Fact = {
  id: number; account: number; cents: number; origin: string; currency: string | null; original: string | null;
  originalCurrency: string | null; day: string; description: string; merchant: number | null; merchantKey: string; reference: string | null
};
const facts = `SELECT t.id, t.account_id AS account, t.amount_cents AS cents,t.entry_origin AS origin,
  CASE WHEN e.transaction_id IS NOT NULL THEN e.currency ELSE COALESCE(NULLIF(t.currency,''),s.currency,a.currency) END AS currency,
  t.original_amount AS original,t.original_currency AS originalCurrency,t.booked_on AS day,t.description,
  t.merchant_id AS merchant, lower(trim(coalesce(nullif(t.normalized_merchant,''),t.description))) AS merchantKey,t.bank_reference AS reference
  FROM transactions t JOIN accounts a ON a.id=t.account_id JOIN statements s ON s.id=t.statement_id
  LEFT JOIN fx_transaction_evidence e ON e.transaction_id=t.id
  WHERE t.remote_id IS NULL AND a.archived_at IS NULL AND t.deleted_at IS NULL AND t.settled_into_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM settings loan WHERE loan.key GLOB 'loan_repayment:*' AND json_valid(loan.value) AND
      (json_extract(loan.value,'$.pendingUuid')=t.uuid OR EXISTS(SELECT 1 FROM json_each(loan.value,'$.created') WHERE value=t.uuid)))
    AND NOT EXISTS (SELECT 1 FROM settlement_allocations sa JOIN settlements st ON st.id=sa.settlement_id
      WHERE sa.transaction_id=t.id AND st.status='confirmed')`;
const pending = facts + ` AND t.settlement_status='unsettled' AND t.bank_posting_status IN ('pending','posted') AND t.settled_amount IS NULL AND t.id=?`;
const canMark = facts + ` AND t.id=? AND t.bank_posting_status='posted' AND t.settlement_status='not_required'
  AND t.settled_amount IS NULL AND t.entry_origin='manual' AND s.source_format='manual' AND t.kind IN ('income','expense')
  AND t.recurring_rule_id IS NULL AND NOT EXISTS (SELECT 1 FROM transaction_links
    WHERE status='confirmed' AND (from_transaction_id=t.id OR to_transaction_id=t.id))`;
export async function awaitBankSettlement(db: SqlDriver, id: number) {
  const at = new Date().toISOString();
  await recordingDriver(db, "link").transaction([requireRow(canMark, [id]),
  { sql: "UPDATE transactions SET bank_posting_status='pending',settlement_status='unsettled',reconciliation_status='unreconciled',updated_at=? WHERE id=?", params: [at, id] },
  audit(id, "Awaiting bank settlement", {}, at)]);
}
const bank = facts + ` AND t.settlement_status='not_required' AND t.bank_posting_status='posted' AND s.source_format<>'manual'
  AND t.recurring_rule_id IS NULL AND NOT EXISTS (SELECT 1 FROM recurring_match_members WHERE transaction_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM transaction_links WHERE status='confirmed' AND (from_transaction_id=t.id OR to_transaction_id=t.id))
  AND NOT EXISTS (SELECT 1 FROM transaction_links WHERE link_type='pending_to_posted' AND status='rejected' AND from_transaction_id=? AND to_transaction_id=t.id)
  AND t.account_id=? AND t.booked_on BETWEEN date(?,'-1 day') AND date(?,'+10 days') AND t.id<>?`;

function scaled(text: string, decimals: number): bigint {
  const pattern = new RegExp(`^(-?)([0-9]{1,14})(?:\\.([0-9]{1,${decimals}}))?$`);
  const match = pattern.exec(text);
  if (!match) throw new Error("invalid_decimal");
  return BigInt(match[1] + match[2] + (match[3] ?? "").padEnd(decimals, "0"));
}
function recorded(entry: Fact) {
  if (!Number.isSafeInteger(entry.cents)) throw new Error("invalid_amount");
  return minorToDecimalString(entry.cents, 2);
}
function original(entry: Fact) {
  if (entry.originalCurrency) return { amount: entry.original, currency: entry.originalCurrency };
  if (["manual", "recurring", "receipt"].includes(entry.origin)) return { amount: recorded(entry), currency: entry.currency };
  return { amount: null, currency: null };
}
function plausible(entry: Fact, row: Fact, sheet: FxSnapshot | null) {
  const outstanding = original(entry);
  if (!outstanding.amount || !row.currency || !outstanding.currency || !row.cents || Math.sign(entry.cents) !== Math.sign(row.cents)) return false;
  if (row.currency === outstanding.currency) return scaled(outstanding.amount, 4) === scaled(recorded(row), 4);
  const expected = convertFx(outstanding.amount, outstanding.currency, row.currency, entry.day, sheet).converted_amount;
  if (expected !== null) {
    const market = scaled(expected, 12);
    const difference = scaled(recorded(row), 12) - market;
    const abs = (value: bigint) => value < 0n ? -value : value;
    return market !== 0n && abs(difference) * 100n <= abs(market) * 5n;
  }
  if (entry.merchant && row.merchant) return entry.merchant === row.merchant;
  return Boolean(entry.merchantKey && row.merchantKey && (entry.merchantKey.startsWith(row.merchantKey) || row.merchantKey.startsWith(entry.merchantKey)));
}
function bankParams(entry: Fact) { return [entry.id, entry.account, entry.day, entry.day, entry.id]; }
const reversible = `SELECT st.id,st.source_transaction_id AS source FROM settlements st JOIN settlement_allocations sa ON sa.settlement_id=st.id
  JOIN transactions t ON t.id=sa.transaction_id WHERE t.id=? AND t.deleted_at IS NULL AND t.remote_id IS NULL
  AND st.remote_id IS NULL AND st.status='confirmed' AND t.settlement_status='settled'
  AND (SELECT count(*) FROM settlement_allocations WHERE settlement_id=st.id)=1
  AND (SELECT count(*) FROM settlement_allocations x JOIN settlements y ON y.id=x.settlement_id WHERE x.transaction_id=t.id AND y.status='confirmed')=1`;

export async function settlementReview(db: SqlDriver, id: number) {
  const [entry] = await db.select<Fact>(pending, [id]);
  const [settlement] = await db.select<{ id: number }>(reversible, [id]);
  const rows = entry ? await db.select<Fact>(bank + " ORDER BY t.booked_on,t.id", bankParams(entry)) : [];
  const sheet = entry && rows.length ? await new FxCache(db).asOf(entry.day) : null;
  const markable = !entry && !settlement && (await db.select(canMark, [id])).length > 0;
  return {
    markable, editable: !!entry, settlementId: settlement?.id, candidates: entry ? rows.filter(row => plausible(entry, row, sheet)).map(row => ({
      id: row.id, description: row.description, day: row.day, currency: row.currency!, amount: recorded(row),
    })) : []
  };
}

function requireRow(query: string, params: unknown[]): SqlStatement {
  return { sql: `UPDATE history_state SET conflict=NOT EXISTS (${query}) WHERE id=1`, params };
}
// Recheck every observed financial fact and eligibility predicate inside the writer's transaction.
function unchanged(query: string, params: unknown[], row: Fact) {
  const keys = Object.keys(row);
  return requireRow(`SELECT 1 FROM (${query}) WHERE ${keys.map(k => k + " IS ?").join(" AND ")}`, [...params, ...Object.values(row)]);
}
function pair(entry: number, source: number, status: "confirmed" | "rejected", at: string): SqlStatement {
  return {
    sql: `INSERT INTO transaction_links(uuid,link_type,from_transaction_id,to_transaction_id,status,decided_by,created_at)
    VALUES (?,'pending_to_posted',?,?,?,'user',?) ON CONFLICT(link_type,from_transaction_id,to_transaction_id)
    DO UPDATE SET status=excluded.status,decided_by='user'`, params: [randomId(), entry, source, status, at]
  };
}
function audit(id: number, summary: string, details: Record<string, unknown>, at: string): SqlStatement {
  return {
    sql: `INSERT INTO audit_events(uuid,at,actor,action,subject_type,subject_id,summary,changes)
    VALUES (?,?,'user','update','Transaction',?,?,?)`, params: [randomId(), at, String(id), summary, JSON.stringify(details)]
  };
}
async function matchFacts(db: SqlDriver, id: number, source?: number) {
  const [entry] = await db.select<Fact>(pending, [id]);
  if (!entry) throw new Error("entry_changed");
  const checks = [unchanged(pending, [id], entry)];
  let row: Fact | undefined;
  if (source !== undefined) {
    const query = bank + " AND t.id=?";
    const params = [...bankParams(entry), source];
    [row] = await db.select<Fact>(query, params);
    if (!row || !plausible(entry, row, await new FxCache(db).asOf(entry.day))) throw new Error("source_changed");
    checks.push(unchanged(query, params, row));
  }
  return { entry, row, checks };
}

export async function rejectSettlementMatch(db: SqlDriver, id: number, source: number) {
  const { checks } = await matchFacts(db, id, source);
  const at = new Date().toISOString();
  await recordingDriver(db, "link").transaction([...checks, pair(id, source, "rejected", at), audit(id, "Rejected settlement match", { source }, at)]);
}

export type ManualSettlement = { amount: string; currency: string; on: string; rate?: string; fee?: string };
export async function confirmLocalSettlement(db: SqlDriver, id: number, input: ManualSettlement | { source: number }) {
  const source = "source" in input ? input.source : undefined;
  const { entry, row, checks } = await matchFacts(db, id, source);
  const values: ManualSettlement = "source" in input ? { amount: recorded(row!), currency: row!.currency!, on: row!.day } : input;
  const { amount, currency, on } = values;
  const fee = values.fee || null;
  const entered = original(entry);
  const signed = scaled(amount, 4);
  decimalToStorageCents(amount);
  if (!signed || (signed < 0n) !== (entry.cents < 0) || !valuationCurrencies.includes(currency) || !isIsoDate(on) ||
    (fee !== null && scaled(fee, 4) < 0n)) throw new Error("invalid_settlement");
  if (values.rate && (scaled(values.rate, 12) <= 0n || !entered.currency || currency === entered.currency)) throw new Error("invalid_rate");
  const rate = values.rate || deriveRate({ settled_amount: amount, original_amount: entered.amount, settled_currency: currency, original_currency: entered.currency, fee_amount: fee });
  const uuid = randomId();
  const at = new Date().toISOString();
  // Match the recorder's generation so retrying an old source cannot claim its bank posting twice.
  let identity = "manual:" + id + ":" + uuid;
  if (row) {
    const generationQuery = "SELECT count(*) AS n FROM settlements WHERE source_transaction_id=? AND status='reversed'";
    const [{ n }] = await db.select<{ n: number }>(generationQuery, [row.id]);
    checks.push(requireRow(`SELECT 1 FROM (${generationQuery}) WHERE n=?`, [row.id, n]));
    identity = "row:" + row.id + ":" + n;
  }
  const units = signed < 0n ? -signed : signed;
  const fixedAmount = (signed < 0n ? "-" : "") + (units / 10000n) + "." + String(units % 10000n).padStart(4, "0");
  const fingerprint = await sha256Hex(new TextEncoder().encode([entry.account, currency, fixedAmount, on, identity].join("|")));
  const writes: SqlStatement[] = [...checks,
  {
    sql: `INSERT INTO account_currency_ledgers(account_id,currency_code,status,origin,created_at,updated_at)
      SELECT id,?,'active',CASE WHEN currency=? THEN 'primary' ELSE 'posting' END,?,? FROM accounts WHERE id=? ON CONFLICT(account_id,currency_code) DO NOTHING`, params: [currency, currency, at, at, entry.account]
  },
  requireRow("SELECT 1 FROM account_currency_ledgers WHERE account_id=? AND currency_code=? AND status='active'", [entry.account, currency]),
  {
    sql: `INSERT INTO settlements(uuid,account_id,account_currency_ledger_id,settled_amount,settled_currency,settlement_date,
      effective_fx_rate,rate_from_currency,rate_source,fee_amount,source_transaction_id,bank_reference,fingerprint,created_at,updated_at)
      SELECT ?,account_id,id,?,?,?,?,?,?,?,?,?,?,?,? FROM account_currency_ledgers WHERE account_id=? AND currency_code=?`,
    params: [uuid, amount, currency, on, rate, rate ? entered.currency : null, values.rate ? "disclosed" : rate ? "derived" : "none", fee, source ?? null, row?.reference ?? null, fingerprint, at, at, entry.account, currency]
  },
  {
    sql: `INSERT INTO settlement_allocations(settlement_id,transaction_id,settled_amount,original_amount,created_at,updated_at)
      SELECT id,?,?,?,?,? FROM settlements WHERE uuid=?`, params: [id, amount, entered.amount, at, at, uuid]
  },
  {
    sql: `UPDATE transactions SET settled_amount=?,settled_currency=?,settled_on=?,bank_posting_status='posted',settlement_status='settled',
      reconciliation_status='reconciled',updated_at=? WHERE id=?`, params: [amount, currency, on, at, id]
  },
  ];
  if (row) writes.push({ sql: "UPDATE transactions SET settled_into_id=?,reconciliation_status='reconciled',updated_at=? WHERE id=?", params: [id, at, row.id] }, pair(id, row.id, "confirmed", at));
  writes.push({
    sql: `UPDATE transaction_links SET status='rejected',decided_by='user' WHERE status='suggested' AND link_type='pending_to_posted'
    AND (from_transaction_id=? OR to_transaction_id=?)`, params: [id, source ?? null]
  }, audit(id, "Confirmed settlement", { uuid, amount, currency, on, source }, at));
  await recordingDriver(db, "link").transaction(writes);
}

export async function reverseLocalSettlement(db: SqlDriver, id: number, settlementId: number) {
  const [st] = await db.select<{ id: number; source: number | null }>(reversible, [id]);
  if (st?.id !== settlementId) throw new Error("settlement_changed");
  const at = new Date().toISOString();
  const writes: SqlStatement[] = [requireRow(`SELECT 1 FROM (${reversible}) WHERE id=? AND source IS ?`, [id, settlementId, st.source]),
  { sql: "UPDATE settlements SET status='reversed',updated_at=? WHERE id=?", params: [at, settlementId] },
  {
    sql: `UPDATE transactions SET settled_amount=NULL,settled_currency=NULL,settled_on=NULL,settlement_status='unsettled',
      bank_posting_status='pending',reconciliation_status='unreconciled',updated_at=? WHERE id=?`, params: [at, id]
  }];
  if (st.source !== null) writes.push(requireRow("SELECT 1 FROM transactions WHERE id=? AND settled_into_id=?", [st.source, id]),
    { sql: "UPDATE transactions SET settled_into_id=NULL,updated_at=? WHERE id=?", params: [at, st.source] }, pair(id, st.source, "rejected", at));
  await recordingDriver(db, "link").transaction([...writes, audit(id, "Reversed settlement", { settlementId }, at)]);
}

/** A local posted amount or its bank evidence must be reversed before it can be rewritten or removed. */
export function protectLocalSettlement(query: string, params: unknown[]): SqlStatement {
  return {
    sql: `UPDATE history_state SET conflict=EXISTS (
    SELECT 1 FROM settlements st JOIN settlement_allocations sa ON sa.settlement_id=st.id JOIN (${query}) target
      ON target.id=sa.transaction_id OR target.id=st.source_transaction_id
    WHERE st.status='confirmed' AND st.remote_id IS NULL) WHERE id=1`, params
  };
}
