// 6.3 Percentage-based budgeting: planned amounts are shares (basis points) of an explicitly selected
// funding base. Amounts are split with the largest-remainder method, so the planned lines plus the
// unallocated remainder always add up to the base exactly. Planned shares are kept distinct from
// actual spending shares (actualBasisPoints), which come from real transactions.
import { basisPointsOf, issue, labelIssues, sumMinor, type MethodIssue } from "./common";

export const PERCENTAGE_GROUPS = ["needs", "wants", "savings", "debt", "custom"] as const;
export type PercentageGroup = (typeof PERCENTAGE_GROUPS)[number];
/** amount: the budget amount; income: actual income in the period; expected_revenue: a revenue & expense plan's revenue. */
export const PERCENTAGE_BASES = ["amount", "income", "expected_revenue"] as const;
export type PercentageBasis = (typeof PERCENTAGE_BASES)[number];

export interface PercentageLineInput {
  label: string;
  basisPoints: number;
  group?: PercentageGroup;
  category?: string | null;
  actualMinor?: number | null;
}

export interface PercentagePlanInput {
  /** null when the selected base is unavailable (e.g. no income recorded yet): no amount is invented. */
  basisMinor: number | null;
  basisSource: PercentageBasis;
  lines: PercentageLineInput[];
  /** Smallest amount step in storage minor units (100 for a zero-decimal currency such as JPY). */
  unitMinor?: number;
}

export interface PercentageLineStatus {
  label: string;
  basisPoints: number;
  group: PercentageGroup;
  category: string | null;
  plannedMinor: number | null;
  actualMinor: number | null;
  actualBasisPoints: number | null;
  varianceMinor: number | null;
}

export interface PercentagePlanStatus {
  method: "percentage";
  basisMinor: number | null;
  basisSource: PercentageBasis;
  allocatedBasisPoints: number;
  unallocatedBasisPoints: number;
  allocatedMinor: number | null;
  unallocatedMinor: number | null;
  /** Shares total exactly 100%. */
  complete: boolean;
  /** Shares total at most 100%: never silently clamped. */
  valid: boolean;
  groupTotalsMinor: Record<PercentageGroup, number> | null;
  lines: PercentageLineStatus[];
  issues: MethodIssue[];
}

export const FIFTY_THIRTY_TWENTY: readonly Required<Pick<PercentageLineInput, "label" | "basisPoints" | "group">>[] = [
  { label: "Needs", basisPoints: 5000, group: "needs" },
  { label: "Wants", basisPoints: 3000, group: "wants" },
  { label: "Savings", basisPoints: 2000, group: "savings" },
];

export function validatePercentageLines(lines: readonly PercentageLineInput[]): MethodIssue[] {
  const issues = labelIssues(lines.map((line) => line.label));
  for (const line of lines) {
    if (!Number.isInteger(line.basisPoints) || line.basisPoints <= 0 || line.basisPoints > 10_000) issues.push(issue("invalid_share", line.label));
    if (line.group !== undefined && !PERCENTAGE_GROUPS.includes(line.group)) issues.push(issue("invalid_group", line.label));
  }
  if (sumMinor(lines.map((line) => line.basisPoints)) > 10_000) issues.push(issue("over_100_percent"));
  return issues;
}

/** Largest-remainder split of `basisMinor` across shares; ties go to the earlier line. */
export function splitByShares(basisMinor: number, shares: readonly number[], unitMinor = 1): { lines: number[]; allocatedMinor: number } {
  const base = BigInt(basisMinor);
  const scale = 10_000n * BigInt(unitMinor);
  const totalShares = BigInt(sumMinor(shares));
  const magnitude = base * totalShares;
  const allocatedUnits = (magnitude * 2n + scale) / (2n * scale);
  const floors = shares.map((share) => (base * BigInt(share)) / scale);
  const remainders = shares.map((share, index) => ({ index, remainder: (base * BigInt(share)) % scale }));
  let extra = allocatedUnits - floors.reduce((total, value) => total + value, 0n);
  remainders.sort((a, b) => (a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1));
  const units = [...floors];
  for (const { index } of remainders) {
    if (extra <= 0n) break;
    units[index] += 1n;
    extra -= 1n;
  }
  return { lines: units.map((value) => Number(value * BigInt(unitMinor))), allocatedMinor: Number(allocatedUnits * BigInt(unitMinor)) };
}

export function percentagePlanExact(input: PercentagePlanInput): PercentagePlanStatus {
  const allocatedBasisPoints = sumMinor(input.lines.map((line) => line.basisPoints));
  const issues = validatePercentageLines(input.lines);
  const basis = input.basisMinor;
  if (basis === null) issues.push(issue("basis_unavailable", null, "warning"));
  else if (basis < 0) issues.push(issue("invalid_basis"));
  const usable = basis !== null && basis >= 0;
  const split = usable ? splitByShares(basis, input.lines.map((line) => line.basisPoints), input.unitMinor ?? 1) : null;
  const lines = input.lines.map((line, index): PercentageLineStatus => {
    const plannedMinor = split ? split.lines[index] : null;
    const actualMinor = line.actualMinor ?? null;
    return {
      label: line.label,
      basisPoints: line.basisPoints,
      group: line.group ?? "custom",
      category: line.category ?? null,
      plannedMinor,
      actualMinor,
      actualBasisPoints: actualMinor !== null && basis !== null ? basisPointsOf(actualMinor, basis) : null,
      varianceMinor: actualMinor !== null && plannedMinor !== null ? actualMinor - plannedMinor : null,
    };
  });
  let groupTotalsMinor: Record<PercentageGroup, number> | null = null;
  if (split) {
    groupTotalsMinor = { needs: 0, wants: 0, savings: 0, debt: 0, custom: 0 };
    for (const line of lines) groupTotalsMinor[line.group] += line.plannedMinor ?? 0;
  }
  if (allocatedBasisPoints < 10_000) issues.push(issue("unallocated_share", null, "warning"));
  return {
    method: "percentage",
    basisMinor: basis,
    basisSource: input.basisSource,
    allocatedBasisPoints,
    unallocatedBasisPoints: 10_000 - allocatedBasisPoints,
    allocatedMinor: split ? split.allocatedMinor : null,
    unallocatedMinor: split && basis !== null ? basis - split.allocatedMinor : null,
    complete: allocatedBasisPoints === 10_000,
    valid: allocatedBasisPoints <= 10_000,
    groupTotalsMinor,
    lines,
    issues,
  };
}
