import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBudgetDraftsCopy, type BudgetDraftsCopy } from "../i18n/budgetDrafts";
import {
  DRAFT_METHODS, emptyPlan, fromMinor, localTotals, newIdempotencyKey,
  type BudgetDraftBackend, type DraftLine, type DraftPlan, type DraftResponse, type FieldIssue, type SavedDraft,
} from "../services/budgetDrafts";

/**
 * The editable budget draft inside "Plan with Billie" (spec §9.4/§9.5): edit → server check (validation +
 * impact preview) → explicit confirmation → result, with save-as-draft, reject, saved drafts and undo.
 * Billie-made drafts arrive here as saved drafts (the shared Billie Command pipeline saves them through the
 * same Finance::BudgetDrafts service); nothing here talks to a model. Activation needs a real tick of the
 * confirmation box AND a click, like the Ask Billie explicit-confirmation gate, and is refused while the
 * plan on screen differs from the plan the server checked.
 */
export function BudgetDraftWorkspace({ backend, onChanged }: { backend: BudgetDraftBackend; onChanged?: () => void }) {
  const t = useBudgetDraftsCopy();
  const [drafts, setDrafts] = useState<SavedDraft[]>([]);
  const [plan, setPlan] = useState<DraftPlan | null>(null);
  const [checked, setChecked] = useState<DraftResponse | null>(null);
  const [issues, setIssues] = useState<FieldIssue[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [undoToken, setUndoToken] = useState<string | null>(null);
  // One idempotency key per checked proposal: a retried click replays, a new check gets a new key.
  const key = useRef<{ token: string; key: string } | null>(null);

  const refresh = useCallback(() => { void backend.list().then(setDrafts).catch(() => undefined); }, [backend]);
  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);

  const totals = useMemo(() => (plan ? localTotals(plan) : null), [plan]);
  const stale = !!(plan && checked?.ok && JSON.stringify(normalizeForCompare(plan)) !== JSON.stringify(normalizeForCompare(checked.plan!)));
  const canActivate = !!(checked?.ok && checked.activatable && !stale && acknowledged && !busy);

  function edit(change: Partial<DraftPlan>) {
    setPlan((current) => (current ? { ...current, ...change } : current));
    setAcknowledged(false);
  }
  function editLine(index: number, change: Partial<DraftLine>) {
    setPlan((current) => current && { ...current, lines: current.lines.map((line, i) => (i === index ? { ...line, ...change } : line)) });
    setAcknowledged(false);
  }

  function show(response: DraftResponse, success?: string) {
    setIssues([...(response.errors ?? []), ...(response.ok ? response.warnings ?? [] : [])]);
    setMessage(response.ok ? success ?? "" : t.codes[response.code as keyof BudgetDraftsCopy["codes"]] ?? t.codes.failed);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try { await action(); } catch { setMessage(t.codes.failed); } finally { setBusy(false); }
  }

  const check = () => run(async () => {
    if (!plan) return;
    const response = checked?.token ? await backend.revise(checked.token, plan) : await backend.propose(plan);
    if (response.code === "expired") { const again = await backend.propose(plan); return accept(again); }
    accept(response);
  });
  function accept(response: DraftResponse) {
    show(response);
    if (response.ok) { setChecked(response); setPlan(response.plan!); setAcknowledged(false); }
  }

  const keyFor = (token: string) => {
    if (key.current?.token !== token) key.current = { token, key: newIdempotencyKey() };
    return key.current.key;
  };

  const confirm = (activate: boolean) => run(async () => {
    if (!checked?.token || !checked.plan || stale) return;
    if (activate && !acknowledged) return;
    const response = await backend.confirm({ token: checked.token, plan: checked.plan, idempotencyKey: keyFor(checked.token), confirmed: true, activate });
    show(response, activate ? t.confirm.done : t.confirm.draftSaved);
    if (!response.ok) return;
    setUndoToken(activate ? response.undo_token ?? null : null);
    setPlan(null); setChecked(null); setAcknowledged(false);
    refresh(); onChanged?.();
  });

  const reject = () => run(async () => {
    if (checked?.token) show(await backend.reject(checked.token), t.codes.rejected);
    else setMessage(t.codes.rejected);
    setPlan(null); setChecked(null); setAcknowledged(false);
  });

  const open = (draft: SavedDraft) => run(async () => {
    const response = await backend.load(draft.id);
    show(response);
    if (response.ok) { setChecked(response); setPlan(response.plan!); setUndoToken(null); }
  });

  const discard = (draft: SavedDraft) => run(async () => {
    const response = await backend.discard(draft.id, draft.version);
    show(response, t.codes.rejected);
    refresh(); onChanged?.();
  });

  const undo = () => run(async () => {
    if (!undoToken) return;
    const response = await backend.undo(undoToken);
    show(response, t.confirm.undone);
    setUndoToken(null);
    refresh(); onChanged?.();
  });

  const percentage = plan?.method === "percentage";
  return (
    <section className="bw-budget-drafts" aria-labelledby="budget-drafts-heading">
      <h3 id="budget-drafts-heading">{t.heading}</h3>
      <p className="bw-caption">{t.intro}</p>
      <p className="bw-sr-status" role="status" aria-live="polite">{message}</p>
      {message && <p className="bw-message">{message}</p>}
      {undoToken && <button type="button" className="bw-button bw-button-small" disabled={busy} onClick={undo}>{t.confirm.undo}</button>}

      {drafts.length > 0 && (
        <div className="bw-budget-drafts-saved">
          <h4>{t.saved}</h4>
          <ul>
            {drafts.map((draft) => (
              <li key={draft.id}>
                <span>{draft.name || t.untitled} · {t.methods[draft.method]} · {draft.amount} {draft.currency}</span>
                <button type="button" className="bw-button bw-button-small" disabled={busy} onClick={() => open(draft)}>{t.open}</button>
                <button type="button" className="bw-button bw-button-small bw-button-outline" disabled={busy} onClick={() => discard(draft)}>{t.discard}</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!plan && <button type="button" className="bw-button bw-button-outline" onClick={() => { setPlan(emptyPlan()); setChecked(null); setIssues([]); setMessage(""); }}>{t.newDraft}</button>}

      {plan && totals && (
        <form className="bw-budget-draft" onSubmit={(event) => { event.preventDefault(); void check(); }}>
          <label>{t.fields.name}<input value={plan.name ?? ""} maxLength={80} onChange={(e) => edit({ name: e.target.value })} /></label>
          <label>{t.fields.method}
            <select value={plan.method} onChange={(e) => edit({ method: e.target.value as DraftPlan["method"] })}>
              {DRAFT_METHODS.map((method) => <option key={method} value={method}>{t.methods[method]}</option>)}
            </select>
          </label>
          <label>{t.fields.period}
            <select value={plan.period} onChange={(e) => edit({ period: e.target.value as DraftPlan["period"] })}>
              <option value="month">{t.periods.month}</option><option value="year">{t.periods.year}</option>
            </select>
          </label>
          <label>{t.fields.amount}<input inputMode="decimal" value={plan.amount ?? ""} onChange={(e) => edit({ amount: e.target.value })} /></label>

          {plan.method !== "simple" && (
            <fieldset>
              <legend>{t.lines.heading}</legend>
              {plan.lines.map((line, index) => (
                <div key={index} className="bw-budget-draft-line">
                  <input aria-label={t.lines.label} value={line.label} maxLength={100} onChange={(e) => editLine(index, { label: e.target.value })} />
                  {percentage
                    ? <input aria-label={t.lines.percent} inputMode="decimal" value={line.percent ?? ""} onChange={(e) => editLine(index, { percent: e.target.value })} />
                    : <input aria-label={t.lines.amount} inputMode="decimal" value={line.amount ?? ""} onChange={(e) => editLine(index, { amount: e.target.value })} />}
                  <select aria-label={t.lines.kind} value={line.kind ?? "spending"} onChange={(e) => editLine(index, { kind: e.target.value as DraftLine["kind"] })}>
                    <option value="spending">{t.kinds.spending}</option><option value="savings">{t.kinds.savings}</option><option value="debt">{t.kinds.debt}</option>
                  </select>
                  {line.source && line.source.kind !== "user" && (
                    <span className="bw-badge" title={[line.source.provider, line.source.retrieved_at, line.source.note].filter(Boolean).join(" · ")}>{t.sources[line.source.kind]}</span>
                  )}
                  <button type="button" className="bw-button bw-button-small bw-button-outline" aria-label={t.lines.remove.replace("{label}", line.label)}
                    onClick={() => { setPlan((current) => current && { ...current, lines: current.lines.filter((_, i) => i !== index) }); setAcknowledged(false); }}>×</button>
                </div>
              ))}
              <button type="button" className="bw-button bw-button-small" onClick={() => edit({ lines: [...plan.lines, { label: "", kind: "spending" }] })}>{t.lines.add}</button>
            </fieldset>
          )}

          <dl className="bw-budget-draft-totals" aria-label={t.totals.planned}>
            <dt>{t.totals.planned}</dt><dd data-testid="draft-planned">{fromMinor(totals.plannedMinor)}</dd>
            {totals.unallocatedMinor !== null && <><dt>{t.totals.unallocated}</dt><dd data-testid="draft-unallocated">{fromMinor(totals.unallocatedMinor)}</dd></>}
            {totals.savingsMinor > 0 && <><dt>{t.totals.savings}</dt><dd>{fromMinor(totals.savingsMinor)}</dd></>}
          </dl>
          {totals.invalidLines > 0 && <p className="bw-caption">{t.totals.invalid.replace("{count}", String(totals.invalidLines))}</p>}
          {totals.overAllocated && <p className="bw-message bw-message-warning">{t.totals.over}</p>}

          {issues.length > 0 && (
            <ul className="bw-budget-draft-issues">
              {issues.map((issue, i) => <li key={i}>{issue.field}: {t.issues[issue.code as keyof BudgetDraftsCopy["issues"]] ?? issue.code}</li>)}
            </ul>
          )}

          <button type="submit" className="bw-button" disabled={busy}>{t.preview.update}</button>

          {checked?.ok && checked.preview && <ImpactPreview preview={checked.preview} t={t} />}
          {checked?.ok && checked.expires_at && <p className="bw-caption">{t.preview.expires.replace("{time}", new Date(checked.expires_at).toLocaleTimeString())}</p>}
          {stale && <p className="bw-message bw-message-warning" role="alert">{t.preview.stale}</p>}

          {checked?.ok && (
            <div className="bw-actions">
              <label className="bwc-ack"><input type="checkbox" checked={acknowledged} disabled={stale || !checked.activatable} onChange={(e) => setAcknowledged(e.target.checked)} /> {t.confirm.acknowledge}</label>
              <button type="button" className="bw-button bw-button-dark" disabled={!canActivate} onClick={() => void confirm(true)}>{t.confirm.activate}</button>
              <button type="button" className="bw-button bw-button-outline" disabled={busy || stale} onClick={() => void confirm(false)}>{t.confirm.save}</button>
              <button type="button" className="bw-button bw-button-outline" disabled={busy} onClick={() => void reject()}>{t.confirm.reject}</button>
            </div>
          )}
        </form>
      )}
    </section>
  );
}

function ImpactPreview({ preview, t }: { preview: Record<string, any>; t: BudgetDraftsCopy }) {
  const rows: Array<{ label: string; planned: string; actual?: string }> =
    preview.allocations ?? preview.percentage?.allocations ?? [];
  return (
    <div className="bw-budget-draft-preview" aria-label={t.preview.heading}>
      <h4>{t.preview.heading}</h4>
      <dl>
        <dt>{t.fields.amount}</dt><dd data-testid="preview-amount">{preview.amount} {preview.currency}</dd>
        <dt>{t.preview.spentSoFar}</dt><dd>{preview.current_period?.spent}</dd>
        <dt>{t.preview.remaining}</dt><dd>{preview.current_period?.remaining}</dd>
        {preview.totals && <><dt>{t.totals.unallocated}</dt><dd>{preview.totals.unallocated}</dd></>}
        {preview.zero_based && <><dt>{t.totals.unallocated}</dt><dd>{preview.zero_based.unallocated}</dd></>}
        {preview.goal && <><dt>{t.methods.goal}</dt><dd>{preview.goal.remaining}{preview.goal.required_contribution ? ` (${preview.goal.required_contribution}/${preview.period})` : ""}</dd></>}
        {preview.revenue_expense && <><dt>{t.methods.revenue_expense}</dt><dd>{preview.revenue_expense.operating_profit} / {preview.revenue_expense.net_cash_impact}</dd></>}
      </dl>
      {rows.length > 0 && (
        <table className="bw-table">
          <tbody>{rows.map((row) => <tr key={row.label}><th scope="row">{row.label}</th><td>{row.planned}</td><td>{row.actual ?? ""}</td></tr>)}</tbody>
        </table>
      )}
    </div>
  );
}

// The server normalizes amounts ("600" → "600.00"); compare edits on a normalized form so a check that
// only reformatted numbers does not count as a change.
function normalizeForCompare(plan: DraftPlan) {
  const amount = (v?: string) => (v && /^[\d,]+(\.\d{1,2})?$/.test(v.trim()) ? Number(v.replace(/,/g, "")).toFixed(2) : v ?? "");
  return {
    name: plan.name ?? "", method: plan.method, period: plan.period, amount: amount(plan.amount),
    lines: plan.lines.map((line) => ({ label: line.label.trim(), amount: amount(line.amount), percent: line.percent ? Number(line.percent).toFixed(2) : "", kind: line.kind ?? "spending" })),
  };
}
