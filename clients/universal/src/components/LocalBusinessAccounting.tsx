import { useEffect, useState } from "react";
import { currencyExponent, minorToDecimalString } from "@billie/finance-core";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import { journalCopy } from "../i18n/localBusinessJournal";
import { enableLocalBusiness, localBusinessReport } from "../services/localBusinessJournal";

export function LocalBusinessAccounting({from,to}:{from?:string|null;to?:string|null}) {
  const {store,transactions,accounts,currency} = useFinance();
  const {locale,m} = useI18n();
  const copy = journalCopy[locale];
  const [report,setReport] = useState<Awaited<ReturnType<typeof localBusinessReport>>|null>(null);
  const [error,setError] = useState(false);
  const [busy,setBusy] = useState(false);
  const [refresh,setRefresh] = useState(0);
  useEffect(()=>{
    let active=true;
    setReport(null); setError(false);
    localBusinessReport(store.sql,from??null,to??null).then(r=>{if(active)setReport(r);}).catch(()=>{if(active)setError(true);});
    return ()=>{active=false;};
  },[store,transactions,accounts,from,to,refresh]);
  const enable = async () => {
    setBusy(true);
    try { await enableLocalBusiness(store.sql); setRefresh(v=>v+1); }
    catch { setError(true); }
    finally { setBusy(false); }
  };
  const accountLabel = (key:string) => {
    const [kind,id,code] = key.split(":");
    if (kind==="bank") return (accounts.find(a=>a.uuid===id)?.name ?? id) + " (" + code + ")";
    return key.replaceAll("_"," ").replace(":"," · ");
  };
  const value = (minor:number) => report?.currency ? minorToDecimalString(minor,currencyExponent(report.currency)) : "";
  return <section className="bw-panel bw-section-gap"><h2>{copy.title}</h2>
    {error && <p role="alert">{m.ledger.errors.unknown}</p>}
    {report && !report.currency && <button type="button" disabled={!currency || busy} onClick={enable}>{copy.enable}{currency ? " · " + currency : ""}</button>}
    {report?.currency && <>
      {!!report.pending.length && <details><summary>{copy.deferred} ({report.pending.length})</summary><ul>{report.pending.map(key=><li key={key}>{key}</li>)}</ul></details>}
      {!report.totals.length ? <p>{copy.empty}</p> : <>
        <h3>{copy.balance} · {report.currency}</h3><table><thead><tr><th>{m.ledger.reports.dimensions.account}</th><th>{copy.debit}</th><th>{copy.credit}</th></tr></thead><tbody>
        {report.totals.map(([key,total])=><tr key={key}><th>{accountLabel(key)}</th><td>{total>0?value(total):""}</td><td>{total<0?value(-total):""}</td></tr>)}
        </tbody></table><h3>{copy.entries}</h3>
        {!report.entries.length && <p>{copy.empty}</p>}
        {report.entries.map(e=><details key={e.id}><summary>{e.day} · {e.memo}{e.kind==="reversal"?" · "+copy.reversal:""}</summary><ul>{e.lines.map((l,i)=><li key={i}>{accountLabel(l.account)} · {l.functional<0?copy.credit:copy.debit} {value(Math.abs(l.functional))} {report.currency} ({l.native} {l.currency})</li>)}</ul></details>)}
      </>}
    </>}
  </section>;
}
