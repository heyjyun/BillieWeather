import { useEffect, useState } from "react";
import { fxPosition, fxPositionChange, localToday, type FxHolding } from "@billie/finance-core";
import { localPositionRows, type DenominatedEntry } from "../services/fxLedger";
import type { useFx } from "../hooks/useFx";
import type { Account } from "../services/ledger";
import type { FinanceStore } from "../services/store";
import { useI18n } from "../i18n";
import translations from "../i18n/fx.json";

export function FxPosition({ store, accounts, entries, state }: {
  store: FinanceStore; accounts: Account[]; entries: DenominatedEntry[] | undefined; state: ReturnType<typeof useFx>["state"];
}) {
  const {locale} = useI18n();
  const copy = translations[locale];
  const [balances, setBalances] = useState<{entries: DenominatedEntry[]; rows: FxHolding[]; opening: FxHolding[]; today: string; from?: string}>();
  const today = localToday();
  const from = state?.previous?.effective_on;
  const ready = state !== undefined;
  useEffect(() => {
    if (!entries || !ready) return;
    let active = true;
    const names = new Map(accounts.map(account => [account.uuid, account.name]));
    const holdings = async (day: string) =>
      (await localPositionRows(store.sql, accounts, entries, day)).map(row => ({ ...row, account: names.get(row.account) ?? row.account }));
    void Promise.all([holdings(today), from ? holdings(from) : Promise.resolve([])]).then(([rows, opening]) => {
      if (active) setBalances({entries, rows, opening, from, today});
    }).catch(() => { if (active) setBalances(undefined); });
    return () => { active = false; };
  }, [accounts, store, entries, today, from, ready]);
  if (!state || !balances || balances.entries !== entries || balances.today !== today || !balances.rows.length) return null;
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
