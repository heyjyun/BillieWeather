import { isIsoDate, localToday, valuationCurrencies, minorToDecimalString, balances, fxPosition, isLiability, centsToDecimalString, convertFx, currencyExponent, decimalToMinor, isCountedEntry,
  type FxEvidence, type FxSnapshot, type LedgerEntry } from "@billie/finance-core";
import { FxCache } from "./fxCache";
import type { Account } from "./ledger";
import type { SqlDriver } from "./store";

export type DenominatedEntry = LedgerEntry & {currency: string | null; fx?: FxEvidence};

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

export async function valueLocalPosition(db: SqlDriver, accounts: Account[], entries: DenominatedEntry[], currency: string, day: string) {
  const amounts = balances(accounts.map(a => ({id: a.id, type: a.type, openingBalanceMinor: a.openingBalanceCents,
    observedOn: a.balanceSnapshot ? a.openingBalanceOn : null})), entries, day);
  const codes = new Map(accounts.map(a => [a.id, a.currency]));
  const mixed = new Set(entries.filter(e => !e.deleted && e.occurredOn <= day && e.currency !== codes.get(Number(e.accountId))).map(e => e.accountId));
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
  const snapshot = holdings.some(h => h.currency !== currency) ? await new FxCache(db).asOf(day) : null;
  return fxPosition(holdings, currency, day, snapshot);
}
