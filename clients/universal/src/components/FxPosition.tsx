import { useEffect, useState } from "react";
import { fxPosition, fxPositionChange, localToday, type FxHolding } from "@billie/finance-core";
import { localPositionRows } from "../services/fxLedger";
import { useFx } from "../hooks/useFx";
import { useFinance } from "../hooks/useFinance";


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
      const accounts = await finance.store.ledger.accounts({ includeArchived: true });
      const entries = await finance.store.ledger.ledgerEntries();
      const names = new Map(accounts.map(account => [account.uuid, account.name]));
      return (await localPositionRows(finance.store.sql, accounts, entries, day)).map(row => ({ ...row, account: names.get(row.account) ?? row.account }));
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
