import type { FormEvent, ReactNode } from "react";
import { formatMoney } from "@billie/finance-core";
import type {
  BudgetMethodLevel, CategoryPlanStatus, EnvelopePlanStatus, GoalPlanStatus, HybridPlanStatus, MethodIssue, PaceForecast, PercentagePlanStatus,
  RevenueExpenseStatus, SpendingLimitStatus, ZeroBasedPlanStatus,
} from "../../../../packages/finance-core/src/budget/methods";
import { FORECAST_FIELDS, HYBRID_COMPONENTS, LIMIT_WINDOWS, PERCENTAGE_GROUPS, planComponents, type BudgetMethodStatus, type StoredPlan } from "../services/budgetPlanning";
import { useI18n } from "../i18n";
import copy from "../i18n/budgetPlanning.json";

type Copy = (typeof copy)["en"];

/** Method-specific dashboard (§14/§16) and the forms only that method uses (§6). Forecasts are labelled as estimates. */
export function BudgetMethodPlan({ current, currency, status, onSubmit, busy }: {
  current: StoredPlan; currency: string; status: BudgetMethodStatus | null; onSubmit: (event: FormEvent<HTMLFormElement>) => void; busy: boolean;
}) {
  const { locale, m } = useI18n();
  const x = copy[locale] as Copy;
  const { plan } = current;
  const money = (value: number | null | undefined) => (value === null || value === undefined ? "—" : formatMoney(value, currency, locale));
  const text = (key: string) => (x as unknown as Record<string, string>)[key] ?? x.invalid;
  const submit = <button type="submit" className="bw-button bw-button-outline" disabled={busy}>{m.ledger.common.save}</button>;
  const level = (value: BudgetMethodLevel) => <span className={`bw-budget-level bw-budget-level-${value}`}>{x[`level_${value}`]}</span>;
  const forecast = (value: PaceForecast) => <p>{x.forecast_end} · {value.reliable ? money(value.forecastMinor) : x.insufficient_forecast}</p>;
  const issues = (list: MethodIssue[]) => list.length > 0 && <ul className="bw-budget-issues">{list.map((entry, index) =>
    <li key={index} role={entry.severity === "error" ? "alert" : undefined}>{text(`issue_${entry.code}`)}{entry.label ? ` (${entry.label})` : ""}</li>)}</ul>;
  const parts = plan.method === "hybrid" ? planComponents(plan) : [plan.method];
  const has = (part: string) => parts.includes(part as never);

  const simple = (s: SpendingLimitStatus) => <>
    <p>{level(s.level)} · {x.spent} {money(s.actualMinor)} / {money(s.limitMinor)} · {x.remaining} {money(s.remainingMinor)}</p>
    {forecast(s.forecast)}
  </>;
  const category = (s: CategoryPlanStatus) => <>
    <p>{level(s.level)} · {x.planned} {money(s.plannedMinor)} · {x.unallocated} {money(s.unallocatedMinor)} · {x.unplanned} {money(s.unplannedActualMinor)}</p>
    <table className="bw-table"><tbody>{s.lines.map((line) => <tr key={line.label}><td>{line.label}</td><td>{line.category ?? "—"}</td>
      <td>{money(line.actualMinor)} / {money(line.plannedMinor)}</td><td>{level(line.level)}</td></tr>)}</tbody></table>
    {forecast(s.forecast)}{issues(s.issues)}
  </>;
  const envelope = (s: EnvelopePlanStatus) => <>
    <p>{level(s.level)} · {x.unassigned} {money(s.unassignedMinor)} · {x.overspent_total} {money(s.overspentMinor)}</p>
    <table className="bw-table"><tbody>{s.envelopes.map((line) => <tr key={line.label}><td>{line.label}</td>
      <td>{x.available} {money(line.availableMinor)}</td><td>{x.spent} {money(line.spentMinor)}</td><td>{x.rollover} {money(line.rolloverMinor)}</td><td>{level(line.level)}</td></tr>)}</tbody></table>
    {issues(s.issues)}
  </>;
  const percentage = (s: PercentagePlanStatus) => <>
    <table className="bw-table"><tbody>{s.lines.map((line) => <tr key={line.label}><td>{line.label}</td><td>{x[`group_${line.group}`]}</td>
      <td>{x.planned_share} {line.basisPoints / 100}% · {money(line.plannedMinor)}</td>
      <td>{x.actual_share} {line.actualBasisPoints === null ? "—" : `${line.actualBasisPoints / 100}%`}</td></tr>)}</tbody></table>
    <p>{x.unallocated} · {s.unallocatedBasisPoints / 100}% · {money(s.unallocatedMinor)}</p>
    {issues(s.issues)}
  </>;
  const zero = (s: ZeroBasedPlanStatus) => <>
    <p>{x.unallocated} · {money(s.unallocatedMinor)}{s.balanced ? ` · ${x.balanced}` : ""}</p>
    <p>{Object.entries(s.byKindMinor).map(([kind, value]) => `${x[`kind_${kind as "spending"}`]} ${money(value)}`).join(" · ")}</p>
    {issues(s.issues)}
  </>;
  const goal = (s: GoalPlanStatus) => <>
    <p>{level(s.level)} · {x.current_progress} {money(s.currentMinor)} / {money(s.targetMinor)} ({Math.floor(s.progressBasisPoints / 100)}%)</p>
    <p>{x.remaining} · {money(s.remainingMinor)}</p>
    {s.requiredContributionMinor !== null && <p>{x.periodic} · {money(s.requiredContributionMinor)}</p>}
    {s.scheduledMinor !== 0 && <p>{x.scheduled_contributions} · {money(s.scheduledMinor)}</p>}
    <p>{x.estimated_completion} · {s.estimatedCompletionDate ?? x.no_estimate}</p>
    {s.overdue && <p role="alert">{x.overdue}</p>}
    {issues(s.issues)}
  </>;
  const revenue = (s: RevenueExpenseStatus) => <>
    <dl>
      <dt>{x.gross_profit}</dt><dd>{money(s.planned.grossProfitMinor)}</dd>
      <dt>{x.operating_profit}</dt><dd>{money(s.planned.operatingProfitMinor)}</dd>
      <dt>{x.operating_margin}</dt><dd>{s.planned.operatingMarginBasisPoints === null ? "—" : `${s.planned.operatingMarginBasisPoints / 100}%`}</dd>
      <dt>{x.non_operating_outflows}</dt><dd>{money(s.planned.nonOperatingOutflowsMinor)}</dd>
      <dt>{x.net_cash_impact}</dt><dd>{money(s.planned.netCashImpactMinor)}</dd>
      <dt>{x.actual_revenue}</dt><dd>{money(s.actualRevenueMinor)} ({x.variance} {money(s.revenueVarianceMinor)})</dd>
      <dt>{x.actual_expenses}</dt><dd>{money(s.actualExpensesMinor)} / {money(s.planned.operatingOutflowsMinor)}</dd>
    </dl>
    {s.lines.length > 0 && <table className="bw-table"><tbody>{s.lines.map((line) => <tr key={line.label}>
      <td>{line.label}</td><td>{x[`kind_${line.kind}`]}</td><td>{line.category ?? "—"}</td>
      <td>{line.actualMinor === null ? "—" : money(line.actualMinor)} / {money(line.plannedMinor)}</td>
    </tr>)}</tbody></table>}
    <p>{level(s.level)}</p>{forecast(s.expenseForecast)}{issues(s.issues)}
  </>;

  let dashboard: ReactNode = null;
  if (status) {
    switch (status.method) {
      case "simple": dashboard = simple(status); break;
      case "category": dashboard = category(status); break;
      case "envelope": dashboard = envelope(status); break;
      case "percentage": dashboard = percentage(status); break;
      case "zero_based": dashboard = zero(status); break;
      case "goal": dashboard = goal(status); break;
      case "revenue_expense": dashboard = revenue(status); break;
      case "hybrid": {
        const h = status as HybridPlanStatus;
        dashboard = <>
          <p>{level(h.level)}</p>
          {h.category && category(h.category)}{h.envelope && envelope(h.envelope)}{h.percentage && percentage(h.percentage)}
          {h.goal && goal(h.goal)}{h.limit && <><h5>{x.limit} · {x[`window_${h.limit.window}`]}</h5>{simple(h.limit)}</>}
          {h.revenueExpense && revenue(h.revenueExpense)}
          {issues(h.issues.filter((entry) => ["unfunded_envelope", "limit_exceeds_budget", "contradictory_allocation", "too_few_components", "incompatible_components", "multiple_allocation_bases"].includes(entry.code)))}
        </>;
      }
    }
  }

  return <>
    {dashboard}
    {plan.method === "hybrid" && <form className="bw-form bw-form-grid" onSubmit={onSubmit}>
      <input type="hidden" name="operation" value="components" />
      <fieldset><legend>{x.components}</legend>{HYBRID_COMPONENTS.map((part) => <label key={part}>
        <input type="checkbox" name="components" value={part} defaultChecked={parts.includes(part)} /> {m.ledger.budgets.templates.methods[part]}
      </label>)}</fieldset>
      {submit}
    </form>}
    {has("percentage") && <>
      <h4>{x.percentage}</h4>
      <form className="bw-form bw-form-grid" onSubmit={onSubmit}>
        <input type="hidden" name="operation" value="percentage" />
        <label className="bw-field">{x.envelope}<input name="label" required maxLength={100} /></label>
        <label className="bw-field">{x.share}<input name="percent" type="number" step="0.01" min="0" max="100" required /></label>
        <label className="bw-field">{x.group}<select name="group">{PERCENTAGE_GROUPS.map((group) => <option key={group} value={group}>{x[`group_${group}`]}</option>)}</select></label>
        <label className="bw-field">{x.category_line}<input name="category" maxLength={100} /></label>
        {submit}
      </form>
      <form className="bw-form bw-form-grid" onSubmit={onSubmit}>
        <input type="hidden" name="operation" value="preset" />
        <button type="submit" className="bw-button bw-button-outline" disabled={busy}>{x.preset_50_30_20}</button>
      </form>
      <form className="bw-form bw-form-grid" onSubmit={onSubmit}>
        <input type="hidden" name="operation" value="funding_basis" />
        <label className="bw-field">{x.funding_basis}<select name="basis" defaultValue={plan.fundingBasis ?? "amount"}>
          <option value="amount">{x.basis_amount}</option><option value="income">{x.basis_income}</option>
        </select></label>
        {submit}
      </form>
    </>}
    {has("revenue_expense") && <>
      <h4>{x.forecast}</h4>
      <form className="bw-form bw-form-grid" key={JSON.stringify(plan.forecast)} onSubmit={onSubmit}>
        <input type="hidden" name="operation" value="forecast" />
        {FORECAST_FIELDS.map((key) => <label className="bw-field" key={key}>{x[key]}
          <input type="number" name={key} min="0" step="0.01" defaultValue={plan.forecast?.[key] !== undefined ? (plan.forecast[key] / 100).toFixed(2) : ""} />
        </label>)}
        {submit}
      </form>
    </>}
    {has("simple") && plan.method === "hybrid" && <form className="bw-form bw-form-grid" onSubmit={onSubmit}>
      <input type="hidden" name="operation" value="limit" />
      <label className="bw-field">{x.limit}<input name="amount" type="number" min="0.01" step="0.01" required defaultValue={plan.limit ? (plan.limit.amountCents / 100).toFixed(2) : ""} /></label>
      <label className="bw-field">{x.window}<select name="window" defaultValue={plan.limit?.window ?? "day"}>{LIMIT_WINDOWS.map((window) => <option key={window} value={window}>{x[`window_${window}`]}</option>)}</select></label>
      {submit}
    </form>}
    {plan.goal && <>
      <form className="bw-form bw-form-grid" key={`base-${plan.contributedCents ?? "empty"}`} onSubmit={onSubmit}>
        <input type="hidden" name="operation" value="contributed" />
        <label className="bw-field">{x.contributed}<input type="number" name="amount" min="0" step="0.01" required defaultValue={plan.contributedCents === undefined ? "" : (plan.contributedCents / 100).toFixed(2)} /></label>
        {submit}
      </form>
      <form className="bw-form bw-form-grid" onSubmit={onSubmit}>
        <input type="hidden" name="operation" value="contribution" />
        <label className="bw-field">{x.record_contribution}<input type="number" name="amount" min="0.01" step="0.01" required /></label>
        <label className="bw-field">{x.contribution_date}<input type="date" name="on" required /></label>
        {submit}
      </form>
      <form className="bw-form bw-form-grid" key={`plan-${plan.plannedContributionCents ?? "none"}`} onSubmit={onSubmit}>
        <input type="hidden" name="operation" value="planned_contribution" />
        <label className="bw-field">{x.planned_contribution}<input type="number" name="amount" min="0" step="0.01" defaultValue={plan.plannedContributionCents ? (plan.plannedContributionCents / 100).toFixed(2) : ""} /></label>
        {submit}
      </form>
    </>}
  </>;
}
