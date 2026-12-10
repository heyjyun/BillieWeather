import { useCallback, useEffect, useState, type FormEvent } from "react";
import { formatMoney, localToday } from "@billie/finance-core";
import { BudgetMethodPlan } from "./BudgetMethodPlan";
import { useI18n } from "../i18n";
import copy from "../i18n/budgetPlanning.json";
import { parseAmount } from "../components/EntryForm";
import { useFinance } from "../hooks/useFinance";
import {
  budgetMethodStatus, loadBudgetPlan, planComponents, FORECAST_FIELDS, GOAL_FREQUENCIES, ZERO_BASED_KINDS,
  type BudgetActuals, type ForecastInputs, TRANSITIONS, type PlanEdit, type StoredPlan,
} from "../services/budgetPlanning";
import { editBudgetPlan, loadBudgetActuals } from "../services/budgetPlanningDevice";
import { REVENUE_EXPENSE_LINE_KINDS, type GoalFrequency, type HybridComponent, type LimitWindow, type PercentageGroup, type RevenueExpenseLineKind, type ZeroBasedKind } from "../../../../packages/finance-core/src/budget/methods";

type Copy = (typeof copy)["en"];

export function BudgetPlanPanel({ id, currency }: { id: number; currency: string }) {
  const { store } = useFinance();
  const { locale, m } = useI18n();
  const x = copy[locale] as Copy;
  const [current, setCurrent] = useState<StoredPlan>();
  const [actuals, setActuals] = useState<BudgetActuals>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refreshActuals = useCallback(() => loadBudgetActuals(store, id).then(setActuals).catch(() => setActuals(undefined)), [store, id]);
  useEffect(() => {
    let active = true;
    loadBudgetPlan(store, id).then((value) => { if (active) setCurrent(value); })
      .catch(() => { if (active) setError(x.invalid); });
    void refreshActuals();
    return () => { active = false; };
  }, [store, id, x.invalid, refreshActuals]);

  function message(code: string): string {
    if (code === "over_percent" || code === "over_limit" || code === "invalid_transfer" || code === "conflict" || code === "invalid") return x[code];
    return (x as unknown as Record<string, string>)[`issue_${code}`] ?? x.invalid;
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || busy) return;
    const form = new FormData(event.currentTarget);
    const field = (key: string) => String(form.get(key) ?? "").trim();
    const cents = parseAmount(field("amount")) ?? -1;
    let edit: PlanEdit;
    switch (field("operation")) {
      case "allocate": edit = { operation: "allocate", allocation: { label: field("label"), amountCents: cents,
        ...(field("category") ? { category: field("category") } : {}), ...(field("kind") ? { kind: field("kind") as ZeroBasedKind } : {}) } }; break;
      case "remove": edit = { operation: "remove", label: field("label") }; break;
      case "transfer": edit = { operation: "transfer", from: field("from"), to: field("to"), amountCents: cents }; break;
      case "percentage": edit = { operation: "percentage", label: field("label"), basisPoints: parseAmount(field("percent")) ?? -1,
        group: (field("group") || undefined) as PercentageGroup | undefined, category: field("category") || null }; break;
      case "preset": edit = { operation: "preset", labels: { needs: x.group_needs, wants: x.group_wants, savings: x.group_savings } }; break;
      case "funding_basis": edit = { operation: "funding_basis", basis: field("basis") as "amount" | "income" }; break;
      case "forecast": edit = { operation: "forecast", inputs: Object.fromEntries(FORECAST_FIELDS.map((key) => [key, parseAmount(field(key) || "0") ?? -1])) as ForecastInputs }; break;
      case "forecast_line": edit = { operation: "forecast_line", label: field("label"), amountCents: cents, kind: field("kind") as RevenueExpenseLineKind, category: field("category") || null }; break;
      case "contributed": edit = { operation: "contributed", amountCents: cents }; break;
      case "contribution": edit = { operation: "contribution", on: field("on") || localToday(), amountCents: cents }; break;
      case "planned_contribution": edit = { operation: "planned_contribution", amountCents: field("amount") ? cents : null }; break;
      case "goal": edit = { operation: "goal", goal: { amountCents: cents, date: field("date") || null, frequency: (field("frequency") || null) as GoalFrequency | null } }; break;
      case "components": edit = { operation: "components", components: form.getAll("components").map(String) as HybridComponent[] }; break;
      case "limit": edit = { operation: "limit", amountCents: cents, window: field("window") as LimitWindow }; break;
      case "transition": edit = { operation: "transition", status: field("status") as keyof typeof TRANSITIONS, reason: field("reason") }; break;
      default: return;
    }
    setBusy(true);
    setError("");
    try {
      setCurrent(await editBudgetPlan(store, id, current, edit));
      void refreshActuals();
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : "";
      setError(message(code));
      if (code === "conflict") {
        try { setCurrent(await loadBudgetPlan(store, id)); } catch { setCurrent(undefined); }
      }
    } finally {
      setBusy(false);
    }
  }
  const amount = (label: string, initial?: number, min = "0") => <label className="bw-field">{label}
    <input name="amount" type="number" step="0.01" min={min} required defaultValue={initial === undefined ? "" : (initial / 100).toFixed(2)} />
  </label>;
  const submit = (label: string) => <button type="submit" className="bw-button bw-button-outline" disabled={busy}>{label}</button>;
  const plan = current?.plan;
  const parts = plan ? (plan.method === "hybrid" ? planComponents(plan) : [plan.method]) : [];
  // Allocation lines exist for spending limits (legacy), category, envelope, zero-based and hybrid budgets;
  // with envelope + percentage the shares fund the envelopes, so lines are not entered twice.
  const lineMethod = !!plan && (["simple", "category", "envelope", "zero_based"].includes(plan.method) ||
    (plan.method === "hybrid" && (!plan.components?.length || ((parts.includes("category") || parts.includes("envelope")) && !(parts.includes("envelope") && parts.includes("percentage"))))));
  const showGoal = !!plan && (plan.method === "goal" || parts.includes("goal") || !!plan.goal);
  const status = plan && current && actuals ? budgetMethodStatus(plan, current.limit, actuals) : null;
  return <section className="bw-panel">
    <h3>{x.plan}</h3>
    {error && <p role="alert">{error}</p>}
    {plan && <>
      <p>{m.ledger.budgets.templates.methods[plan.method]} · {x[plan.status]}</p>
      {actuals && actuals.missing > 0 && <p role="status">{x.fx_missing}</p>}
      {lineMethod && <>
        <h4>{x.allocations}</h4>
        <dl>{plan.allocations.map((line) => <div key={line.label}><dt>{line.label}{line.category ? ` · ${line.category}` : ""}{line.kind ? ` · ${x[`kind_${line.kind}`]}` : ""}</dt>
          <dd>{formatMoney(line.amountCents, currency, locale)}</dd></div>)}</dl>
        <form onSubmit={save} className="bw-form bw-form-grid">
          <input type="hidden" name="operation" value="allocate" />
          <label className="bw-field">{x.envelope}<input name="label" maxLength={100} required /></label>
          {amount(x.allocated)}
          <label className="bw-field">{x.category_line}<input name="category" maxLength={100} /></label>
          {plan.method === "zero_based" && <label className="bw-field">{x.kind}<select name="kind">{ZERO_BASED_KINDS.map((kind) => <option key={kind} value={kind}>{x[`kind_${kind}`]}</option>)}</select></label>}
          {submit(m.ledger.common.save)}
        </form>
        {plan.allocations.length > 0 && <form onSubmit={save} className="bw-form bw-form-grid">
          <input type="hidden" name="operation" value="remove" />
          <label className="bw-field">{x.envelope}<select name="label">{plan.allocations.map((row) => <option key={row.label}>{row.label}</option>)}</select></label>
          {submit(x.remove)}
        </form>}
        {plan.allocations.length >= 2 && <form onSubmit={save} className="bw-form bw-form-grid">
          <input type="hidden" name="operation" value="transfer" />
          {(["from", "to"] as const).map((key, index) => <label className="bw-field" key={key}>{x[key]}
            <select name={key} defaultValue={plan.allocations[index].label}>{plan.allocations.map((row) => <option key={row.label}>{row.label}</option>)}</select>
          </label>)}
          {amount(x.allocated, undefined, "0.01")}
          {submit(parts.includes("envelope") ? x.move_funds : x.transfer)}
        </form>}
      </>}
      {parts.includes("revenue_expense") && <>
        <h4>{x.forecast_lines}</h4>
        <dl>{plan.allocations.map((line) => <div key={line.label}><dt>{line.label} · {x[`kind_${line.kind as RevenueExpenseLineKind}`]}{line.category ? ` · ${line.category}` : ""}</dt>
          <dd>{formatMoney(line.amountCents, currency, locale)}</dd></div>)}</dl>
        <form onSubmit={save} className="bw-form bw-form-grid">
          <input type="hidden" name="operation" value="forecast_line" />
          <label className="bw-field">{x.line_label}<input name="label" maxLength={100} required /></label>
          {amount(x.allocated)}
          <label className="bw-field">{x.kind}<select name="kind">{REVENUE_EXPENSE_LINE_KINDS.map((kind) => <option key={kind} value={kind}>{x[`kind_${kind}`]}</option>)}</select></label>
          <label className="bw-field">{x.category_line}<input name="category" maxLength={100} /></label>
          {submit(m.ledger.common.save)}
        </form>
        {plan.allocations.length > 0 && <form onSubmit={save} className="bw-form bw-form-grid">
          <input type="hidden" name="operation" value="remove" />
          <label className="bw-field">{x.line_label}<select name="label">{plan.allocations.map((row) => <option key={row.label}>{row.label}</option>)}</select></label>
          {submit(x.remove)}
        </form>}
      </>}
      {showGoal && <>
        <h4>{x.goal}</h4>
        <form onSubmit={save} key={JSON.stringify(plan.goal)} className="bw-form bw-form-grid">
          <input type="hidden" name="operation" value="goal" />
          {amount(x.target, plan.goal?.amountCents, "0.01")}
          <label className="bw-field">{x.date}<input name="date" type="date" defaultValue={plan.goal?.date ?? ""} /></label>
          <label className="bw-field">{x.frequency}<select name="frequency" defaultValue={plan.goal?.frequency ?? ""}>
            <option value=""></option>{GOAL_FREQUENCIES.map((frequency) => <option key={frequency} value={frequency}>{x[frequency]}</option>)}
          </select></label>
          {submit(m.ledger.common.save)}
        </form>
      </>}
      <BudgetMethodPlan current={current!} currency={currency} status={status} onSubmit={save} busy={busy} />
      {TRANSITIONS[plan.status].length > 0 && <form onSubmit={save} className="bw-form bw-form-grid">
        <input type="hidden" name="operation" value="transition" />
        <label className="bw-field">{x.status}<select name="status">{TRANSITIONS[plan.status].map((value) => <option key={value} value={value}>{x[value]}</option>)}</select></label>
        <label className="bw-field">{x.reason}<input name="reason" maxLength={255} /></label>
        {submit(m.ledger.common.save)}
      </form>}
      {plan.revisions.length > 0 && <><h4>{x.history}</h4><ol>{plan.revisions.slice(-20).reverse().map((revision, index) =>
        <li key={index}>{new Date(revision.at).toLocaleDateString(locale)} · {(x as Record<string, unknown>)[revision.edit.operation] as string ?? x.update}
          {revision.edit.operation === "transition" && <span> · {x[revision.edit.status]} {revision.edit.reason}</span>}
        </li>)}</ol></>}
    </>}
  </section>;
}
