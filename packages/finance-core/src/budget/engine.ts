// Budgeting-method calculations (docs/architecture/budget-engine.md §4). Deterministic, decimal-safe
// (integer minor units, like packages/finance-core/src/money.ts), no I/O, no LLM involvement — this is
// System 0 in the BAIE layering, the layer that must never be approximated by a model. Mirrors
// packages/finance-core/src/ledger/domain.ts's `budgetStatus` for the single-limit case; the functions
// here generalize it to the other budgeting methods in the spec.
import { budgetStatus, type BudgetStatus } from "../ledger/domain";
import { mulDivRound } from "./methods/common";
import { splitByShares } from "./methods/percentage";

export type AllocationKind = "spending" | "savings" | "debt" | "tax_reserve" | "capex" | "financing" | "owner_distribution";

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
/** `part / whole` as a percentage with two decimals, rounded half away from zero on the exact ratio
 * (Rails: `(part / whole * 100).round(2)`), never on a float quotient (PWA-003). */
const percentOf = (part: number, whole: number): number => mulDivRound(part, 10_000, whole) / 100;

// Percentages arrive as JS numbers parsed from what the person typed ("1.005"). Their shortest decimal form
// (String(n)) is that text, so the arithmetic below works on it exactly, like Rails' BigDecimal percent.
/** The exact decimal a number prints as: digits (signed) and the count of decimal places. */
function decimalOf(value: number): { digits: bigint; places: number } {
  if (!Number.isFinite(value)) throw new RangeError("percent must be finite");
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(value));
  if (!match) throw new RangeError(`unexpected number form ${value}`);
  const fraction = match[3] ?? "";
  const exponent = Number(match[4] ?? 0);
  let digits = BigInt(`${match[2]}${fraction}`);
  let places = fraction.length - exponent;
  if (places < 0) { digits *= 10n ** BigInt(-places); places = 0; }
  return { digits: match[1] === "-" ? -digits : digits, places };
}

/** The exact value of `value * 10^scale`, rounded half away from zero to an integer. */
function scaledHalfAway(value: number, scale: number): bigint {
  const { digits, places } = decimalOf(value);
  if (places <= scale) return digits * 10n ** BigInt(scale - places);
  const divisor = 10n ** BigInt(places - scale);
  const magnitude = digits < 0n ? -digits : digits;
  const quotient = (magnitude * 2n + divisor) / (2n * divisor);
  return digits < 0n ? -quotient : quotient;
}

/** A scaled decimal back to the nearest JS number (exact for every value a person types). */
const fromScaled = (scaled: bigint, places: number): number => {
  const negative = scaled < 0n;
  const text = (negative ? -scaled : scaled).toString().padStart(places + 1, "0");
  return Number(`${negative ? "-" : ""}${text.slice(0, text.length - places)}.${text.slice(text.length - places) || "0"}`);
};

// --- 6.1 Category-based / 6.2 Envelope (shared allocation shape) -----------------------------------

export interface Allocation {
  label: string;
  plannedMinor: number;
  actualMinor: number;
  kind?: AllocationKind;
}

export interface AllocationStatus extends Allocation {
  remainingMinor: number;
  varianceMinor: number;
  status: BudgetStatus["level"];
}

/** One category/envelope line against its spend, reusing the simple-limit over/warning/ok rule. */
export function allocationStatus(allocation: Allocation, alertPercent = 90): AllocationStatus {
  const base = budgetStatus(allocation.actualMinor, allocation.plannedMinor, alertPercent);
  return { ...allocation, remainingMinor: base.remainingMinor, varianceMinor: allocation.actualMinor - allocation.plannedMinor, status: base.level };
}

export interface CategoryBudgetSummary {
  allocations: AllocationStatus[];
  totalPlannedMinor: number;
  totalActualMinor: number;
  totalRemainingMinor: number;
}

/** Category-based budgeting (6.1): per-category status plus totals. Parent/child double-counting is
 * the caller's responsibility (pick either the leaf allocations or a rolled-up parent, never both). */
export function categoryBudgetSummary(allocations: readonly Allocation[], alertPercent = 90): CategoryBudgetSummary {
  const statuses = allocations.map((allocation) => allocationStatus(allocation, alertPercent));
  const totalPlannedMinor = sum(allocations.map((a) => a.plannedMinor));
  const totalActualMinor = sum(allocations.map((a) => a.actualMinor));
  return { allocations: statuses, totalPlannedMinor, totalActualMinor, totalRemainingMinor: totalPlannedMinor - totalActualMinor };
}

export interface EnvelopeState {
  label: string;
  allocatedMinor: number;
  spentMinor: number;
  /** Unused allocation carried in from the previous period; 0 when rollover is off. */
  rolloverMinor?: number;
}

export interface EnvelopeStatus extends EnvelopeState {
  availableMinor: number;
  remainingMinor: number;
  isOverspent: boolean;
}

/** Envelope budgeting (6.2): available = allocated + rollover; spending against that, never against a real account balance. */
export function envelopeStatus(envelope: EnvelopeState): EnvelopeStatus {
  const availableMinor = envelope.allocatedMinor + (envelope.rolloverMinor ?? 0);
  const remainingMinor = availableMinor - envelope.spentMinor;
  return { ...envelope, availableMinor, remainingMinor, isOverspent: remainingMinor < 0 };
}

export interface EnvelopeMove {
  fromLabel: string;
  toLabel: string;
  amountMinor: number;
}

/** Moving money between envelopes is a reallocation, not a transfer: no transaction is created. */
export function reallocateEnvelopes(envelopes: readonly EnvelopeState[], move: EnvelopeMove): EnvelopeState[] {
  return envelopes.map((envelope) => {
    if (envelope.label === move.fromLabel) return { ...envelope, allocatedMinor: envelope.allocatedMinor - move.amountMinor };
    if (envelope.label === move.toLabel) return { ...envelope, allocatedMinor: envelope.allocatedMinor + move.amountMinor };
    return envelope;
  });
}

// --- 6.3 Percentage-based ---------------------------------------------------------------------------

export interface PercentageAllocationInput {
  label: string;
  percent: number;
}

export interface PercentageAllocationResult extends PercentageAllocationInput {
  plannedMinor: number;
}

export interface PercentagePlanSummary {
  fundingBaseMinor: number;
  allocations: PercentageAllocationResult[];
  allocatedPercent: number;
  unallocatedPercent: number;
  unallocatedMinor: number;
  /** false when allocations exceed 100% of the funding base — never silently clamped. */
  isValid: boolean;
}

/** Percentage-based budgeting (6.3, e.g. 50/30/20): plans amounts from a funding base, distinct from
 * actual spending percentages, which the caller computes separately from real transactions. */
export function percentagePlan(fundingBaseMinor: number, allocations: readonly PercentageAllocationInput[]): PercentagePlanSummary {
  // Exact decimal sum (Rails sums BigDecimal percents), at least 9 places so the 1e-9 tolerance is exact too.
  const places = Math.max(9, ...allocations.map((a) => decimalOf(a.percent).places));
  const allocatedScaled = allocations.reduce((total, a) => total + scaledHalfAway(a.percent, places), 0n);
  const hundred = 100n * 10n ** BigInt(places);
  const isValid = allocatedScaled <= hundred + 10n ** BigInt(places - 9);
  const allocatedPercent = fromScaled(allocatedScaled, places);
  // Largest-remainder split (methods/percentage.ts), so planned lines + unallocated always equal the base.
  // Basis points = round(percent * 100) half away from zero on the decimal, as Rails' (percent * 100).round.
  const split = splitByShares(fundingBaseMinor, allocations.map((a) => Number(scaledHalfAway(a.percent, 2))));
  const resolved = allocations.map((a, index) => ({ ...a, plannedMinor: split.lines[index] }));
  const unallocatedPercent = allocatedScaled >= hundred ? 0 : fromScaled(hundred - allocatedScaled, places);
  return {
    fundingBaseMinor,
    allocations: resolved,
    allocatedPercent,
    unallocatedPercent,
    unallocatedMinor: Math.max(0, fundingBaseMinor - split.allocatedMinor),
    isValid,
  };
}

// --- 6.4 Zero-based ----------------------------------------------------------------------------------

export interface ZeroBasedAllocation {
  label: string;
  amountMinor: number;
  kind: "spending" | "savings" | "debt";
}

export interface ZeroBasedSummary {
  availableMinor: number;
  allocatedMinor: number;
  unallocatedMinor: number;
  byKindMinor: Record<"spending" | "savings" | "debt", number>;
  isFullyAllocated: boolean;
}

/** Zero-based budgeting (6.4): every unit of available funding gets a purpose. Savings and debt
 * repayment are valid allocations, not leftover spending money — never treated as "unspent and free". */
export function zeroBasedSummary(availableMinor: number, allocations: readonly ZeroBasedAllocation[]): ZeroBasedSummary {
  const allocatedMinor = sum(allocations.map((a) => a.amountMinor));
  const byKindMinor: Record<"spending" | "savings" | "debt", number> = { spending: 0, savings: 0, debt: 0 };
  for (const allocation of allocations) byKindMinor[allocation.kind] += allocation.amountMinor;
  return { availableMinor, allocatedMinor, unallocatedMinor: availableMinor - allocatedMinor, byKindMinor, isFullyAllocated: allocatedMinor === availableMinor };
}

// --- 6.5 Goal-based ------------------------------------------------------------------------------------

export interface GoalInput {
  targetMinor: number;
  currentMinor: number;
  asOf: string; // YYYY-MM-DD
  targetDate?: string; // YYYY-MM-DD
  /** Contribution cadence used to size `requiredContributionMinor`. Default matches BudgetPeriod's "month". */
  frequency?: "weekly" | "monthly";
}

export interface GoalStatus {
  targetMinor: number;
  currentMinor: number;
  remainingMinor: number;
  progressRatio: number;
  isAchieved: boolean;
  targetDate?: string;
  periodsRemaining?: number;
  requiredContributionMinor?: number;
}

function daysBetween(fromIso: string, toIso: string): number {
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((to - from) / 86_400_000);
}

/** Goal-based budgeting (6.5): remaining amount, and — only when a target date is given — the periodic
 * contribution needed to reach it. No date means no "required contribution"; never guess a cadence. */
export function goalStatus(input: GoalInput): GoalStatus {
  const remainingMinor = Math.max(0, input.targetMinor - input.currentMinor);
  const isAchieved = input.currentMinor >= input.targetMinor && input.targetMinor > 0;
  const progressRatio = input.targetMinor > 0 ? Math.min(1, input.currentMinor / input.targetMinor) : input.currentMinor > 0 ? 1 : 0;
  const result: GoalStatus = { targetMinor: input.targetMinor, currentMinor: input.currentMinor, remainingMinor, isAchieved, progressRatio, targetDate: input.targetDate };
  if (input.targetDate && !isAchieved) {
    const daysLeft = Math.max(0, daysBetween(input.asOf, input.targetDate));
    const periodDays = input.frequency === "weekly" ? 7 : 30;
    const periodsRemaining = Math.max(1, Math.ceil(daysLeft / periodDays));
    result.periodsRemaining = periodsRemaining;
    result.requiredContributionMinor = Math.ceil(remainingMinor / periodsRemaining);
  }
  return result;
}

/** Estimated completion date (6.5) at a given contribution pace. Null when the pace can never get
 * there (non-positive contribution and the goal isn't already met) — never fabricate a date. */
export function estimatedCompletionDate(remainingMinor: number, contributionPerPeriodMinor: number, periodDays: number, asOfIso: string): string | null {
  if (remainingMinor <= 0) return asOfIso;
  if (contributionPerPeriodMinor <= 0) return null;
  const periodsNeeded = Math.ceil(remainingMinor / contributionPerPeriodMinor);
  const asOf = new Date(`${asOfIso}T00:00:00Z`);
  asOf.setUTCDate(asOf.getUTCDate() + periodsNeeded * periodDays);
  return asOf.toISOString().slice(0, 10);
}

// --- 6.7 Revenue & expense (freelance / small business) ------------------------------------------------

export interface RevenueExpensePlan {
  expectedRevenueMinor: number;
  costOfGoodsMinor: number;
  fixedOperatingExpensesMinor: number;
  variableOperatingExpensesMinor: number;
  taxReserveMinor?: number;
  capitalExpendituresMinor?: number;
  financingObligationsMinor?: number;
  ownerDistributionsMinor?: number;
}

export interface RevenueExpenseSummary {
  grossProfitMinor: number;
  operatingExpensesMinor: number;
  operatingProfitMinor: number;
  /** null when expected revenue is 0 — a margin over no revenue is undefined, not 0%. */
  operatingMarginPercent: number | null;
  /** Capex, financing, tax reserve and owner distributions — kept out of operating expenses per 6.7. */
  nonOperatingOutflowsMinor: number;
  /** Cash-flow view: profit minus non-operating outflows. Distinct from `operatingProfitMinor` (profitability). */
  netCashImpactMinor: number;
}

/** Revenue & expense budgeting (6.7): profitability (`operatingProfitMinor`) is kept distinct from cash
 * flow (`netCashImpactMinor`); loan principal, capex, tax reserves and owner draws never count as
 * ordinary operating expenses. */
export function revenueExpenseSummary(plan: RevenueExpensePlan): RevenueExpenseSummary {
  const grossProfitMinor = plan.expectedRevenueMinor - plan.costOfGoodsMinor;
  const operatingExpensesMinor = plan.fixedOperatingExpensesMinor + plan.variableOperatingExpensesMinor;
  const operatingProfitMinor = grossProfitMinor - operatingExpensesMinor;
  const operatingMarginPercent = plan.expectedRevenueMinor !== 0 ? percentOf(operatingProfitMinor, plan.expectedRevenueMinor) : null;
  const nonOperatingOutflowsMinor = sum([plan.taxReserveMinor ?? 0, plan.capitalExpendituresMinor ?? 0, plan.financingObligationsMinor ?? 0, plan.ownerDistributionsMinor ?? 0]);
  return {
    grossProfitMinor,
    operatingExpensesMinor,
    operatingProfitMinor,
    operatingMarginPercent,
    nonOperatingOutflowsMinor,
    netCashImpactMinor: operatingProfitMinor - nonOperatingOutflowsMinor,
  };
}

// --- Variance / forecast (used by the Active Budget Dashboard, §14, and Variance Analysis view, §15) --

export interface VarianceInput {
  plannedMinor: number;
  actualMinor: number;
  /** Fraction (0..1) of the budget period elapsed as of now; 0 disables the pace forecast. */
  periodElapsedRatio: number;
}

export interface VarianceResult {
  plannedMinor: number;
  actualMinor: number;
  varianceMinor: number;
  variancePercent: number | null;
  forecastEndOfPeriodMinor: number;
  forecastVarianceMinor: number;
  isForecastReliable: boolean;
}

/** Planned vs. actual, plus a pace-based forecast for the rest of the period. `isForecastReliable` is
 * false at the very start of a period (elapsed ratio 0) — callers must show "insufficient data", not a number. */
export function varianceAnalysis(input: VarianceInput): VarianceResult {
  const varianceMinor = input.actualMinor - input.plannedMinor;
  const variancePercent = input.plannedMinor !== 0 ? percentOf(varianceMinor, input.plannedMinor) : null;
  const isForecastReliable = input.periodElapsedRatio > 0;
  let forecastEndOfPeriodMinor = input.actualMinor;
  if (isForecastReliable) {
    const { digits, places } = decimalOf(input.periodElapsedRatio);
    forecastEndOfPeriodMinor = mulDivRound(input.actualMinor, 10n ** BigInt(places), digits);
  }
  return {
    plannedMinor: input.plannedMinor,
    actualMinor: input.actualMinor,
    varianceMinor,
    variancePercent,
    forecastEndOfPeriodMinor,
    forecastVarianceMinor: forecastEndOfPeriodMinor - input.plannedMinor,
    isForecastReliable,
  };
}
