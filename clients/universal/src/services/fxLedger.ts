import { isIsoDate, localToday, valuationCurrencies, minorToDecimalString, balances, fxPosition, isLiability, centsToDecimalString, convertFx, currencyExponent, decimalToMinor, isCountedEntry,
  type FxEvidence, type FxSnapshot, type LedgerEntry } from "@billie/finance-core";
import type { ConsolidatedSummary } from "../accounts/AccountsPage";
import { cryptoPositionRows, localCryptoValues } from "./localCryptoPortfolio";
import { assetHoldings } from "./localAssetHoldings";
import { FxCache } from "./fxCache";
import type { Account } from "./ledger";
import type { SqlDriver } from "./store";

/**
 * `amountMinor`/`currency` are the spending basis (COALESCE(settled_amount, amount), multi-currency-ledger.md §4).
 * `postedMinor`/`postingCurrency` are the confirmed component that moves a native balance (Amounts::Sql::POSTED_AMOUNT);
 * `posts` is false when the row has no confirmed component (pending, unsettled, cancelled).
 */
export type DenominatedEntry = LedgerEntry & {currency: string | null; fx?: FxEvidence; postedMinor?: number; postingCurrency?: string | null; posts?: boolean;
  /** Which recurring rule's occurrence this entry is linked to (recurring/matcher.ts smart matching), and its own description, for Desktop Local reconciliation. Not part of the shared `LedgerEntry` contract. */
  recurringRuleId?: number | null; description?: string | null};

/** Live rows: not in the trash and not set aside as the settlement evidence of another entry (`settled_into_id`). */
export const liveSql = (t = "t") => `${t}.deleted_at IS NULL AND ${t}.settled_into_id IS NULL`;

/** A decimal string in the local ledger's scale of 100 (the cents columns), half-even, exact (bigint). */
export function decimalToStorageCents(text: string): number {
  if (!/^[+-]?\d{1,30}(?:\.\d{1,30})?$/.test(text)) throw new Error("invalid_decimal");
  const negative = text.startsWith("-");
  const [whole, fraction = ""] = text.replace(/^[+-]/, "").split(".");
  const d = 10n ** BigInt(fraction.length);
  const scaled = BigInt(whole + fraction) * 100n;
  let cents = scaled / d;
  const twice = 2n * (scaled % d);
  if (twice > d || (twice === d && cents % 2n !== 0n)) cents++;
  const value = Number(negative ? -cents : cents);
  if (!Number.isSafeInteger(value)) throw new Error("invalid_decimal");
  return value === 0 ? 0 : value;
}

/** Entries for native balances: the posted component, only rows denominated in their account's currency. */
export function nativeBalanceEntries(entries: DenominatedEntry[], accounts: Array<{id: number; currency: string | null}>): DenominatedEntry[] {
  const codes = new Map(accounts.map(a => [a.id, a.currency]));
  return entries.map(e => {
    const code = e.accountId === null ? null : codes.get(Number(e.accountId)) ?? null;
    const currency = e.postingCurrency === undefined ? e.currency : e.postingCurrency;
    const foreign = code !== null && currency !== null && currency !== code;
    return {...e, amountMinor: e.postedMinor ?? e.amountMinor, currency, deleted: e.deleted || foreign};
  });
}

/**
 * Σ posted movement per account in cents, for `accounts.balance` (opening balance + movement): live rows only,
 * after the balance snapshot date, denominated in the account's currency. Settled rows add their settled amount.
 */
export async function postedMovements(db: SqlDriver, accountId: number | null = null, asOf: string | null = null): Promise<Map<number, number>> {
  const currency = "COALESCE(t.settled_currency, CASE WHEN e.transaction_id IS NOT NULL THEN e.currency ELSE COALESCE(NULLIF(t.currency,''),s.currency) END, a.currency)";
  const from = `FROM transactions t JOIN accounts a ON a.id=t.account_id LEFT JOIN fx_transaction_evidence e ON e.transaction_id=t.id LEFT JOIN statements s ON s.id=t.statement_id
    WHERE ${liveSql()} AND (a.balance_snapshot=0 OR t.booked_on>a.opening_balance_on) AND (a.currency IS NULL OR ${currency}=a.currency)
      AND (? IS NULL OR t.account_id=?) AND (? IS NULL OR t.booked_on<=?)`;
  const params = [accountId, accountId, asOf, asOf];
  const result = new Map<number, number>();
  for (const row of await db.select<{account_id: number; total: number}>(`SELECT t.account_id, SUM(CASE WHEN t.bank_posting_status IN ('posted','reversed') THEN t.amount_cents ELSE 0 END) AS total
      ${from} AND t.settlement_status='not_required' GROUP BY t.account_id`, params)) result.set(Number(row.account_id), Number(row.total ?? 0));
  for (const row of await db.select<{account_id: number; settled_amount: string}>(`SELECT t.account_id, t.settled_amount ${from} AND t.settlement_status<>'not_required' AND t.settled_amount IS NOT NULL`, params)) {
    const id = Number(row.account_id);
    result.set(id, (result.get(id) ?? 0) + decimalToStorageCents(String(row.settled_amount)));
  }
  return result;
}

// The input uses the local ledger's scale of 100. Grouping consumes integers in the
// reporting currency's minor unit, including for JPY and KWD.
export async function valueEntries(db: SqlDriver, entries: DenominatedEntry[], to: string) {
  const cache = new FxCache(db);
  const sheets = new Map<string, FxSnapshot | null>();
  const valued: LedgerEntry[] = [];
  const missing = new Set<LedgerEntry["id"]>();
  for (const entry of entries) {
    if (!isCountedEntry(entry)) continue;
    const day = entry.occurredOn;
    if (entry.currency !== to && !sheets.has(day)) {
      const sheet = await cache.asOf(day);
      const age = sheet ? Date.parse(day) - Date.parse(sheet.effective_on) : Infinity;
      sheets.set(day, age <= 7 * 86400000 ? sheet : null);
    }
    const result = convertFx(centsToDecimalString(entry.amountMinor), entry.currency, to, day, sheets.get(day) ?? null, entry.fx);
    const parsed = result.converted_amount === null ? null : decimalToMinor(result.converted_amount, currencyExponent(to));
    if (!parsed?.ok) missing.add(entry.id);
    else valued.push({...entry, amountMinor: parsed.minor});
  }
  return {valued, missing};
}

export interface LocalPocket { account_id: number; currency: string; amount: string; observed_on: string }

export async function currencyPockets(db: SqlDriver, day: string) {
  return db.select<LocalPocket>(`SELECT account_id,currency,amount,observed_on FROM (
    SELECT b.*, row_number() OVER (PARTITION BY account_id,currency ORDER BY observed_on DESC) AS rank
    FROM fx_currency_balances b WHERE observed_on <= ?
  ) WHERE rank=1 ORDER BY account_id,currency`, [day]);
}

export async function recordPocket(db: SqlDriver, accountId: number, currency: string, amount: string, day: string) {
  if (!valuationCurrencies.includes(currency) || !isIsoDate(day) || day > localToday()) throw new Error("invalid_pocket");
  const units = currencyExponent(currency);
  const parsed = decimalToMinor(amount, units);
  if (!parsed.ok) throw new Error("invalid_pocket");
  const result = await db.execute(`INSERT INTO fx_currency_balances(account_id,currency,amount,observed_on)
    SELECT id,?,?,? FROM accounts WHERE id=? AND currency<>? AND archived_at IS NULL`,
    [currency, minorToDecimalString(parsed.minor, units), day, accountId, currency]);
  if (!result.rowsAffected) throw new Error("invalid_account");
}

export async function localPositionRows(db: SqlDriver, accounts: Account[], entries: DenominatedEntry[], day: string) {
  const amounts = balances(accounts.map(a => ({id: a.id, type: a.type, openingBalanceMinor: a.openingBalanceCents,
    observedOn: a.balanceSnapshot ? a.openingBalanceOn : null})), nativeBalanceEntries(entries, accounts), day);
  const codes = new Map(accounts.map(a => [a.id, a.currency]));
  // A posted row in another currency belongs to a subledger the local ledger cannot value yet: the account is unknown.
  const mixed = new Set(entries.filter(e => !e.deleted && e.posts !== false && e.occurredOn <= day
    && (e.postingCurrency === undefined ? e.currency : e.postingCurrency) !== codes.get(Number(e.accountId))).map(e => e.accountId));
  const holdings = accounts.filter(a => a.includeInNetWorth).map(a => {
    const amount = amounts.get(a.id);
    const unknown = a.unassigned || a.openingBalanceSource === "unknown" || (a.openingBalanceOn && a.openingBalanceOn > day) || mixed.has(a.id);
    return {account: a.uuid, currency: a.currency, liability: isLiability(a.type),
      amount: unknown || amount == null || !Number.isSafeInteger(amount) ? null : centsToDecimalString(amount)};
  });
  const selected = new Map(accounts.filter(a => a.includeInNetWorth).map(a => [a.id, a]));
  for (const pocket of await currencyPockets(db, day)) {
    const account = selected.get(pocket.account_id);
    if (account) holdings.push({account:account.uuid, currency:pocket.currency, amount:pocket.amount, liability:isLiability(account.type)});
  }
  return [...holdings, ...await assetHoldings(db, day), ...cryptoPositionRows(await localCryptoValues(db, day))];
}

/** Accounts displays all currencies in one reporting currency; fixed assets have their own register. */
export async function localAccountSummary(db: SqlDriver, accounts: Account[], entries: DenominatedEntry[], currency: string, day: string, sheet: FxSnapshot | null): Promise<ConsolidatedSummary> {
  const byUuid = new Map(accounts.map(account => [account.uuid, account]));
  const all = await localPositionRows(db, accounts.map(account => ({ ...account, includeInNetWorth: true })), entries, day);
  const included = all.filter(row => !row.account.startsWith("fixed:") && (byUuid.get(row.account)?.includeInNetWorth ?? true));
  const liquid = all.filter(row => {
    const account = byUuid.get(row.account);
    return account && !account.archived && ["cash", "checking", "savings", "payment_app"].includes(account.type);
  });
  const result = fxPosition(included, currency, day, sheet);
  const cash = fxPosition(liquid, currency, day, sheet);
  const totals = result.rows.some(row => row.converted_amount !== null) ? result.known_totals : null;
  const unknown = included.filter(row => row.amount === null).length;
  return { currency, net: totals?.net_worth ?? null, financial: totals?.assets ?? null, liabilities: totals?.liabilities ?? null,
    liquid: cash.rows.some(row => row.converted_amount !== null) ? cash.known_totals.net_worth : null,
    complete: result.missing === 0 && cash.missing === 0, unknown, unconverted: result.missing - unknown, ratesAsOf: sheet?.effective_on };
}

export async function valueLocalPosition(db: SqlDriver, accounts: Account[], entries: DenominatedEntry[], currency: string, day: string) {
  const holdings = await localPositionRows(db, accounts, entries, day);
  const snapshot = holdings.some(h => h.currency !== currency) ? await new FxCache(db).asOf(day) : null;
  return fxPosition(holdings, currency, day, snapshot);
}
