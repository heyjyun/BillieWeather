import { useEffect, useState, type FormEvent } from "react";
import { formatMoney } from "@billie/finance-core";
import { BudgetMethodPlan } from "./BudgetMethodPlan";
import { useI18n } from "../i18n";
import copy from "../i18n/budgetPlanning.json";
import { parseAmount } from "../components/EntryForm";
import { useFinance } from "../hooks/useFinance";
import { editBudgetPlan, loadBudgetPlan, FORECAST_FIELDS, type ForecastInputs, TRANSITIONS, type PlanEdit, type StoredPlan } from "../services/budgetPlanning";

export function BudgetPlanPanel({ id, currency }: { id: number; currency: string }) {
  const { store } = useFinance();
  const { locale, m } = useI18n();
  const x = copy[locale];
  const [current, setCurrent] = useState<StoredPlan>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    loadBudgetPlan(store, id).then((value) => { if (active) setCurrent(value); })
      .catch(() => { if (active) setError(x.invalid); });
    return () => { active = false; };
  }, [store, id, x.invalid]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || busy) return;
    const form = new FormData(event.currentTarget);
    const field = (key: string) => String(form.get(key) ?? "").trim();
    const cents = parseAmount(field("amount")) ?? -1;
    let edit: PlanEdit;
    switch (field("operation")) {
      case "allocate": edit = { operation: "allocate", allocation: { label: field("label"), amountCents: cents } }; break;
      case "transfer": edit = { operation: "transfer", from: field("from"), to: field("to"), amountCents: cents }; break;
      case "percentage": edit = { operation: "percentage", label: field("label"), basisPoints: parseAmount(field("percent")) ?? -1 }; break;
      case "forecast": edit = { operation: "forecast", inputs: Object.fromEntries(FORECAST_FIELDS.map((key) => [key, parseAmount(field(key) || "0") ?? -1])) as ForecastInputs }; break;
      case "contributed": edit = { operation: "contributed", amountCents: cents }; break;
      case "goal": edit = { operation: "goal", goal: { amountCents: cents, date: field("date") || null, frequency: (field("frequency") || null) as "weekly" | "monthly" | null } }; break;
      case "transition": edit = { operation: "transition", status: field("status") as keyof typeof TRANSITIONS, reason: field("reason") }; break;
      default: return;
    }
    setBusy(true);
    setError("");
    try {
      setCurrent(await editBudgetPlan(store, id, current, edit));
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : "";
      setError(code === "over_percent" || code === "over_limit" || code === "invalid_transfer" || code === "conflict" ? x[code] : x.invalid);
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
  return <section className="bw-panel">
    <h3>{x.plan}</h3>
    {error && <p role="alert">{error}</p>}
    {plan && <>
      <p>{m.ledger.budgets.templates.methods[plan.method]} · {x[plan.status]}</p>
      <h4>{x.allocations}</h4>
      <dl>{plan.allocations.map((line) => <div key={line.label}><dt>{line.label}</dt><dd>{formatMoney(line.amountCents, currency)}</dd></div>)}</dl>
      <form onSubmit={save} className="bw-form bw-form-grid">
        <input type="hidden" name="operation" value="allocate" />
        <label className="bw-field">{x.envelope}<input name="label" maxLength={100} required /></label>
        {amount(x.allocated)}
        {submit(m.ledger.common.save)}
      </form>
      {plan.allocations.length >= 2 && <form onSubmit={save} className="bw-form bw-form-grid">
        <input type="hidden" name="operation" value="transfer" />
        {(["from", "to"] as const).map((key, index) => <label className="bw-field" key={key}>{x[key]}
          <select name={key} defaultValue={plan.allocations[index].label}>{plan.allocations.map((row) => <option key={row.label}>{row.label}</option>)}</select>
        </label>)}
        {amount(x.allocated, undefined, "0.01")}
        {submit(x.transfer)}
      </form>}
      <h4>{x.goal}</h4>
      <form onSubmit={save} key={JSON.stringify(plan.goal)} className="bw-form bw-form-grid">
        <input type="hidden" name="operation" value="goal" />
        {amount(x.target, plan.goal?.amountCents, "0.01")}
        <label className="bw-field">{x.date}<input name="date" type="date" defaultValue={plan.goal?.date ?? ""} /></label>
        <label className="bw-field">{x.frequency}<select name="frequency" defaultValue={plan.goal?.frequency ?? ""}>
          <option value=""></option><option value="weekly">{x.weekly}</option><option value="monthly">{x.monthly}</option>
        </select></label>
        {submit(m.ledger.common.save)}
      </form>
      <BudgetMethodPlan current={current!} currency={currency} onSubmit={save} busy={busy} />
      {TRANSITIONS[plan.status].length > 0 && <form onSubmit={save} className="bw-form bw-form-grid">
        <input type="hidden" name="operation" value="transition" />
        <label className="bw-field">{x.status}<select name="status">{TRANSITIONS[plan.status].map((value) => <option key={value} value={value}>{x[value]}</option>)}</select></label>
        <label className="bw-field">{x.reason}<input name="reason" maxLength={255} /></label>
        {submit(m.ledger.common.save)}
      </form>}
      {plan.revisions.length > 0 && <><h4>{x.history}</h4><ol>{plan.revisions.slice(-20).reverse().map((revision, index) =>
        <li key={index}>{new Date(revision.at).toLocaleDateString(locale)} · {x[revision.edit.operation]}
          {revision.edit.operation === "transition" && <span> · {x[revision.edit.status]} {revision.edit.reason}</span>}
        </li>)}</ol></>}
    </>}
  </section>;
}
