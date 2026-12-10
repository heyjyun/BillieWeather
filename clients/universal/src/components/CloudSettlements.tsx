import { useState } from "react";
import { localToday } from "@billie/finance-core";
import { multiCurrencyCopy } from "../i18n/multiCurrency";
import { cloudSettlementReview, type SettlementPage, type SettlementCommand } from "../services/cloudSettlements";
import { SettlementForm } from "./SettlementForm";

export function CloudSettlements({ locale, getToken, onChange }: { locale: string; getToken: () => string | null; onChange: () => Promise<unknown> }) {
  const copy = multiCurrencyCopy(locale);
  const c = copy.review;
  const [page, setPage] = useState<SettlementPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function load(body?: SettlementCommand, before?: number, after?: number) {
    if (busy) return;
    setBusy(true); setFailed(false);
    try {
      const token = getToken();
      if (!token) throw new Error("signed_out");
      const next = await cloudSettlementReview(token, body, before, after);
      setPage(prev => prev && before ? { ...prev, settlements: [...prev.settlements, ...next.settlements], next_before: next.next_before } : prev && after ? { ...prev, entries: [...prev.entries, ...next.entries], next_after: next.next_after } : next);
      if (body) await onChange();
    } catch {
      setFailed(true);
      // A command that failed may still have been recorded (the reply was lost), or the entry changed on another
      // device. Either way the revisions on screen are no longer trustworthy: show what the website has now, so
      // the person never repeats a command against a stale page.
      if (body) {
        try {
          const token = getToken();
          if (token) { setPage(await cloudSettlementReview(token)); await onChange(); }
        } catch { /* still offline: the alert's button reloads */ }
      }
    } finally { setBusy(false); }
  }
  return <details onToggle={event => { if (event.currentTarget.open && !page) void load(); }}>
    <summary>{c.title}</summary>
    {failed && <p role="alert">{copy.postFailed} <button type="button" disabled={busy} onClick={() => load()}>{c.title}</button></p>}
    {page && !(page.entries.length || page.settlements.length) && <p>{c.empty}</p>}
    {page?.entries.map(entry => <details key={entry.id}><summary>{entry.on} · {entry.description} {entry.original?.amount} {entry.original?.currency}</summary>
      {entry.matches.map(match => <div key={match.id}>{match.on} · {match.description} · {match.amount} {match.currency}
        {(["confirm", "reject"] as const).map(decision => <button key={decision} disabled={busy} type="button"
          onClick={() => load({ decision, id: entry.id, revision: entry.revision, link: match.id, source_revision: match.revision })}>{c[decision]}</button>)}
      </div>)}
      <SettlementForm locale={locale} day={localToday()} currency={entry.currency} disabled={busy}
        bankRows={entry.bank_rows} partners={page.entries.filter(row => row.id !== entry.id && row.account === entry.account).map(row => ({ ...row, day: row.on }))}
        onSubmit={value => void load({
          source: value.statementRow, source_revision: value.sourceRevision, amount: value.amount, currency: value.currency, on: value.on, rate: value.rate, fee: value.fee, id: entry.id, revision: entry.revision, partial: !!value.originalPortion, original_portion: value.originalPortion,
          decision: value.parts?.length ? "group" : "record", parts: value.parts?.length ? [{ id: entry.id, revision: entry.revision, amount: value.amount },
          ...value.parts.map(part => ({ ...part, revision: page.entries.find(row => row.id === part.id)!.revision }))] : undefined
        })} />
      {!entry.partial && <button type="button" disabled={busy} onClick={() => load({ decision: "as_entered", id: entry.id, revision: entry.revision })}>{copy.postAsEntered}</button>}
    </details>)}
    {page?.settlements.map(st => <div key={st.id}>#{st.id} · {st.on} · {st.amount} {st.currency} <button type="button" disabled={busy}
      onClick={() => load({ decision: "reverse", id: st.id, revision: st.revision })}>{c.reverse}</button></div>)}
    {page?.next_after && <button type="button" disabled={busy} onClick={() => load(undefined, undefined, page.next_after!)}>{c.more}</button>}
    {page?.next_before && <button type="button" disabled={busy} onClick={() => load(undefined, page.next_before!)}>{c.more}</button>}
  </details>;
}
