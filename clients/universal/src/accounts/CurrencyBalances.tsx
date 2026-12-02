// Currency Display for the shared Accounts & Assets table (docs/architecture/multi-currency-ledger.md §7).
// Single Currency: one consolidated value in the display currency; the native balances stay in the details.
// Multi-Currency: every native balance on its own line plus the consolidated value, labelled "≈ Converted".
// Liabilities keep the table's sign convention (shown as the positive amount owed). Unknown is a dash, never 0.
import { useMemo } from "react";
import type { AccountRow, CurrencyBalance, CurrencyDisplayMode } from "./model";
import { multiCurrencyCopy } from "../i18n/multiCurrency";
import "./currency.css";

const DASH = "—";

/** A ledger-signed decimal string as shown: the amount owed for a liability. */
export function shownDecimal(value: string | null, liability: boolean): string | null {
  if (value === null) return null;
  if (!liability) return value;
  const negated = value.startsWith("-") ? value.slice(1) : "-" + value;
  return /^-0*(\.0*)?$/.test(negated) ? negated.slice(1) : negated;
}

export function useDecimalFormat(locale: string) {
  return useMemo(() => {
    const cache = new Map<string, Intl.NumberFormat>();
    return (value: string, currency: string) => {
      let f = cache.get(currency);
      if (!f) {
        try { f = new Intl.NumberFormat(locale, { style: "currency", currency }); } catch { f = new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }); }
        cache.set(currency, f);
      }
      return f.format(Number(value));
    };
  }, [locale]);
}

/** The account holds more than one currency subledger. */
export function holdsSeveral(row: AccountRow): boolean {
  return (row.currencies?.length ?? 0) > 1;
}

export function modeOf(row: AccountRow): CurrencyDisplayMode {
  return row.currency_display === "multi" ? "multi" : "single";
}

function Value({ value, currency, liability, format, hidden }: { value: string | null; currency: string; liability: boolean; format: (v: string, c: string) => string; hidden: boolean }) {
  if (hidden) return <span className="at-masked">••••••</span>;
  const shown = shownDecimal(value, liability);
  if (shown === null) return <span className="at-dash">{DASH}</span>;
  return <span className={shown.startsWith("-") ? "at-negative" : undefined}>{format(shown, currency)}</span>;
}

/**
 * The balance cell when the account holds several currencies. Returns null when the table's own
 * single-currency rendering applies (one subledger, or no subledger data from the platform).
 */
export function CurrencyBalanceCell({ row, locale, hidden }: { row: AccountRow; locale: string; hidden: boolean }) {
  const c = multiCurrencyCopy(locale);
  const format = useDecimalFormat(locale);
  if (!holdsSeveral(row)) return null;
  const total = row.consolidated ?? null;
  const consolidated = total && (
    <span className="mc-line mc-converted" title={c.balance.converted}>
      {total.market && total.amount !== null && !hidden && <span aria-hidden="true">≈ </span>}
      <Value value={total.amount} currency={total.currency} liability={row.liability} format={format} hidden={hidden} />
      <span className="at-sr"> {c.balance.converted}</span>
    </span>
  );
  if (modeOf(row) === "single") {
    return <span className="mc-cell mc-single">{consolidated ?? <span className="at-dash">{DASH}</span>}
      <small className="mc-more">{c.balance.more.replace("{count}", String((row.currencies?.length ?? 1) - 1))}</small></span>;
  }
  return (
    <span className="mc-cell mc-multi">
      {row.currencies!.map((b) => (
        <span key={b.currency} className="mc-line mc-native" title={c.balance.native}>
          <Value value={b.native_balance} currency={b.currency} liability={row.liability} format={format} hidden={hidden} />
          <span className="at-sr"> {c.balance.native}</span>
        </span>
      ))}
      {consolidated}
    </span>
  );
}

/** The native balances in the account drawer: always listed there, whatever the Currency Display mode. */
export function NativeBalanceList({ row, locale, hidden, date }: { row: AccountRow; locale: string; hidden: boolean; date: (iso: string) => string }) {
  const c = multiCurrencyCopy(locale);
  const format = useDecimalFormat(locale);
  if (!holdsSeveral(row)) return null;
  const total = row.consolidated ?? null;
  return (
    <section className="mc-balances" aria-label={c.balance.currencies}>
      <h3>{c.balance.currencies}</h3>
      <ul>
        {row.currencies!.map((b: CurrencyBalance) => (
          <li key={b.currency}>
            <span>{b.currency}<small>{c.balance.native}{b.observed_on ? ` · ${date(b.observed_on)}` : ""}</small></span>
            <b><Value value={b.native_balance} currency={b.currency} liability={row.liability} format={format} hidden={hidden} /></b>
          </li>
        ))}
        {total && (
          <li className="mc-converted">
            <span>{total.currency}<small>{c.balance.converted}</small></span>
            <b>{total.market && total.amount !== null && !hidden ? "≈ " : ""}<Value value={total.amount} currency={total.currency} liability={row.liability} format={format} hidden={hidden} /></b>
          </li>
        )}
      </ul>
    </section>
  );
}

/** The Currency Display radio choice of the account create/edit forms. */
export function CurrencyDisplayChoice({ value, onChange, locale, name = "currency_display" }: { value: CurrencyDisplayMode; onChange(mode: CurrencyDisplayMode): void; locale: string; name?: string }) {
  const c = multiCurrencyCopy(locale);
  return (
    <fieldset className="mc-choice">
      <legend>{c.display.label}</legend>
      {(["single", "multi"] as const).map((mode) => (
        <label key={mode} className={"mc-option" + (value === mode ? " is-selected" : "")}>
          <input type="radio" name={name} value={mode} checked={value === mode} onChange={() => onChange(mode)} />
          <span><strong>{c.display[mode]}</strong><small>{mode === "single" ? c.display.single_help : c.display.multi_help}</small></span>
        </label>
      ))}
    </fieldset>
  );
}
