// Error analysis, reporting impact, merchant, kind and regional metrics over (case, prediction) observations.
// Pure and aggregate-only: nothing here returns a description. Reuses the bench's outcome definitions.
import { merchantOutcome, outcome, type BenchCase, type Prediction } from "../nlp-bench/metrics";

export interface Observation { item: BenchCase; prediction: Prediction; currency?: string | null; region?: string }

const root = (key: string) => key.split(".")[0];
const ratio = (a: number, b: number) => (b === 0 ? null : a / b);
const sorted = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));

export type Bucket = "income" | "expense" | "transfer";
export const bucketOfKey = (key: string): Bucket => (root(key) === "income" ? "income" : root(key) === "transfers" ? "transfer" : "expense");

export const CAUSES = ["correct", "correct_abstain", "missed_no_merchant", "missed_merchant_known", "wrong_merchant_misresolved", "wrong_bucket", "wrong_same_parent", "wrong_cross_parent", "false_positive_unknown"] as const;
export type Cause = (typeof CAUSES)[number];

/** One cause per observation, first match wins. "Wrong merchant" means the classifier named a different business than the label. */
export function causeOf({ item, prediction }: Observation): Cause {
  const result = outcome(item, prediction);
  if (result === "exact" || result === "accepted") return "correct";
  if (result === "abstain_ok") return "correct_abstain";
  if (result === "false_positive") return "false_positive_unknown";
  if (result === "missed") return (prediction.merchantNames ?? []).length > 0 ? "missed_merchant_known" : "missed_no_merchant";
  if (item.expect.merchant !== null && merchantOutcome(item, prediction) === "wrong") return "wrong_merchant_misresolved";
  if (bucketOfKey(prediction.key!) !== bucketOfKey(item.expect.key!)) return "wrong_bucket";
  return root(prediction.key!) === root(item.expect.key!) ? "wrong_same_parent" : "wrong_cross_parent";
}

export function errorsByCause(observations: readonly Observation[]) {
  const counts: Record<string, number> = Object.fromEntries(CAUSES.map((cause) => [cause, 0]));
  for (const observation of observations) counts[causeOf(observation)]++;
  const errors = observations.length - counts.correct - counts.correct_abstain;
  return {
    n: observations.length, errors, counts,
    shareOfErrors: Object.fromEntries(CAUSES.filter((c) => c !== "correct" && c !== "correct_abstain").map((c) => [c, ratio(counts[c], errors)])),
  };
}

/** Wrong-category pairs, most frequent first: [gold root, predicted root, count]. Keys only. */
export function confusionPairs(observations: readonly Observation[], top = 10) {
  const counts = new Map<string, number>();
  for (const { item, prediction } of observations) {
    if (!["wrong", "false_positive"].includes(outcome(item, prediction))) continue;
    const pair = `${item.expect.key === null ? "(none)" : root(item.expect.key)}>${root(prediction.key!)}`;
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, top).map(([pair, count]) => ({ pair, count }));
}

/**
 * How misclassifications move reports. Per currency (never summed across currencies):
 * category totals as labelled vs as filed (an abstention lands in "uncategorized"), the income / expense / transfer totals,
 * and the share of absolute money that sits in a different category. Only cases with a gold category count; amounts are signed minor units.
 */
export function reportingImpact(observations: readonly Observation[], currencyOf: (o: Observation) => string = (o) => o.currency ?? "unknown") {
  const per = new Map<string, { truth: Map<string, number>; predicted: Map<string, number>; truthBucket: Record<Bucket, number>; predictedBucket: Record<Bucket, number>; abs: number; movedAbs: number; bucketMovedAbs: number; rows: number; moved: number }>();
  for (const observation of observations) {
    const { item, prediction } = observation;
    if (item.expect.key === null) continue;
    const cur = currencyOf(observation);
    const slot = per.get(cur) ?? per.set(cur, { truth: new Map(), predicted: new Map(), truthBucket: { income: 0, expense: 0, transfer: 0 }, predictedBucket: { income: 0, expense: 0, transfer: 0 }, abs: 0, movedAbs: 0, bucketMovedAbs: 0, rows: 0, moved: 0 }).get(cur)!;
    const amount = item.amountMinor;
    const gold = root(item.expect.key);
    const got = prediction.key === null ? "uncategorized" : root(prediction.key);
    const goldBucket = bucketOfKey(item.expect.key);
    const gotBucket: Bucket = prediction.key === null ? (amount > 0 ? "income" : "expense") : bucketOfKey(prediction.key);
    slot.truth.set(gold, (slot.truth.get(gold) ?? 0) + amount);
    slot.predicted.set(got, (slot.predicted.get(got) ?? 0) + amount);
    slot.truthBucket[goldBucket] += amount;
    slot.predictedBucket[gotBucket] += amount;
    slot.abs += Math.abs(amount); slot.rows++;
    // "Moved" is judged at root level, as reports group by root; a child filed under the right root did not move.
    if (got !== gold) { slot.movedAbs += Math.abs(amount); slot.moved++; }
    if (gotBucket !== goldBucket) slot.bucketMovedAbs += Math.abs(amount);
  }
  return Object.fromEntries([...per].map(([currency, slot]) => {
    const names = new Set([...slot.truth.keys(), ...slot.predicted.keys()]);
    const categories = Object.fromEntries([...names].map((name) => {
      const truth = slot.truth.get(name) ?? 0, predicted = slot.predicted.get(name) ?? 0;
      return [name, { truthMinor: truth, predictedMinor: predicted, deltaMinor: predicted - truth, relativeDelta: truth === 0 ? null : (predicted - truth) / Math.abs(truth) }];
    }));
    const buckets = Object.fromEntries((["income", "expense", "transfer"] as const).map((b) => [b, { truthMinor: slot.truthBucket[b], predictedMinor: slot.predictedBucket[b], deltaMinor: slot.predictedBucket[b] - slot.truthBucket[b] }]));
    const gross = Object.values(categories).reduce((sum, c) => sum + Math.abs(c.deltaMinor), 0);
    return [currency, {
      rows: slot.rows, movedRows: slot.moved, shareOfRowsMoved: ratio(slot.moved, slot.rows),
      shareOfAbsoluteMoved: ratio(slot.movedAbs, slot.abs), shareOfAbsoluteAcrossBuckets: ratio(slot.bucketMovedAbs, slot.abs),
      // Half the summed absolute category deltas: the money that would have to move back for the categories to match.
      misallocatedMinor: gross / 2, categories: sorted(categories), buckets,
      netTruthMinor: Object.values(slot.truthBucket).reduce((a, b) => a + b, 0), netPredictedMinor: Object.values(slot.predictedBucket).reduce((a, b) => a + b, 0),
    }];
  }));
}

export function merchantResolution(observations: readonly Observation[]) {
  const counts = { labelled: 0, hit: 0, wrong: 0, miss: 0, none: 0, noneOk: 0, falseMerchant: 0 };
  for (const observation of observations) {
    const result = merchantOutcome(observation.item, observation.prediction);
    if (observation.item.expect.merchant === null) { counts.none++; if (result === "none_ok") counts.noneOk++; else counts.falseMerchant++; continue; }
    counts.labelled++;
    if (result === "hit") counts.hit++; else if (result === "wrong") counts.wrong++; else counts.miss++;
  }
  return {
    ...counts, hitRate: ratio(counts.hit, counts.labelled), wrongRate: ratio(counts.wrong, counts.labelled), missRate: ratio(counts.miss, counts.labelled),
    // Of the merchants the classifier named for a labelled case, how many were the right one.
    precision: ratio(counts.hit, counts.hit + counts.wrong), falseMerchantRate: ratio(counts.falseMerchant, counts.none),
  };
}

export function kindAccuracy(observations: readonly Observation[]) {
  const confusion: Record<string, Record<string, number>> = {};
  let n = 0, hits = 0;
  for (const { item, prediction } of observations) {
    if (prediction.kind === undefined || prediction.kind === null || !item.expect.kind) continue;
    n++;
    if (prediction.kind === item.expect.kind) hits++;
    const row = (confusion[item.expect.kind] ??= {});
    row[prediction.kind] = (row[prediction.kind] ?? 0) + 1;
  }
  const perKind = Object.fromEntries(Object.entries(confusion).map(([kind, row]) => { const total = Object.values(row).reduce((a, b) => a + b, 0); return [kind, { n: total, recall: ratio(row[kind] ?? 0, total) }]; }));
  return { n, accuracy: ratio(hits, n), perKind: sorted(perKind), confusion: sorted(confusion) };
}

const CURRENCY_REGION: Record<string, string> = { USD: "US", CAD: "CA", EUR: "EU", GBP: "GB", CNY: "CN", JPY: "JP", KRW: "KR", AUD: "AU", INR: "IN", CHF: "CH", BRL: "BR", MXN: "MX", HKD: "HK", TWD: "TW", SGD: "SG" };
/** Region proxy: the currency's home region when known, else the language ("lang:de"). Real data should supply a true region. */
export function regionOf(currency: string | null | undefined, lang: string): string {
  const fromCurrency = currency ? CURRENCY_REGION[currency.toUpperCase()] : undefined;
  return fromCurrency ?? `lang:${lang || "und"}`;
}

/** Category accuracy, wrong-auto rate and merchant hit rate per group; groups under `minCell` gold-labelled cases report only their size. */
export function breakdownBy(observations: readonly Observation[], key: (o: Observation) => string, minCell = 5) {
  const groups = new Map<string, Observation[]>();
  for (const o of observations) (groups.get(key(o) || "unknown") ?? groups.set(key(o) || "unknown", []).get(key(o) || "unknown")!).push(o);
  return Object.fromEntries([...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) => {
    if (list.length < minCell) return [name, { suppressed: true as const, n: list.length }];
    const results = list.map(({ item, prediction }) => outcome(item, prediction));
    const good = results.filter((r) => ["exact", "accepted", "abstain_ok"].includes(r)).length;
    const wrongAuto = results.filter((r) => r === "wrong" || r === "false_positive").length;
    const merchant = merchantResolution(list);
    return [name, { n: list.length, accuracy: ratio(good, list.length), wrongAutoRate: ratio(wrongAuto, list.length), coverage: ratio(list.filter((o) => o.prediction.key !== null).length, list.length), merchantHitRate: merchant.hitRate, kindAccuracy: kindAccuracy(list).accuracy }];
  }));
}
