// The deterministic Tax engine (BAIE System 0), the same rules as app/services/tax/calculator.rb, replaying
// fixtures/calculation-cases.json. Coverage is exactly a rule pack's "calculated" list.
import { add, cents, dec, max, min, mul, mulInt, sub, toMoneyString, ZERO, type Dec } from "./decimal";

export interface Bracket { from: string; up_to: string | null; rate: string }
export interface RulePack {
  id: string; version: string; jurisdiction: string; tax_year: number; currency: string;
  verification_status: string; review_status: string; calculation_coverage: string;
  coverage: { calculated: string[]; explained_not_calculated: string[]; unsupported: string[] };
  sources: { title: string; url: string; retrieved_on: string; covers: string[] }[];
  parameters: {
    brackets: Record<string, Bracket[]>;
    standard_deduction: Record<string, string>;
    additional_standard_deduction_aged_or_blind: { married: string; unmarried: string };
    self_employment: { ss_rate: string; medicare_rate: string; net_earnings_factor: string; min_net_earnings: string; deductible_fraction: string; wage_base: string };
    additional_medicare?: { rate: string; thresholds: Record<string, string> };
    estimated_payments: Record<string, unknown>;
  };
}

export interface Step { code: string; amount: string; sourceUrl: string | null }
export interface CalculationResult {
  adjusted_gross_income: string; standard_deduction: string; taxable_income: string; income_tax: string;
  self_employment_tax: string; additional_medicare_tax: string | null; total_tax: string; marginal_rate: string;
  steps: Step[];
}

export class UnsupportedFilingStatus extends Error {}

const MARRIED = new Set(["married_filing_jointly", "married_filing_separately", "qualifying_surviving_spouse"]);

function sourceFor(pack: RulePack, component: string): string | null {
  const match = pack.sources.find((source) => source.covers.some((covered) => component === covered || component.startsWith(`${covered}.`) || covered.startsWith(`${component}.`)));
  return (match ?? pack.sources[0])?.url ?? null;
}

export function calculate(pack: RulePack, input: { filingStatus: string; wages?: string; seNet?: string; agedOrBlindCount?: number }): CalculationResult {
  const p = pack.parameters;
  const brackets = p.brackets[input.filingStatus];
  if (!brackets) throw new UnsupportedFilingStatus(input.filingStatus);
  const steps: Step[] = [];
  const step = (code: string, amount: Dec, component: string | null) => steps.push({ code, amount: toMoneyString(amount), sourceUrl: component ? sourceFor(pack, component) : null });
  const wages = dec(input.wages ?? "0");
  const seNet = dec(input.seNet ?? "0");

  const se = p.self_employment;
  let seTax = ZERO;
  let netEarnings = mul(seNet, dec(se.net_earnings_factor));
  if (netEarnings < dec(se.min_net_earnings)) {
    netEarnings = ZERO;
  } else {
    const ssBase = max(min(netEarnings, sub(dec(se.wage_base), wages)), ZERO);
    seTax = cents(add(mul(ssBase, dec(se.ss_rate)), mul(netEarnings, dec(se.medicare_rate))));
  }
  step("self_employment_tax", seTax, "self_employment");
  const half = cents(mul(seTax, dec(se.deductible_fraction)));
  step("deduction_half_se_tax", half, "self_employment");
  const agi = sub(add(wages, seNet), half);
  step("adjusted_gross_income", agi, null);
  let deduction = dec(p.standard_deduction[input.filingStatus]);
  const aged = input.agedOrBlindCount ?? 0;
  if (aged > 0) deduction = add(deduction, mulInt(dec(MARRIED.has(input.filingStatus) ? p.additional_standard_deduction_aged_or_blind.married : p.additional_standard_deduction_aged_or_blind.unmarried), aged));
  step("standard_deduction", deduction, "standard_deduction");
  const taxable = max(sub(agi, deduction), ZERO);
  step("taxable_income", taxable, null);
  let income = ZERO;
  for (const bracket of brackets) {
    const low = dec(bracket.from);
    if (taxable <= low) break;
    const top = bracket.up_to === null ? taxable : min(taxable, dec(bracket.up_to));
    income = add(income, mul(sub(top, low), dec(bracket.rate)));
  }
  const incomeTax = cents(income);
  step("income_tax", incomeTax, "brackets");
  let additional: Dec | null = null;
  if (pack.coverage.calculated.includes("additional_medicare_tax_on_se_income") && p.additional_medicare) {
    const threshold = max(sub(dec(p.additional_medicare.thresholds[input.filingStatus]), wages), ZERO);
    additional = cents(mul(max(sub(netEarnings, threshold), ZERO), dec(p.additional_medicare.rate)));
    step("additional_medicare_tax", additional, "additional_medicare");
  }
  const total = add(add(incomeTax, seTax), additional ?? ZERO);
  step("total_tax", total, null);
  const marginal = [...brackets].reverse().find((bracket) => taxable > dec(bracket.from)) ?? brackets[0];
  return {
    adjusted_gross_income: toMoneyString(agi), standard_deduction: toMoneyString(deduction), taxable_income: toMoneyString(taxable),
    income_tax: toMoneyString(incomeTax), self_employment_tax: toMoneyString(seTax), additional_medicare_tax: additional === null ? null : toMoneyString(additional),
    total_tax: toMoneyString(total), marginal_rate: marginal.rate, steps,
  };
}
