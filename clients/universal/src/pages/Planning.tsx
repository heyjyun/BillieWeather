// Recurring entries (周期记账). Budgets moved to their own page (pages/Budgets.tsx, spec §3).
import { FREQUENCIES, localToday, type Frequency, type TransactionKind } from "@billie/finance-core";
import { allCategories } from "@billie/finance-core";
import { useEffect, useState, type FormEvent } from "react";
import { useDraftState } from "../hooks/useMode";
import { categoryChoices, indented, Money, PageHeading } from "../components/common";
import { parseAmount } from "../components/EntryForm";
import { useFinance } from "../hooks/useFinance";
import { categoryLabel, useI18n } from "../i18n";
import { LedgerError, type RecurringRule } from "../services/ledger";

const today = () => localToday();

/** `focus: "schedules"` opens on the recurring section (Recurring & Bills in the Feature Library). */
export function Planning({ focus = null }: { focus?: string | null } = {}) {
  const { m, t } = useI18n();
  const x = m.ledger.planning;
  const { store, accounts, customCategories, categoryTree, currency, refresh, transactions } = useFinance();
  const cur = currency ?? accounts[0]?.currency ?? "USD";
  const [rules, setRules] = useState<RecurringRule[]>([]);
  const [due, setDue] = useState(0);
  const [status, setStatus] = useState("");
  const [ruleForm, setRuleForm] = useDraftState<null | { id?: number; name: string; kind: TransactionKind; amount: string; accountId: string; toAccountId: string; category: string; frequency: Frequency; interval: string; startOn: string; endOn: string; autoPost: boolean }>("planning-page", "schedule", null);
  const live = accounts.filter((a) => !a.archived && !a.unassigned);
  const categories = allCategories(customCategories).filter((c) => categoryTree.kindOf(c) !== "transfer");
  // Pickers show the tree, indented, without hidden categories.
  const choices = (names: readonly string[], value?: string | null) => categoryChoices(categoryTree, names, value);

  const reload = async () => {
    setRules(await store.ledger.recurringRules());
    setDue((await store.ledger.dueOccurrences()).length);
  };
  useEffect(() => { void reload(); }, [store, transactions]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (focus === "schedules") document.getElementById("schedules-heading")?.scrollIntoView?.({ block: "start" });
  }, [focus]);

  async function act(action: () => Promise<unknown>, message = m.ledger.common.saved) {
    try {
      await action();
      await refresh();
      await reload();
      setStatus(message);
    } catch (caught) {
      setStatus(caught instanceof LedgerError ? m.ledger.errors[caught.code] ?? m.ledger.errors.unknown : m.ledger.errors.unknown);
    }
  }

  async function saveRule(event: FormEvent) {
    event.preventDefault();
    if (!ruleForm) return;
    const cents = parseAmount(ruleForm.amount);
    if (!cents) return setStatus(m.ledger.problems.amount_required);
    await act(() => store.ledger.saveRecurringRule({
      id: ruleForm.id, name: ruleForm.name, frequency: ruleForm.frequency, interval: Number(ruleForm.interval) || 1, startOn: ruleForm.startOn, endOn: ruleForm.endOn || null, autoPost: ruleForm.autoPost,
      template: { kind: ruleForm.kind, amountCents: cents, accountId: Number(ruleForm.accountId), toAccountId: ruleForm.kind === "transfer" ? Number(ruleForm.toAccountId) : null, category: ruleForm.kind === "transfer" ? null : ruleForm.category || null, description: ruleForm.name },
    }));
    setRuleForm(null);
  }

  return (
    <>
      <PageHeading eyebrow={x.eyebrow} title={x.title} />
      <p className="bw-sr-status" role="status" aria-live="polite">{status}</p>
      {status && <p className="bw-message bw-message-ok">{status}</p>}
      <section className="bw-panel" aria-labelledby="schedules-heading">
        <h2 id="schedules-heading">{x.schedules}</h2>
        <p className="bw-caption">{x.schedulesIntro}</p>
        <div className="bw-actions">
          <button type="button" className="bw-button bw-button-dark" onClick={() => setRuleForm({ name: "", kind: "expense", amount: "", accountId: String(live[0]?.id ?? ""), toAccountId: "", category: "", frequency: "monthly", interval: "1", startOn: today(), endOn: "", autoPost: false })}>{x.addSchedule}</button>
          {due > 0 && <button type="button" className="bw-button" onClick={async () => { let count = 0; await act(async () => { count = await store.ledger.postDue(); }); setStatus(t("ledger.planning.posted", { count })); }}>{t("ledger.planning.postDue", { count: due })}</button>}
        </div>
        {ruleForm && (
          <form className="bw-panel bw-entry-form" aria-label={x.addSchedule} onSubmit={saveRule}>
            <div className="bw-form-grid">
              <label className="bw-field"><span>{x.name}</span><input value={ruleForm.name} onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })} required maxLength={60} /></label>
              <label className="bw-field"><span>{m.ledger.entry.type}</span>
                <select value={ruleForm.kind} onChange={(e) => setRuleForm({ ...ruleForm, kind: e.target.value as TransactionKind })}>
                  {(["expense", "income", "transfer"] as TransactionKind[]).map((k) => <option key={k} value={k}>{m.ledger.kinds[k]}</option>)}
                </select>
              </label>
              <label className="bw-field"><span>{m.ledger.entry.amount}</span><input inputMode="decimal" value={ruleForm.amount} onChange={(e) => setRuleForm({ ...ruleForm, amount: e.target.value })} required /></label>
              <label className="bw-field"><span>{ruleForm.kind === "transfer" ? m.ledger.entry.from : m.ledger.entry.account}</span>
                <select value={ruleForm.accountId} onChange={(e) => setRuleForm({ ...ruleForm, accountId: e.target.value })}>{live.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
              </label>
              {ruleForm.kind === "transfer" ? (
                <label className="bw-field"><span>{m.ledger.entry.to}</span>
                  <select value={ruleForm.toAccountId} onChange={(e) => setRuleForm({ ...ruleForm, toAccountId: e.target.value })}><option value="">—</option>{live.filter((a) => String(a.id) !== ruleForm.accountId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
                </label>
              ) : (
                <label className="bw-field"><span>{m.ledger.entry.category}</span>
                  <select value={ruleForm.category} onChange={(e) => setRuleForm({ ...ruleForm, category: e.target.value })}>
                    <option value="">—</option>{choices(categories.filter((c) => ruleForm.kind === "income" || categoryTree.kindOf(c) !== "income"), ruleForm.category).map((c) => <option key={c.name} value={c.name}>{indented(categoryLabel(m, c.name), c.depth)}</option>)}
                  </select>
                </label>
              )}
              <label className="bw-field"><span>{x.frequency}</span>
                <select value={ruleForm.frequency} onChange={(e) => setRuleForm({ ...ruleForm, frequency: e.target.value as Frequency })}>{FREQUENCIES.map((f) => <option key={f} value={f}>{x.frequencies[f]}</option>)}</select>
              </label>
              <label className="bw-field"><span>{x.every}</span><input type="number" min={1} max={365} value={ruleForm.interval} onChange={(e) => setRuleForm({ ...ruleForm, interval: e.target.value })} /></label>
              <label className="bw-field"><span>{x.startOn}</span><input type="date" value={ruleForm.startOn} onChange={(e) => setRuleForm({ ...ruleForm, startOn: e.target.value })} required /></label>
              <label className="bw-field"><span>{x.endOn} <small>({m.ledger.common.optional})</small></span><input type="date" value={ruleForm.endOn} onChange={(e) => setRuleForm({ ...ruleForm, endOn: e.target.value })} /></label>
              <label className="bw-check"><input type="checkbox" checked={ruleForm.autoPost} onChange={(e) => setRuleForm({ ...ruleForm, autoPost: e.target.checked })} /> {x.autoPost}</label>
            </div>
            <p className="bw-caption">{t("ledger.planning.preview", { dates: store.ledger.previewOccurrences(ruleForm.startOn, ruleForm.frequency, Number(ruleForm.interval) || 1, 4, ruleForm.endOn || null).join(", ") })}</p>
            <div className="bw-actions">
              <button type="submit" className="bw-button bw-button-dark">{m.ledger.common.save}</button>
              <button type="button" className="bw-button bw-button-outline" onClick={() => setRuleForm(null)}>{m.ledger.common.cancel}</button>
            </div>
          </form>
        )}
        {rules.length === 0 ? <p>{x.noSchedules}</p> : (
          <ul className="bw-tx-table">
            {rules.map((rule) => (
              <li key={rule.id} className={rule.paused ? "is-excluded" : ""}>
                <div className="bw-tx-main">
                  <strong>{rule.name}</strong>
                  <small>{m.ledger.kinds[rule.template.kind]} · {x.frequencies[rule.frequency]}{rule.interval > 1 ? ` ×${rule.interval}` : ""} · {rule.paused ? x.paused : rule.nextOn ? t("ledger.planning.next", { date: rule.nextOn }) : x.ended}{rule.autoPost ? ` · ${x.autoPost}` : ""}</small>
                </div>
                <Money cents={rule.template.kind === "income" ? rule.template.amountCents : -rule.template.amountCents} currency={cur} signed />
                <div className="bw-row-actions">
                  <button type="button" className="bw-link-button" onClick={() => setRuleForm({ id: rule.id, name: rule.name, kind: rule.template.kind, amount: (rule.template.amountCents / 100).toFixed(2), accountId: String(rule.template.accountId), toAccountId: String(rule.template.toAccountId ?? ""), category: rule.template.category ?? "", frequency: rule.frequency, interval: String(rule.interval), startOn: rule.startOn, endOn: rule.endOn ?? "", autoPost: rule.autoPost })}>{m.ledger.common.edit}</button>
                  <button type="button" className="bw-link-button" onClick={() => act(() => store.ledger.setRecurringPaused(rule.id, !rule.paused))}>{rule.paused ? x.resume : x.pause}</button>
                  {!rule.paused && rule.nextOn && <button type="button" className="bw-link-button" onClick={() => act(() => store.ledger.skipOccurrence(rule.id))}>{x.skip}</button>}
                  <button type="button" className="bw-link-button bw-danger" onClick={() => act(() => store.ledger.deleteRecurringRule(rule.id))}>{m.ledger.common.delete}</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
