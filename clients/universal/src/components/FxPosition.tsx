import { useEffect, useState } from "react";
import { centsToDecimalString, fxPosition, fxPositionChange, localToday, type FxHolding } from "@billie/finance-core";
import { currencyPockets } from "../services/fxLedger";
import { useFx } from "../hooks/useFx";
import { useFinance } from "../hooks/useFinance";
import { localSources } from "../overview/local";

import { useI18n } from "../i18n";
import translations from "../i18n/fx.json";

export function FxPosition() {
  const {locale} = useI18n();
  const copy = translations[locale];
  const finance = useFinance();
  const {state} = useFx();
  const [balances, setBalances] = useState<{owner: typeof finance.store; rows: FxHolding[]; opening: FxHolding[]; from?: string}>();
  const today = localToday();
  const from = state?.previous?.effective_on;
  useEffect(() => {
    let active = true;
    async function holdings(day: string) {
      const codes = [...new Set(finance.accounts.map(a => a.currency))];
      const groups = await Promise.all(codes.map(async currency => {
        const accounts = finance.accounts.filter(a => a.currency === currency);
        const scope = {currency, account: "", period: {preset: "all_time" as const, startDate: null, endDate: null}};
        const position = await localSources(finance, scope, day, name => name).position();
        return position.holdings.flatMap((h, i) => h.included ? [{
          account: accounts[i].name, currency, liability: h.liability,
          amount: h.balance !== null && Number.isSafeInteger(h.balance) ? centsToDecimalString(h.balance) : null,
        }] : []);
      }));
      const rows = groups.flat();
      const accounts = new Map(finance.accounts.filter(a => a.includeInNetWorth).map(a => [a.id, a]));
      for (const pocket of await currencyPockets(finance.store.sql, day)) {
        const account = accounts.get(pocket.account_id);
        if (account) rows.push({account:account.name, currency:pocket.currency, amount:pocket.amount, liability:account.accountClass === "liability"});
      }
      return rows;
    }
    void Promise.all([holdings(today), from ? holdings(from) : Promise.resolve([])]).then(([rows, opening]) => {
      if (active) setBalances({owner: finance.store, rows, opening, from});
    }).catch(() => { if (active) setBalances(undefined); });
    return () => { active = false; };
  }, [finance, today, from]);
  if (!state || !balances || balances.owner !== finance.store || !balances.rows.length) return null;
  const code = state.preferences.base_currency;
  const result = fxPosition(balances.rows, code, today, state.sheet);
  const change = state.previous && state.sheet && balances.from === from &&
    fxPositionChange(balances.opening, balances.rows, code, today, state.previous, state.sheet);
  return <details className="bw-panel"><summary>{copy.position} · {code}</summary>
    {result.totals ? <p>{copy.assets} {result.totals.assets} · {copy.liabilities} {result.totals.liabilities} · {copy.net_worth} {result.totals.net_worth}</p>
      : <p role="status">{copy.known_only} ({result.missing})</p>}
    {change && <p>{copy.fx_change} {code} {change.fx_change} · {change.from}</p>}
    {result.rows.map((row, i) => <div key={i}>
      {row.account} · {state.preferences.fx_show_original && row.original_currency !== code && <>{row.original_currency} {row.original_amount ?? "—"} · </>}{code} {row.converted_amount ?? "—"}
      {row.rate_type === "daily_reference" && <small className="bw-caption"> · {state.offline && copy.offline + " · "}
        {row.provider} · {copy.effective} {row.effective_on}
        {row.warnings.includes("stale_reference") && " · " + copy.stale}
      </small>}
    </div>)}
  </details>;
}
