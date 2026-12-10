import { randomId } from "./ids";
import { convertFx, currencyExponent, type FxSnapshot, isIsoDate, minorToDecimalString, valuationCurrencies } from "@billie/finance-core";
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
  id: number; account: number; cents: number; allocations: string; status: string; origin: string; currency: string | null; original: string | null;
  originalCurrency: string | null; day: string; description: string; merchant: number | null; merchantKey: string; reference: string | null
};
const facts = `SELECT t.id, t.account_id AS account, t.amount_cents AS cents,t.entry_origin AS origin,t.settlement_status AS status,
  (SELECT json_group_array(json_object('id',s0.id,'amount',x.settled_amount,'portion',x.original_amount,'currency',s0.settled_currency,'on',s0.settlement_date,'final',x.final))
   FROM settlement_allocations x JOIN settlements s0 ON s0.id=x.settlement_id WHERE x.transaction_id=t.id AND s0.status='confirmed') AS allocations,
  CASE WHEN e.transaction_id IS NOT NULL THEN e.currency ELSE COALESCE(NULLIF(t.currency,''),s.currency,a.currency) END AS currency,
  t.original_amount AS original,t.original_currency AS originalCurrency,t.booked_on AS day,t.description,
  t.merchant_id AS merchant, lower(trim(coalesce(nullif(t.normalized_merchant,''),t.description))) AS merchantKey,t.bank_reference AS reference
  FROM transactions t JOIN accounts a ON a.id=t.account_id JOIN statements s ON s.id=t.statement_id
  LEFT JOIN fx_transaction_evidence e ON e.transaction_id=t.id
  WHERE t.remote_id IS NULL AND a.archived_at IS NULL AND t.deleted_at IS NULL AND t.settled_into_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM settings loan WHERE loan.key GLOB 'loan_repayment:*' AND json_valid(loan.value) AND
      (json_extract(loan.value,'$.pendingUuid')=t.uuid OR EXISTS(SELECT 1 FROM json_each(loan.value,'$.created') WHERE value=t.uuid)))
    AND NOT EXISTS (SELECT 1 FROM settlement_allocations sa JOIN settlements st ON st.id=sa.settlement_id
      WHERE sa.transaction_id=t.id AND st.status='confirmed' AND st.remote_id IS NOT NULL)`;
const pending = facts + ` AND t.settlement_status IN ('unsettled','partially_settled') AND t.bank_posting_status IN ('pending','posted') AND t.id=?`;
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
type Allocation = { id: number; amount: string; portion: string | null; currency: string; on: string; final: number | null };

// What a reversal puts back (PWA-199, the website's Finance::Lifecycle.unsettled!): the lifecycle an entry had before
// its first settlement, or awaiting the bank when that was never recorded (allocations from before migration 0039).
type Lifecycle = { bank_posting_status: string; settlement_status: string; reconciliation_status: string };
const AWAITING: Lifecycle = { bank_posting_status: "pending", settlement_status: "unsettled", reconciliation_status: "unreconciled" };
const UNSETTLED_PAIRS = ["posted/not_required", "pending/not_required", "pending/unsettled", "posted/unsettled",
  "cancelled/not_required", "cancelled/unsettled", "reversed/not_required"];
export function unsettledLifecycle(prior: string | null): Lifecycle {
  let recorded: Partial<Lifecycle> = {};
  try { const parsed = prior ? JSON.parse(prior) : null; if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) recorded = parsed; } catch { /* unreadable: as never recorded */ }
  const pick = (key: keyof Lifecycle) => typeof recorded[key] === "string" ? recorded[key]! : AWAITING[key];
  let state: Lifecycle = { bank_posting_status: pick("bank_posting_status"), settlement_status: pick("settlement_status"), reconciliation_status: pick("reconciliation_status") };
  if (!UNSETTLED_PAIRS.includes(state.bank_posting_status + "/" + state.settlement_status)) state = { ...AWAITING };
  if (!(state.reconciliation_status === "reconciled" && state.settlement_status === "not_required")) state.reconciliation_status = "unreconciled";
  return state;
}
// The prior lifecycle a new allocation records: the entry's own state before its first confirmed allocation, else the
// one its earliest allocation carries (Finance::Settlements::Recorder#allocate!). Evaluated before the entry is updated.
const PRIOR_LIFECYCLE = `CASE WHEN EXISTS (SELECT 1 FROM settlement_allocations p JOIN settlements ps ON ps.id=p.settlement_id
    WHERE p.transaction_id=? AND ps.status='confirmed' AND ps.uuid<>?)
  THEN (SELECT p.prior_lifecycle FROM settlement_allocations p JOIN settlements ps ON ps.id=p.settlement_id
    WHERE p.transaction_id=? AND ps.status='confirmed' AND ps.uuid<>? AND p.prior_lifecycle IS NOT NULL ORDER BY p.id LIMIT 1)
  ELSE (SELECT json_object('bank_posting_status',bank_posting_status,'settlement_status',settlement_status,'reconciliation_status',reconciliation_status)
    FROM transactions WHERE id=?) END`;
function localRevision(entry: Fact) { return JSON.stringify([entry.id, entry.account, entry.day, entry.description, entry.merchant, entry.cents, entry.currency, entry.original, entry.originalCurrency, entry.status, entry.allocations]); }
function allocations(entry: Fact): Allocation[] { return JSON.parse(entry.allocations); }
function decimal4(value: bigint) {
  const abs = value < 0n ? -value : value;
  return (value < 0n ? "-" : "") + abs / 10000n + "." + String(abs % 10000n).padStart(4, "0");
}
function outstanding(entry: Fact, existing = allocations(entry)) {
  const base = original(entry);
  if (!base.amount || existing.some(a => a.portion === null)) return { ...base, amount: null };
  return { ...base, amount: decimal4(existing.reduce((left, a) => left - scaled(a.portion!, 4), scaled(base.amount, 4))) };
}
function plausible(entry: Fact, row: Fact, sheet: FxSnapshot | null) {
  const remaining = outstanding(entry);
  if (!remaining.amount || !row.currency || !remaining.currency || !row.cents || Math.sign(entry.cents) !== Math.sign(row.cents)) return false;
  if (row.currency === remaining.currency) return scaled(remaining.amount, 4) === scaled(recorded(row), 4);
  const expected = convertFx(remaining.amount, remaining.currency, row.currency, entry.day, sheet).converted_amount;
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
  AND st.remote_id IS NULL AND st.status='confirmed' AND t.settlement_status IN ('settled','partially_settled') ORDER BY st.id DESC`;

export async function settlementReview(db: SqlDriver, id: number) {
  const [entry] = await db.select<Fact>(pending, [id]);
  const settlements = await db.select<{ id: number }>(reversible, [id]);
  const settlement = settlements[0];
  const rows = entry ? await db.select<Fact>(bank + " ORDER BY t.booked_on,t.id", bankParams(entry)) : [];
  const sheet = entry && rows.length ? await new FxCache(db).asOf(entry.day) : null;
  const markable = !entry && !settlement && (await db.select(canMark, [id])).length > 0;
  const partners = entry ? await db.select<Fact>(facts + " AND t.account_id=? AND t.id<>? AND t.settlement_status IN ('unsettled','partially_settled') ORDER BY t.booked_on,t.id", [entry.account, id]) : [];
  return {
    markable, editable: !!entry, revision: entry ? localRevision(entry) : undefined, settlementIds: settlements.map(st => st.id),
    bankRows: rows.map(r => ({ id: r.id, day: r.day, description: r.description, amount: recorded(r), currency: r.currency!, revision: localRevision(r) })),
    partners: partners.map(p => ({ id: p.id, description: p.description, day: p.day, revision: localRevision(p) })),
    settlementId: settlement?.id, candidates: entry ? rows.filter(row => plausible(entry, row, sheet)).map(row => ({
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

export type ManualSettlement = { amount: string; currency: string; on: string; rate?: string; fee?: string; originalPortion?: string; revision?: string; statementRow?: number; sourceRevision?: string; parts?: { id: number; amount: string; revision?: string }[] };
export async function confirmLocalSettlement(db: SqlDriver, id: number, input: ManualSettlement | { source: number }) {
  const source = "source" in input ? input.source : input.statementRow;
  const observed = await matchFacts(db, id, "source" in input ? input.source : undefined);
  const { entry, checks } = observed;
  let row = observed.row;
  if (!("source" in input) && source !== undefined) {
    const query = bank + " AND t.id=?";
    const params = [...bankParams(entry), source];
    [row] = await db.select<Fact>(query, params);
    if (!row || localRevision(row) !== input.sourceRevision) throw new Error("source_changed");
    checks.push(unchanged(query, params, row));
  }
  const values: ManualSettlement = "source" in input ? { amount: recorded(row!), currency: row!.currency!, on: row!.day } : input;
  const { amount, currency, on } = values;
  const fee = values.fee || null;
  if (values.revision && values.revision !== localRevision(entry)) throw new Error("entry_changed");
  if ((values.originalPortion || values.parts?.length) && !values.revision) throw new Error("revision_required");
  const quantum = 10n ** BigInt(4 - Math.min(currencyExponent(currency), 4));
  if ((values.parts?.length ?? 0) >= 50) throw new Error("invalid_group");
  const entries = [{ entry, amount }, ...await Promise.all((values.parts ?? []).map(async part => {
    const member = await matchFacts(db, part.id);
    if (part.revision !== localRevision(member.entry)) throw new Error("entry_changed");
    checks.push(...member.checks);
    return { entry: member.entry, amount: part.amount };
  }))];
  if (entries.length > 50 || new Set(entries.map(p => p.entry.id)).size !== entries.length ||
    entries.some(p => p.entry.account !== entry.account) || (entries.length > 1 && (values.rate || values.fee || values.originalPortion))) throw new Error("invalid_group");
  const portions = entries.map(({ entry, amount }) => {
    const previous = allocations(entry);
    const left = outstanding(entry, previous);
    const portion = values.originalPortion || left.amount;
    const signed = scaled(amount, 4);
    if (!signed || signed % quantum !== 0n || (signed < 0n) !== (entry.cents < 0) || previous.some(a => a.currency !== currency)) throw new Error("invalid_allocation");
    if (values.originalPortion) {
      const part = scaled(values.originalPortion, 4);
      const remaining = left.amount && scaled(left.amount, 4);
      if (!left.currency || part % (10n ** BigInt(4 - Math.min(currencyExponent(left.currency),4))) !== 0n) throw new Error("invalid_portion");
      if (!remaining || part === 0n || (part < 0n) !== (remaining < 0n) || ((part < 0n) ? part <= remaining : part >= remaining)) throw new Error("invalid_portion");
    }
    return { entry, amount, portion, previous };
  });
  const entered = outstanding(entry);
  const total = entries.reduce((sum, p) => sum + scaled(p.amount, 4), 0n);
  if (total === 0n) throw new Error("zero_amount");
  if (row && (scaled(recorded(row), 4) !== total || row.currency !== currency || row.day !== on)) throw new Error("evidence_mismatch");
  if (row) for (const part of entries) {
    checks.push(requireRow("SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM transaction_links WHERE from_transaction_id=? AND to_transaction_id=? AND link_type='pending_to_posted' AND status='rejected')", [part.entry.id, row.id]));
  }
  const settlementAmount = entries.length > 1 ? decimal4(total) : amount;
  const signed = scaled(amount, 4);
  decimalToStorageCents(settlementAmount);
  if (!signed || (signed < 0n) !== (entry.cents < 0) || !valuationCurrencies.includes(currency) || !isIsoDate(on) ||
    (fee !== null && (scaled(fee, 4) < 0n || scaled(fee, 4) % quantum !== 0n))) throw new Error("invalid_settlement");
  if (values.rate && (scaled(values.rate, 12) <= 0n || !entered.currency || currency === entered.currency)) throw new Error("invalid_rate");
  const rate = values.rate || (entries.length > 1 ? null : deriveRate({ settled_amount: amount, original_amount: portions[0].portion, settled_currency: currency, original_currency: entered.currency, fee_amount: fee }));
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
  const units = total < 0n ? -total : total;
  const fixedAmount = (total < 0n ? "-" : "") + (units / 10000n) + "." + String(units % 10000n).padStart(4, "0");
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
    params: [uuid, settlementAmount, currency, on, rate, rate ? entered.currency : null, values.rate ? "disclosed" : rate ? "derived" : "none", fee, source ?? null, row?.reference ?? null, fingerprint, at, at, entry.account, currency]
  },
  ];
  for (const member of portions) {
    const sum = member.previous.reduce((acc, p) => acc + scaled(p.amount, 4), scaled(member.amount, 4));
    const partial = !!values.originalPortion;
    const latest = member.previous.reduce((last, p) => last > p.on ? last : p.on, on);
    writes.push({
      sql: `INSERT INTO settlement_allocations(settlement_id,transaction_id,settled_amount,original_amount,created_at,updated_at,final,prior_lifecycle)
        SELECT id,?,?,?,?,?,?,${PRIOR_LIFECYCLE} FROM settlements WHERE uuid=?`,
      params: [member.entry.id, member.amount, member.portion, at, at, partial ? 0 : 1, member.entry.id, uuid, member.entry.id, uuid, member.entry.id, uuid]
    },
      {
        sql: `UPDATE transactions SET settled_amount=?,settled_currency=?,settled_on=?,bank_posting_status=?,settlement_status=?,
        reconciliation_status='reconciled',updated_at=? WHERE id=?`, params: [decimal4(sum), currency, latest, partial ? "pending" : "posted", partial ? "partially_settled" : "settled", at, member.entry.id]
      },
      { sql: "UPDATE transaction_links SET status='rejected',decided_by='user' WHERE status='suggested' AND link_type='pending_to_posted' AND from_transaction_id=? AND to_transaction_id IS NOT ?", params: [member.entry.id, source ?? null] });
  }
  if (row) writes.push({ sql: "UPDATE transactions SET settled_into_id=?,reconciliation_status='reconciled',updated_at=? WHERE id=?", params: [id, at, row.id] }, pair(id, row.id, "confirmed", at));
  writes.push({
    sql: `UPDATE transaction_links SET status='rejected',decided_by='user' WHERE status='suggested' AND link_type='pending_to_posted'
    AND (from_transaction_id=? OR to_transaction_id=?)`, params: [id, source ?? null]
  }, audit(id, "Confirmed settlement", { uuid, amount, currency, on, source }, at));
  await recordingDriver(db, "link").transaction(writes);
}

export async function reverseLocalSettlement(db: SqlDriver, id: number, settlementId: number) {
  const [st] = await db.select<{ id: number; source: number | null }>(`SELECT * FROM (${reversible}) WHERE id=?`, [id, settlementId]);
  if (st?.id !== settlementId) throw new Error("settlement_changed");
  const at = new Date().toISOString();
  const writes: SqlStatement[] = [requireRow(`SELECT 1 FROM (${reversible}) WHERE id=? AND source IS ?`, [id, settlementId, st.source]),
  { sql: "UPDATE settlements SET status='reversed',updated_at=? WHERE id=?", params: [at, settlementId] },
  ];
  const members = await db.select<Fact>(facts + " AND t.id IN (SELECT transaction_id FROM settlement_allocations WHERE settlement_id=?)", [settlementId]);
  const memberQuery = "SELECT count(*) AS n FROM settlement_allocations WHERE settlement_id=?";
  writes.unshift(requireRow(`SELECT 1 FROM (${memberQuery}) WHERE n=?`, [settlementId, members.length]));
  if (!members.length) throw new Error("settlement_changed");
  const priorQuery = "SELECT transaction_id AS id,prior_lifecycle AS prior FROM settlement_allocations WHERE settlement_id=?";
  const priors = new Map((await db.select<{ id: number; prior: string | null }>(priorQuery, [settlementId])).map(p => [p.id, p.prior]));
  for (const member of members) {
    writes.unshift(unchanged(facts + " AND t.id=?", [member.id], member));
    const prior = priors.get(member.id) ?? null;
    writes.unshift(requireRow("SELECT 1 FROM settlement_allocations WHERE settlement_id=? AND transaction_id=? AND prior_lifecycle IS ?", [settlementId, member.id, prior]));
    const remaining = allocations(member).filter(a => a.id !== settlementId);
    const total = remaining.reduce((sum, a) => sum + scaled(a.amount, 4), 0n);
    const left = outstanding(member, remaining);
    // An allocation the bank's posting completed stays final when an earlier partial one is reversed (PWA-199).
    const complete = remaining.some(a => a.final === 1) || (!!remaining.length && left.amount !== null && scaled(left.amount, 4) === 0n);
    const state: Lifecycle = remaining.length
      ? { settlement_status: complete ? "settled" : "partially_settled", bank_posting_status: complete ? "posted" : "pending", reconciliation_status: "reconciled" }
      : unsettledLifecycle(prior);
    writes.push({
      sql: `UPDATE transactions SET settled_amount=?,settled_currency=?,settled_on=?,settlement_status=?,
      bank_posting_status=?,reconciliation_status=?,updated_at=? WHERE id=?`, params: [remaining.length ? decimal4(total) : null, remaining[0]?.currency ?? null,
      remaining.map(a => a.on).sort().at(-1) ?? null, state.settlement_status, state.bank_posting_status, state.reconciliation_status, at, member.id]
    });
  }
  if (st.source !== null) {
    const [source] = await db.select<{ settled_into_id: number }>("SELECT settled_into_id FROM transactions WHERE id=?", [st.source]);
    if (!source || !members.some(m => m.id === source.settled_into_id)) throw new Error("source_changed");
    writes.push(requireRow("SELECT 1 FROM transactions WHERE id=? AND settled_into_id=?", [st.source, source.settled_into_id]),
      { sql: "UPDATE transactions SET settled_into_id=NULL,updated_at=? WHERE id=?", params: [at, st.source] }, pair(source.settled_into_id, st.source, "rejected", at));
  }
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
