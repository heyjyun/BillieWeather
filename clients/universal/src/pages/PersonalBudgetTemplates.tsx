import { useEffect, useState, type FormEvent } from "react";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import copy from "../i18n/budgetPlanning.json";
import { deletePersonalTemplate, personalTemplates, savePersonalTemplate, type BudgetDraft, type PersonalTemplate } from "../services/budgetTemplates";

export function PersonalBudgetTemplates({ draft, creating, onUse }: { draft: BudgetDraft; creating: boolean; onUse: (draft: BudgetDraft) => void }) {
  const { store } = useFinance();
  const { locale, m } = useI18n();
  const x = copy[locale];
  const [templates, setTemplates] = useState<PersonalTemplate[]>([]);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<PersonalTemplate | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    personalTemplates(store).then((items) => { if (active) setTemplates(items); })
      .catch(() => { if (active) setError(x.invalid); });
    return () => { active = false; };
  }, [store, x.invalid]);

  async function change(action: () => Promise<void>) {
    setError("");
    try {
      await action();
      setName("");
      setEditing(null);
    } catch (cause) {
      setError(cause instanceof Error && cause.message === "conflict" ? x.conflict : x.invalid);
    }
    try { setTemplates(await personalTemplates(store)); } catch { setError(x.invalid); }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void change(() => savePersonalTemplate(store, name, draft, editing ?? undefined));
  }

  if (!creating && templates.length === 0 && !error) return null;
  return <section className="bw-panel bw-section-gap">
    <h2>{x.my_templates}</h2>
    {error && <p role="alert">{error}</p>}
    {creating && <form onSubmit={save} className="bw-form bw-form-grid">
      <label>{x.template_name}<input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <button type="submit" className="bw-button bw-button-outline">{editing ? m.ledger.common.save : x.save_template}</button>
      {editing && <button type="button" onClick={() => { setEditing(null); setName(""); }}>{m.ledger.budgets.cancel}</button>}
    </form>}
    <ul>{templates.map((template) => <li key={template.id}>
      <strong>{template.name}</strong>
      <button type="button" className="bw-link-button" onClick={() => { setEditing(null); setName(""); onUse(template.draft); }}>{x.use_template}</button>
      <button type="button" className="bw-link-button" onClick={() => { setEditing(template); setName(template.name); onUse(template.draft); }}>{x.edit_template}</button>
      <button type="button" className="bw-link-button bw-danger" onClick={() => void change(() => deletePersonalTemplate(store, template))}>{m.ledger.common.delete}</button>
    </li>)}</ul>
  </section>;
}
