// Statistics for the H2 evaluation. Everything here describes a labelled synthetic data set; none of it is a statement
// about documents that were not in it.
import { upperBound95, type CaseResult, type Unit } from "./evaluate";

export interface Rate { n: number; wrong: number; rate: number | null; upper95: number | null }
export const rate = (wrong: number, n: number): Rate => ({ n, wrong, rate: n === 0 ? null : wrong / n, upper95: upperBound95(wrong, n) });

/** Verified units and how many of them are wrong, per value of a grouping key. */
export function groupRates(results: readonly CaseResult[], key: (unit: Unit) => string | string[]): Record<string, { units: number; right: number; verified: Rate; coverage: number | null; h1Accepted: Rate }> {
  const groups = new Map<string, Unit[]>();
  for (const result of results) for (const unit of result.units) for (const name of [key(unit)].flat()) groups.set(name, [...(groups.get(name) ?? []), unit]);
  return Object.fromEntries([...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, units]) => {
    const verified = units.filter((unit) => unit.decision === "verified_candidate");
    const h1 = units.filter((unit) => unit.h1Accepted);
    const right = units.filter((unit) => unit.right).length;
    return [name, { units: units.length, right, verified: rate(verified.filter((unit) => !unit.right).length, verified.length), coverage: right === 0 ? null : verified.filter((unit) => unit.right).length / right, h1Accepted: rate(h1.filter((unit) => !unit.right).length, h1.length) }];
  }));
}

/** Observed error frequency of every evidence tier (decision, witness and grades of the critical fields). */
export function tierTable(results: readonly CaseResult[]): Array<{ tier: string } & Rate> {
  const tiers = new Map<string, { n: number; wrong: number }>();
  for (const result of results) for (const unit of result.units) { const entry = tiers.get(unit.tier) ?? { n: 0, wrong: 0 }; entry.n += 1; if (!unit.right) entry.wrong += 1; tiers.set(unit.tier, entry); }
  return [...tiers.entries()].map(([tier, { n, wrong }]) => ({ tier, ...rate(wrong, n) })).sort((a, b) => b.n - a.n);
}

/**
 * Risk-coverage of the heuristic strength score used as a ranking: accept every unit whose strength is at least t.
 * Coverage is over all extracted units; risk is the share of accepted units that are wrong.
 */
export function riskCoverage(results: readonly CaseResult[]): { points: Array<{ threshold: number; accepted: number; wrong: number; coverage: number; risk: number }>; aurc: number | null } {
  const units = results.flatMap((result) => result.units).sort((a, b) => b.strength - a.strength);
  const points: Array<{ threshold: number; accepted: number; wrong: number; coverage: number; risk: number }> = [];
  let wrong = 0;
  let area = 0;
  units.forEach((unit, index) => {
    if (!unit.right) wrong += 1;
    area += wrong / (index + 1);
    if (index + 1 === units.length || units[index + 1].strength !== unit.strength) points.push({ threshold: unit.strength, accepted: index + 1, wrong, coverage: (index + 1) / units.length, risk: wrong / (index + 1) });
  });
  return { points, aurc: units.length === 0 ? null : area / units.length };
}

/** strength -> observed share of right units, learned on one data set (Laplace-smoothed, pooled to at least `minBin` units per bin). */
export function fitStrengthMap(results: readonly CaseResult[], minBin = 50): Array<{ from: number; to: number; n: number; p: number }> {
  const by = new Map<number, { n: number; right: number }>();
  for (const result of results) for (const unit of result.units) { const entry = by.get(unit.strength) ?? { n: 0, right: 0 }; entry.n += 1; if (unit.right) entry.right += 1; by.set(unit.strength, entry); }
  const sorted = [...by.entries()].sort(([a], [b]) => a - b);
  const bins: Array<{ from: number; to: number; n: number; right: number }> = [];
  for (const [strength, { n, right }] of sorted) {
    const last = bins[bins.length - 1];
    if (last && last.n < minBin) { last.to = strength; last.n += n; last.right += right; } else bins.push({ from: strength, to: strength, n, right });
  }
  if (bins.length > 1 && bins[bins.length - 1].n < minBin) { const tail = bins.pop()!; const last = bins[bins.length - 1]; last.to = tail.to; last.n += tail.n; last.right += tail.right; }
  // Pool adjacent violators so that the map is monotone in strength.
  const pooled: Array<{ from: number; to: number; n: number; right: number }> = [];
  for (const bin of bins) {
    pooled.push({ ...bin });
    while (pooled.length > 1 && pooled[pooled.length - 2].right / pooled[pooled.length - 2].n > pooled[pooled.length - 1].right / pooled[pooled.length - 1].n) {
      const tail = pooled.pop()!; const last = pooled[pooled.length - 1]; last.to = tail.to; last.n += tail.n; last.right += tail.right;
    }
  }
  return pooled.map((bin) => ({ from: bin.from, to: bin.to, n: bin.n, p: (bin.right + 1) / (bin.n + 2) }));
}

/** How well a strength -> probability map fitted elsewhere describes this data set: reliability table, ECE, Brier score. */
export function calibrationOf(map: ReturnType<typeof fitStrengthMap>, results: readonly CaseResult[], group?: (unit: Unit) => string): Record<string, { n: number; ece: number | null; brier: number | null; baseRate: number | null; bins: Array<{ predicted: number; observed: number | null; n: number }> }> {
  const groups = new Map<string, Unit[]>();
  for (const result of results) for (const unit of result.units) { const name = group ? group(unit) : "all"; groups.set(name, [...(groups.get(name) ?? []), unit]); }
  return Object.fromEntries([...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, units]) => {
    const bins = map.map((bin) => ({ predicted: bin.p, n: 0, right: 0 }));
    let brier = 0;
    for (const unit of units) {
      const found = map.findIndex((bin) => unit.strength <= bin.to);
      const index = found >= 0 ? found : map.length - 1;
      const p = map.length === 0 ? 0.5 : map[index].p;
      if (bins[index]) { bins[index].n += 1; if (unit.right) bins[index].right += 1; }
      brier += (p - (unit.right ? 1 : 0)) ** 2;
    }
    const n = units.length;
    const ece = n === 0 ? null : bins.reduce((sum, bin) => sum + (bin.n === 0 ? 0 : (bin.n / n) * Math.abs(bin.right / bin.n - bin.predicted)), 0);
    return [name, { n, ece, brier: n === 0 ? null : brier / n, baseRate: n === 0 ? null : units.filter((unit) => unit.right).length / n, bins: bins.map((bin) => ({ predicted: bin.predicted, observed: bin.n === 0 ? null : bin.right / bin.n, n: bin.n })) }];
  }));
}

/**
 * Split-conformal threshold on strength: the lowest threshold t such that, on the calibration set, the units with
 * strength >= t have an error-rate upper bound (one-sided 95 % Clopper-Pearson) of at most alpha. Null when no threshold qualifies.
 * The guarantee holds for data exchangeable with the calibration set, which unseen layouts are not.
 */
export function thresholdFor(results: readonly CaseResult[], alpha: number): { threshold: number; accepted: number; wrong: number; upper95: number } | null {
  let best: { threshold: number; accepted: number; wrong: number; upper95: number } | null = null;
  for (const point of riskCoverage(results).points) {
    const upper = upperBound95(point.wrong, point.accepted);
    if (upper !== null && upper <= alpha) best = { threshold: point.threshold, accepted: point.accepted, wrong: point.wrong, upper95: upper };
  }
  return best;
}

export const quantile = (values: readonly number[], q: number): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};
