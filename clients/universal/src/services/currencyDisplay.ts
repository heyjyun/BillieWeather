// Currency Display (single | multi) and the native currency balances of each account on this device
// (docs/architecture/multi-currency-ledger.md §4, §7). The preference is presentation only: it is stored in
// account_display_preferences (migration 0017) and never touches an account, its subledgers or any entry.
import { convertFx, currencyExponent, decimalToMinor, minorToDecimalString, type FxSnapshot } from "@billie/finance-core";
import type { CurrencyBalance, Consolidated, CurrencyDisplayMode } from "../accounts/model";
import { currencyPockets, decimalToStorageCents, liveSql } from "./fxLedger";
import type { SqlDriver } from "./store";

export const CURRENCY_DISPLAY_MODES: readonly CurrencyDisplayMode[] = ["single", "multi"];
export const DEFAULT_CURRENCY_DISPLAY: CurrencyDisplayMode = "single";

const isMode = (value: unknown): value is CurrencyDisplayMode => value === "single" || value === "multi";

/** {account id => mode}; accounts without a row use the default. A book without the table (before 0017) reads as all default. */
export async function readCurrencyDisplayModes(db: SqlDriver): Promise<Map<number, CurrencyDisplayMode>> {
  try {
    const rows = await db.select<{ account_id: number; currency_display_mode: string }>("SELECT account_id, currency_display_mode FROM account_display_preferences");
    return new Map(rows.filter((r) => isMode(r.currency_display_mode)).map((r) => [Number(r.account_id), r.currency_display_mode as CurrencyDisplayMode]));
  } catch {
    return new Map();
  }
}

/** Writes only the preference row. Refuses an unknown mode or an account that does not exist. */
export async function setCurrencyDisplayMode(db: SqlDriver, accountId: number, mode: CurrencyDisplayMode): Promise<void> {
  if (!isMode(mode)) throw new Error("invalid_mode");
  const result = await db.execute(`INSERT INTO account_display_preferences(account_id, currency_display_mode, updated_at)
    SELECT id, ?, ? FROM accounts WHERE id = ?
    ON CONFLICT(account_id) DO UPDATE SET currency_display_mode = excluded.currency_display_mode, updated_at = excluded.updated_at`,
    [mode, new Date().toISOString(), accountId]);
  if (!result.rowsAffected) throw new Error("invalid_account");
}

export interface NativeAccount { id: number; currency: string | null; balanceCents: number | null }

/**
 * Native balances per account, primary currency first. The primary balance is the account's own balance
 * (opening balance + posted rows); other currencies start from the latest dated observation and add the posted
 * rows after it (none observed: the posted rows alone). Pending rows never count. Unknown stays null.
 */
export async function localNativeBalances(db: SqlDriver, accounts: NativeAccount[], day: string): Promise<Map<number, CurrencyBalance[]>> {
  const currency = "COALESCE(t.settled_currency, CASE WHEN e.transaction_id IS NOT NULL THEN e.currency ELSE COALESCE(NULLIF(t.currency,''),s.currency) END, a.currency)";
  let rows: Array<{ account_id: number; code: string; booked_on: string; cents: number | null; settled: string | null; plain: number }> = [];
  try {
    rows = await db.select(`SELECT t.account_id, ${currency} AS code, t.booked_on,
        CASE WHEN t.settlement_status='not_required' AND t.bank_posting_status IN ('posted','reversed') THEN t.amount_cents END AS cents,
        CASE WHEN t.settlement_status<>'not_required' THEN t.settled_amount END AS settled,
        CASE WHEN t.settlement_status='not_required' THEN 1 ELSE 0 END AS plain
      FROM transactions t JOIN accounts a ON a.id=t.account_id LEFT JOIN fx_transaction_evidence e ON e.transaction_id=t.id LEFT JOIN statements s ON s.id=t.statement_id
      WHERE ${liveSql()} AND t.booked_on<=? AND a.currency IS NOT NULL AND ${currency}<>a.currency`, [day]);
  } catch { rows = []; }
  const pockets = await currencyPockets(db, day).catch(() => []);
  const out = new Map<number, CurrencyBalance[]>();
  for (const account of accounts) {
    const list: CurrencyBalance[] = [];
    if (account.currency) list.push({ currency: account.currency, native_balance: account.balanceCents === null ? null : minorToDecimalString(account.balanceCents, 2), primary: true, observed_on: null });
    const codes = new Set<string>();
    for (const r of rows) if (Number(r.account_id) === account.id && r.code) codes.add(String(r.code));
    for (const p of pockets) if (p.account_id === account.id && p.currency !== account.currency) codes.add(p.currency);
    for (const code of [...codes].sort()) {
      const pocket = pockets.find((p) => p.account_id === account.id && p.currency === code);
      let cents = pocket ? decimalToStorageCents(String(pocket.amount)) : 0;
      for (const r of rows) {
        if (Number(r.account_id) !== account.id || r.code !== code || (pocket && r.booked_on <= pocket.observed_on)) continue;
        if (r.cents !== null && r.cents !== undefined) cents += Number(r.cents);
        else if (r.settled) cents += decimalToStorageCents(String(r.settled));
      }
      list.push({ currency: code, native_balance: minorToDecimalString(cents, 2), primary: false, observed_on: pocket?.observed_on ?? null });
    }
    out.set(account.id, list);
  }
  return out;
}

/** The balances valued in `to` at the market sheet. Null amount when any balance is unknown or has no rate. */
export function consolidate(balances: CurrencyBalance[], to: string, day: string, sheet: FxSnapshot | null): Consolidated {
  const places = currencyExponent(to);
  let total = 0n;
  let complete = balances.length > 0;
  let market = false;
  for (const b of balances) {
    if (b.native_balance === null) { complete = false; continue; }
    const value = b.currency === to ? b.native_balance : convertFx(b.native_balance, b.currency, to, day, sheet).converted_amount;
    if (b.currency !== to && value !== null) market = true;
    const parsed = value === null ? null : decimalToMinor(value, places);
    if (!parsed || !parsed.ok) { complete = false; continue; }
    total += BigInt(parsed.minor);
  }
  return { amount: complete ? minorToDecimalString(Number(total), places) : null, currency: to, complete, market };
}
