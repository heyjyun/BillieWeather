import { useState } from "react";
import { pageCopy } from "../recurring/recurringMessages";
import { cloudRecurringMatches, type CloudMatch, type CloudMatchPage } from "../services/cloudRecurringMatches";

export function CloudRecurringMatches({ locale, getToken, onChange }: { locale: string; getToken: () => string | null; onChange: () => Promise<unknown> }) {
  const c = pageCopy(locale);
  const [page, setPage] = useState<CloudMatchPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function load(decision?: "confirm" | "reject" | "unlink", row?: CloudMatch) {
    if (busy) return;
    setBusy(true); setFailed(false);
    try {
      const token = getToken(); if (!token) throw new Error("signed_out");
      setPage(await cloudRecurringMatches(token, decision, row));
      if (decision) await onChange();
    } catch {
      setFailed(true);
      // The decision may have been applied although its reply was lost: show the website's current state.
      if (decision) {
        try {
          const token = getToken();
          if (token) { setPage(await cloudRecurringMatches(token)); await onChange(); }
        } catch { /* still offline: the button reloads */ }
      }
    } finally { setBusy(false); }
  }
  return <details onToggle={event => { if (event.currentTarget.open && !page) void load(); }}>
    <summary>{c.matching.review}</summary>
    {failed && <button type="button" disabled={busy} onClick={() => load()}>{c.matching.review}</button>}
    {page && !page.suggestions.length && !page.linked.length && <p>{c.matching.noneFound}</p>}
    {page?.suggestions.map(s => <p key={s.rule + ":" + s.on}>{s.name} · {s.on} · {s.description} · {s.amount} {s.currency}
      {s.companions.length > 0 && " · " + c.matching.payments.replace("{ids}", [s.primary, ...s.companions].join(", "))}
      <button type="button" disabled={busy} onClick={() => load("confirm", s)}>{c.matching.confirm}</button>
      <button type="button" disabled={busy} onClick={() => load("reject", s)}>{c.matching.dismiss}</button>
    </p>)}
    {page?.linked.map(s => <p key={s.primary}>{s.name} · {s.description}
      <button type="button" disabled={busy} onClick={() => load("unlink", s)}>{c.matching.undo.replace("{date}", s.on)}</button>
    </p>)}
  </details>;
}
