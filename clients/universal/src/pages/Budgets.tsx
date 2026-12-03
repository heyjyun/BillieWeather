import { WebsiteBookEditor } from "../components/WebsiteBookEditor";
import { PersonalBudgetTemplates } from "./PersonalBudgetTemplates";
import { BudgetPlanPanel } from "./BudgetPlanPanel";
import { PLANNING_METHODS, type PlanningMethod } from "../services/budgetPlanning";
import planningCopy from "../i18n/budgetPlanning.json";
import { formatMoney, allCategories } from "@billie/finance-core";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useDraftState } from "../hooks/useMode";
import { categoryChoices, indented, PageHeading } from "../components/common";
import { parseAmount } from "../components/EntryForm";
import { PlanWithBillie } from "../components/PlanWithBillie";
import { useFinance } from "../hooks/useFinance";
import { categoryLabel, useI18n } from "../i18n";
import fxCopy from "../i18n/fx.json";
import { LedgerError, type Budget, type Dimension } from "../services/ledger";
import {
  BUDGET_TEMPLATES, searchTemplates, templatesByCategory, TEMPLATE_CATEGORIES,
  type BudgetTemplate, type TemplateCategory,
} from "../../../../packages/finance-core/src/budget/templates";

const INITIAL_TEMPLATE_COUNT = 6;

/** `focus: "budget-<cents>"` (from NextStep's overspend/underbudgeted nudges) opens the create form
 * pre-filled with that suggested amount. */
export function Budgets(props: { focus?: string | null } = {}) {
  const { activeDatabaseId } = useFinance();
  return <BookBudgets key={activeDatabaseId} {...props} />;
}
function BookBudgets({ focus = null }: { focus?: string | null }) {
  const { m, t, locale } = useI18n();
  const x = m.ledger.budgets;
  const { store, activeDatabaseId, accounts, customCategories, categoryTree, currency, refresh, transactions } = useFinance();
  const cur = currency ?? accounts[0]?.currency ?? "USD";
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [projects, setProjects] = useState<Dimension[]>([]);
  const [monthStart, setMonthStart] = useState(1);
  const [status, setStatus] = useState("");
  const [planId, setPlanId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<TemplateCategory | null>(null);
  const [showAllTemplates, setShowAllTemplates] = useState(false);
  const [budgetForm, setBudgetForm] = useDraftState(`${activeDatabaseId}:budgets-page`, "budget", { method: "simple" as PlanningMethod, period: "month" as "month" | "year", scope: "", amount: focus?.startsWith("budget-") && /^\d+$/.test(focus.slice(7)) ? (Number(focus.slice(7)) / 100).toFixed(2) : "", alert: "90" });
  const categories = allCategories(customCategories).filter((c) => categoryTree.kindOf(c) !== "transfer" && categoryTree.kindOf(c) !== "income");
  const choices = (names: readonly string[], value?: string | null) => categoryChoices(categoryTree, names, value);

  const reload = async () => {
    setBudgets(await store.ledger.budgets());
    setProjects(await store.ledger.dimensions("project"));
    setMonthStart(await store.ledger.monthStartDay());
  };
  useEffect(() => { void reload(); }, [store, transactions]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (focus?.startsWith("budget-")) setCreating(true);
  }, [focus]);

  async function act(action: () => Promise<unknown>, message = m.ledger.common.saved) {
    try {
      await action();
      await refresh();
      await reload();
      setStatus(message);
      return true;
    } catch (caught) {
      setStatus(caught instanceof LedgerError ? m.ledger.errors[caught.code] ?? m.ledger.errors.unknown : m.ledger.errors.unknown);
      return false;
    }
  }

  async function addBudget(event: FormEvent) {
    event.preventDefault();
    const cents = parseAmount(budgetForm.amount);
    if (!cents) return setStatus(m.ledger.problems.amount_required);
    const kind = budgetForm.scope.slice(0, 1);
    const value = budgetForm.scope.slice(2);
    const saved = await act(() => store.ledger.saveBudget({ period: budgetForm.period, category: kind === "c" ? value : null, projectId: kind === "p" ? Number(value) : null, amountCents: cents, alertPercent: Number(budgetForm.alert) || 90, ...(budgetForm.method && budgetForm.method !== "simple" ? { planningMethod: budgetForm.method } : {}) }));
    if (!saved) return;
    setBudgetForm({ ...budgetForm, amount: "" });
    setCreating(false);
  }

  function useTemplate(template: BudgetTemplate) {
    setBudgetForm({ ...budgetForm, method: template.recommendedMethod, period: template.recommendedPeriod === "year" ? "year" : "month", scope: "" });
    setCreating(true);
    document.getElementById("budget-create-form")?.scrollIntoView?.({ block: "center" });
  }

  const results = useMemo(() => {
    const base = category ? templatesByCategory(category) : BUDGET_TEMPLATES;
    return query.trim() ? searchTemplates(query, base) : base.map((template) => ({ template, score: 0 }));
  }, [query, category]);
  const visibleTemplates = showAllTemplates || query.trim() || category ? results : results.slice(0, INITIAL_TEMPLATE_COUNT);

  const billieSuggestions = budgets.length === 0 ? x.billie.suggestionsEmpty : x.billie.suggestionsActive;

  return (
    <>
      <PageHeading eyebrow={x.eyebrow} title={x.title}>
        <button type="button" className="bw-button bw-button-dark" onClick={() => setCreating((was) => !was)}>{creating ? x.cancel : x.newBudget}</button>
      </PageHeading>
      <p className="bw-caption">{x.subtitle}</p>
      <WebsiteBookEditor page="budgets" />
      <p className="bw-sr-status" role="status" aria-live="polite">{status}</p>
      {status && <p className="bw-message bw-message-ok">{status}</p>}

      <PlanWithBillie heading={x.billie.heading} placeholder={x.billie.placeholder} suggestions={billieSuggestions} />

      {budgets.length === 0 && !creating && (
        <section className="bw-panel bw-section-gap" aria-labelledby="budgets-empty-heading">
          <h2 id="budgets-empty-heading">{x.empty.title}</h2>
          <p className="bw-caption">{x.empty.body}</p>
          <div className="bw-actions">
            <button type="button" className="bw-button bw-button-dark" onClick={() => document.getElementById("plan-with-billie-heading")?.scrollIntoView?.({ block: "start" })}>{x.empty.withBillie}</button>
            <button type="button" className="bw-button bw-button-outline" onClick={() => document.getElementById("budget-templates-heading")?.scrollIntoView?.({ block: "start" })}>{x.empty.exploreTemplates}</button>
            <button type="button" className="bw-button bw-button-outline" onClick={() => setCreating(true)}>{x.empty.manually}</button>
          </div>
        </section>
      )}

      {creating && (
        <section className="bw-panel bw-section-gap" aria-labelledby="budget-create-heading">
          <h2 id="budget-create-heading">{x.addBudget}</h2>
          <p className="bw-caption">{x.budgetsIntro}</p>
          <label className="bw-field">
            <span>{x.monthStart}</span>
            <input type="number" min={1} max={28} value={monthStart} onChange={(e) => setMonthStart(Number(e.target.value))} onBlur={() => act(() => store.ledger.setMonthStartDay(Math.min(28, Math.max(1, monthStart))))} />
            <small>{x.monthStartHelp}</small>
          </label>
          <form id="budget-create-form" className="bw-form-grid" aria-label={x.addBudget} onSubmit={addBudget}>
            <label className="bw-field"><span>{planningCopy[locale].method}</span>
              <select value={budgetForm.method ?? "simple"} onChange={(e) => setBudgetForm({ ...budgetForm, method: e.target.value as PlanningMethod })}>
                {PLANNING_METHODS.map((key) => <option key={key} value={key}>{x.templates.methods[key]}</option>)}
              </select>
            </label>
            <label className="bw-field"><span>{x.period}</span>
              <select value={budgetForm.period} onChange={(e) => setBudgetForm({ ...budgetForm, period: e.target.value as "month" | "year" })}><option value="month">{x.month}</option><option value="year">{x.year}</option></select>
            </label>
            <label className="bw-field"><span>{x.scope}</span>
              <select value={budgetForm.scope} onChange={(e) => setBudgetForm({ ...budgetForm, scope: e.target.value })}>
                <option value="">{x.everything}</option>
                <optgroup label={m.ledger.entry.category}>{choices(categories).map((c) => <option key={c.name} value={`c:${c.name}`}>{indented(categoryLabel(m, c.name), c.depth)}</option>)}</optgroup>
                {projects.length > 0 && <optgroup label={m.ledger.entry.project}>{projects.map((p) => <option key={p.id} value={`p:${p.id}`}>{p.name}</option>)}</optgroup>}
              </select>
            </label>
            <label className="bw-field"><span>{m.ledger.entry.amount}</span><input inputMode="decimal" value={budgetForm.amount} onChange={(e) => setBudgetForm({ ...budgetForm, amount: e.target.value })} required /></label>
            <label className="bw-field"><span>{x.alert}</span><input type="number" min={1} max={100} value={budgetForm.alert} onChange={(e) => setBudgetForm({ ...budgetForm, alert: e.target.value })} /></label>
            <button type="submit" className="bw-button">{x.addBudget}</button>
          </form>
        </section>
      )}

      <PersonalBudgetTemplates draft={{ ...budgetForm, method: budgetForm.method ?? "simple" }} creating={creating} onUse={(draft) => { setBudgetForm(draft); setCreating(true); }} />

      {budgets.length > 0 && (
        <section className="bw-panel bw-section-gap" aria-labelledby="my-budgets-heading">
          <h2 id="my-budgets-heading">{x.myBudgets}</h2>
          <ul className="bw-tx-table">
            {budgets.map((budget) => (
              <li key={budget.id}>
                <div className="bw-tx-main">
                  <strong>{budget.category ? categoryLabel(m, budget.category) : budget.projectName ?? x.everything}</strong>
                  <small>{budget.period === "month" ? x.month : x.year} · {t("ledger.budgets.periodRange", { from: budget.from, to: budget.to })}</small>
                  <div className="bw-usage-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(budget.status.ratio * 100))} aria-label={t("ledger.budgets.spent", { spent: formatMoney(budget.status.spentMinor, cur), limit: formatMoney(budget.amountCents, cur) })}>
                    <span className={budget.status.level === "over" ? "bw-usage-5" : budget.status.level === "warning" ? "bw-usage-3" : "bw-usage-1"} style={{ width: `${Math.min(100, budget.status.ratio * 100)}%` }} />
                  </div>
                  {Boolean(budget.missingValuations) && <small role="status">{fxCopy[locale].known_only}</small>}
                  <small className={budget.status.level === "ok" ? "" : "bw-negative"}>
                    {t("ledger.budgets.spent", { spent: formatMoney(budget.status.spentMinor, cur), limit: formatMoney(budget.amountCents, cur) })} · {budget.status.remainingMinor >= 0 ? t("ledger.budgets.left", { amount: formatMoney(budget.status.remainingMinor, cur) }) : t("ledger.budgets.over", { amount: formatMoney(-budget.status.remainingMinor, cur) })}
                  </small>
                </div>
                <button type="button" className="bw-link-button" aria-expanded={planId === budget.id} onClick={() => setPlanId(planId === budget.id ? null : budget.id)}>{planningCopy[locale].plan}</button>
                {planId === budget.id && <BudgetPlanPanel key={budget.id} id={budget.id} currency={cur} />}
                <button type="button" className="bw-link-button bw-danger" onClick={() => act(() => store.ledger.deleteBudget(budget.id))}>{m.ledger.common.delete}</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="bw-panel bw-section-gap" aria-labelledby="budget-templates-heading">
        <h2 id="budget-templates-heading">{x.templates.heading}</h2>
        <label className="bw-field">
          <span className="bw-sr-only">{x.templates.search}</span>
          <input type="search" value={query} placeholder={x.templates.search} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="bw-actions" role="group" aria-label={x.templates.heading}>
          <button type="button" className={category === null ? "bw-button bw-button-dark" : "bw-button bw-button-outline"} onClick={() => setCategory(null)}>{x.templates.all}</button>
          {TEMPLATE_CATEGORIES.map((key) => (
            <button key={key} type="button" className={category === key ? "bw-button bw-button-dark" : "bw-button bw-button-outline"} onClick={() => setCategory(key)}>{x.templates.categories[key]}</button>
          ))}
        </div>
        {visibleTemplates.length === 0 ? (
          <div>
            <p>{x.templates.noMatch}</p>
            <button type="button" className="bw-button bw-button-outline" onClick={() => document.getElementById("plan-with-billie-heading")?.scrollIntoView?.({ block: "start" })}>{x.templates.createCustom}</button>
          </div>
        ) : (
          <ul className="bw-db-grid">
            {visibleTemplates.map(({ template }) => (
              <li key={template.id} className="bw-library-card">
                <strong>{template.name}</strong>
                <p className="bw-caption">{template.description}</p>
                <small className="bw-caption">{t("ledger.budgets.templates.hint", { method: x.templates.methods[template.recommendedMethod], period: x.templates.periods[template.recommendedPeriod] })}</small>
                <button type="button" className="bw-button bw-button-outline" onClick={() => useTemplate(template)}>{x.templates.use}</button>
              </li>
            ))}
          </ul>
        )}
        {!query.trim() && !category && results.length > INITIAL_TEMPLATE_COUNT && (
          <button type="button" className="bw-link-button" onClick={() => setShowAllTemplates((was) => !was)}>{showAllTemplates ? x.templates.showLess : x.templates.viewAll}</button>
        )}
      </section>
    </>
  );
}
