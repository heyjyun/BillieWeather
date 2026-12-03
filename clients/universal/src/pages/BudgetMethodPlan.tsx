import type { FormEvent } from "react";
import { formatMoney, localToday } from "@billie/finance-core";
import { goalStatus, percentagePlan, revenueExpenseSummary } from "../../../../packages/finance-core/src/budget/engine";
import { FORECAST_FIELDS, type StoredPlan } from "../services/budgetPlanning";
import { useI18n } from "../i18n";
import copy from "../i18n/budgetPlanning.json";

export function BudgetMethodPlan({ current, currency, onSubmit, busy }: {
  current: StoredPlan; currency: string; onSubmit: (event: FormEvent<HTMLFormElement>) => void; busy: boolean;
}) {
  const { locale, m } = useI18n();
  const x = copy[locale];
  const { plan, limit } = current;
  const money = (value: number) => formatMoney(value, currency);
  const submit = <button type="submit" className="bw-button bw-button-outline" disabled={busy}>{m.ledger.common.save}</button>;
  const percentages = percentagePlan(limit, (plan.percentages ?? []).map((line) => ({ label: line.label, percent: line.basisPoints / 100 })));
  const inputs = plan.forecast;
  const forecast = inputs && revenueExpenseSummary({
    expectedRevenueMinor: inputs.expected_revenue, costOfGoodsMinor: inputs.cost_of_goods,
    fixedOperatingExpensesMinor: inputs.fixed_operating_expenses, variableOperatingExpensesMinor: inputs.variable_operating_expenses,
    taxReserveMinor: inputs.tax_reserve, capitalExpendituresMinor: inputs.capital_expenditures,
    financingObligationsMinor: inputs.financing_obligations, ownerDistributionsMinor: inputs.owner_distributions,
  });
  const goal = plan.goal && plan.contributedCents !== undefined ? goalStatus({
    targetMinor: plan.goal.amountCents, currentMinor: plan.contributedCents, asOf: localToday(),
    targetDate: plan.goal.date ?? undefined, frequency: plan.goal.frequency ?? undefined,
  }) : null;
  return <>
    {(plan.method === "percentage" || plan.method === "hybrid") && <>
      <h4>{x.percentage}</h4>
      <ul>{percentages.allocations.map((row) => <li key={row.label}>{row.label} · {row.percent}% · {money(row.plannedMinor)}</li>)}</ul>
      <p>{x.unallocated} · {money(percentages.unallocatedMinor)}</p>
      <form className="bw-form bw-form-grid" onSubmit={onSubmit}>
        <input type="hidden" name="operation" value="percentage" />
        <label className="bw-field">{x.envelope}<input name="label" required maxLength={100} /></label>
        <label className="bw-field">{x.share}<input name="percent" type="number" step="0.01" min="0" max="100" required /></label>
        {submit}
      </form>
    </>}
    {(plan.method === "revenue_expense" || plan.method === "hybrid") && <>
      <h4>{x.forecast}</h4>
      <form className="bw-form bw-form-grid" key={JSON.stringify(inputs)} onSubmit={onSubmit}>
        <input type="hidden" name="operation" value="forecast" />
        {FORECAST_FIELDS.map((key) => <label className="bw-field" key={key}>{x[key]}
          <input type="number" name={key} min="0" step="0.01" defaultValue={inputs ? (inputs[key] / 100).toFixed(2) : ""} />
        </label>)}
        {submit}
      </form>
      {forecast && <dl><dt>{x.gross_profit}</dt><dd>{money(forecast.grossProfitMinor)}</dd>
        <dt>{x.operating_profit}</dt><dd>{money(forecast.operatingProfitMinor)}</dd>
        <dt>{x.net_cash_impact}</dt><dd>{money(forecast.netCashImpactMinor)}</dd></dl>}
    </>}
    {plan.method === "zero_based" && <p>{x.unallocated} · {money(limit - plan.allocations.reduce((sum, line) => sum + line.amountCents, 0))}</p>}
    {plan.goal && <>
      <form className="bw-form bw-form-grid" key={plan.contributedCents ?? "empty"} onSubmit={onSubmit}>
        <input type="hidden" name="operation" value="contributed" />
        <label className="bw-field">{x.contributed}<input type="number" name="amount" min="0" step="0.01" required defaultValue={plan.contributedCents === undefined ? "" : (plan.contributedCents / 100).toFixed(2)} /></label>
        {submit}
      </form>
      {goal && <p>{x.remaining} · {money(goal.remainingMinor)}</p>}
      {goal?.requiredContributionMinor !== undefined && <p>{x.periodic} · {money(goal.requiredContributionMinor)}</p>}
    </>}
  </>;
}
