// Real-data metrics. Scoring of category outcomes reuses tools/nlp-bench/metrics.ts (outcome, summarize,
// merchantOutcome) over truth rows only; this file adds what the synthetic bench cannot have: provenance of
// labels, high-confidence errors by band, parent vs subcategory accuracy, reporting impact, suppression of
// small cells. Aggregates only; nothing here returns or prints a description.
import { flatDefaultCategories } from "../../packages/finance-core/src/taxonomy";
import { merchantOutcome, outcome, summarize, type BenchCase, type Prediction } from "../nlp-bench/metrics";
import type { EvalRow } from "./adapters";

export interface Entry { row: EvalRow; prediction: Prediction; language: string; merchantType: string; kindGuess: string }

const root = (key: string) => key.split(".")[0];
const ratio = (a: number, b: number) => (b === 0 ? null : a / b);
const CHILDREN = new Map<string, string[]>();
for (const item of flatDefaultCategories) if (item.parentKey) CHILDREN.set(item.parentKey, [...(CHILDREN.get(item.parentKey) ?? []), item.key]);

/** The bench case for a truth row: a label at parent level accepts any of its children, as a person would. */
export function benchCase(row: EvalRow): BenchCase {
  const key = row.labelKey!;
  const accept = key.includes(".") ? [root(key)] : CHILDREN.get(key) ?? [];
  return { id: String(row.row), description: row.text, amountMinor: row.amountMinor, accountType: row.accountType, source: "real", lang: "en", expect: { key, accept, kind: row.kind ?? "", merchant: row.merchantLabel }, tags: [] };
}

export type Bucket = "income" | "expense" | "transfer";
const bucketOfKey = (key: string): Bucket => (root(key) === "income" ? "income" : root(key) === "transfers" ? "transfer" : "expense");
/** The income / expense / transfer bucket reporting would use. An uncategorized line falls back to its kind or the sign of the amount. */
export function predictedBucket(entry: Pick<Entry, "row" | "prediction">): Bucket {
  const { prediction, row } = entry;
  if (prediction.key !== null) return bucketOfKey(prediction.key);
  if (prediction.kind === "transfer" || prediction.kind === "card_payment") return "transfer";
  return row.amountMinor > 0 ? "income" : "expense";
}
export const labelBucket = (row: EvalRow): Bucket => bucketOfKey(row.labelKey!);

export interface Thresholds { apply: number; suggest: number }
export const bandEdges = ({ apply, suggest }: Thresholds) => [0, suggest, apply, (apply + 1) / 2, 1.0001];
export function bandName(confidence: number | undefined, thresholds: Thresholds): string {
  if (confidence === undefined) return "unscored";
  const edges = bandEdges(thresholds);
  for (let i = 0; i + 1 < edges.length; i++) if (confidence >= edges[i] && confidence < edges[i + 1]) return `${edges[i].toFixed(2)}-${Math.min(edges[i + 1], 1).toFixed(2)}`;
  return "unscored";
}

const pct = (value: number | null) => (value === null ? null : Math.round(value * 10000) / 10000);

export interface Metrics {
  rows: number;
  labelled: number;
  unmappedLabels: number;
  unlabeled: number;
  accuracy: number | null;
  precision: number | null;
  recall: number | null;
  /** Wrong category filed automatically, over labelled rows. */
  wrongAutoRate: number | null;
  /** Wrong category filed automatically, over rows the system filed. */
  wrongOfFiled: number | null;
  coverage: number | null;
  abstention: number | null;
  top3: number | null;
  macroF1: number | null;
  parentAccuracy: number | null;
  subcategoryAccuracy: number | null;
  subcategoryGivenParent: number | null;
  kindAccuracy: number | null;
  kindLabelled: number;
  merchantResolution: number | null;
  merchantLabelHit: number | null;
  merchantLabelled: number;
  highConfidence: { threshold: number; filed: number; wrong: number; wrongRate: number | null };
  bands: Record<string, { filed: number; wrong: number; wrongRate: number | null }>;
  reportingImpact: { rows: number; shareOfRows: number | null; absoluteMinorByCurrency: Record<string, number>; shareOfAbsolute: number | null };
}

export function metrics(entries: readonly Entry[], thresholds: Thresholds): Metrics {
  const truth = entries.filter(({ row }) => row.labelStatus === "truth");
  const pairs = truth.map((entry) => ({ item: benchCase(entry.row), prediction: entry.prediction }));
  const s = summarize(pairs);
  const filed = pairs.filter(({ prediction }) => prediction.key !== null);
  const isWrong = ({ item, prediction }: (typeof pairs)[number]) => ["wrong", "false_positive"].includes(outcome(item, prediction));

  const bands: Metrics["bands"] = {};
  for (const pair of filed) {
    const slot = (bands[bandName(pair.prediction.confidence, thresholds)] ??= { filed: 0, wrong: 0, wrongRate: null });
    slot.filed++;
    if (isWrong(pair)) slot.wrong++;
  }
  for (const slot of Object.values(bands)) slot.wrongRate = pct(ratio(slot.wrong, slot.filed));
  // A system without a score applies everything it files, so unscored counts as high confidence.
  const high = filed.filter(({ prediction }) => prediction.confidence === undefined || prediction.confidence >= thresholds.apply);
  const highWrong = high.filter(isWrong).length;

  const parentHits = truth.filter(({ row, prediction }) => prediction.key !== null && root(prediction.key) === root(row.labelKey!)).length;
  const subs = truth.filter(({ row }) => row.labelKey!.includes("."));
  const subHits = subs.filter(({ row, prediction }) => prediction.key === row.labelKey).length;
  const subParent = subs.filter(({ row, prediction }) => prediction.key !== null && root(prediction.key) === root(row.labelKey!));

  const kindRows = truth.filter(({ row, prediction }) => row.kind && prediction.kind !== undefined);
  const kindHits = kindRows.filter(({ row, prediction }) => prediction.kind === row.kind).length;

  const merchantRows = truth.filter(({ row }) => row.merchantLabel);
  const merchantHits = merchantRows.filter(({ row, prediction }) => merchantOutcome(benchCase(row), prediction) === "hit").length;

  const moved = truth.filter((entry) => predictedBucket(entry) !== labelBucket(entry.row));
  const absoluteMinorByCurrency: Record<string, number> = {};
  let movedAbs = 0, totalAbs = 0;
  for (const { row } of truth) totalAbs += Math.abs(row.amountMinor);
  for (const { row } of moved) { absoluteMinorByCurrency[row.currency] = (absoluteMinorByCurrency[row.currency] ?? 0) + Math.abs(row.amountMinor); movedAbs += Math.abs(row.amountMinor); }

  return {
    rows: entries.length,
    labelled: truth.length,
    unmappedLabels: entries.filter(({ row }) => row.labelStatus === "unmapped").length,
    unlabeled: entries.filter(({ row }) => row.labelStatus === "unlabeled").length,
    accuracy: truth.length ? pct(s.accuracy) : null,
    precision: filed.length ? pct(s.precision) : null,
    recall: truth.length ? pct(s.recall) : null,
    wrongAutoRate: truth.length ? pct(s.errorRate) : null,
    wrongOfFiled: filed.length ? pct(filed.filter(isWrong).length / filed.length) : null,
    coverage: truth.length ? pct(s.coverage) : null,
    abstention: truth.length ? pct(1 - s.coverage) : null,
    top3: truth.length ? pct(s.top3) : null,
    macroF1: truth.length ? pct(s.macroF1) : null,
    parentAccuracy: pct(ratio(parentHits, truth.length)),
    subcategoryAccuracy: pct(ratio(subHits, subs.length)),
    subcategoryGivenParent: pct(ratio(subHits, subParent.length)),
    kindAccuracy: pct(ratio(kindHits, kindRows.length)),
    kindLabelled: kindRows.length,
    merchantResolution: pct(ratio(entries.filter(({ prediction }) => (prediction.merchantNames ?? []).length > 0).length, entries.length)),
    merchantLabelHit: pct(ratio(merchantHits, merchantRows.length)),
    merchantLabelled: merchantRows.length,
    highConfidence: { threshold: thresholds.apply, filed: high.length, wrong: highWrong, wrongRate: pct(ratio(highWrong, high.length)) },
    bands,
    reportingImpact: { rows: moved.length, shareOfRows: pct(ratio(moved.length, truth.length)), absoluteMinorByCurrency, shareOfAbsolute: pct(ratio(movedAbs, totalAbs)) },
  };
}

export type Cell = Metrics | { suppressed: true; rows: number; labelled: number };
export const DEFAULT_MIN_CELL = 5;

/** Breakdowns by a dimension; a group with fewer than `minCell` labelled rows reports only its size. */
export function breakdown(entries: readonly Entry[], key: (entry: Entry) => string, thresholds: Thresholds, minCell = DEFAULT_MIN_CELL): Record<string, Cell> {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) { const name = key(entry) || "unknown"; (groups.get(name) ?? groups.set(name, []).get(name)!).push(entry); }
  return Object.fromEntries([...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) => {
    const labelled = list.filter(({ row }) => row.labelStatus === "truth").length;
    return [name, labelled < minCell ? { suppressed: true as const, rows: list.length, labelled } : metrics(list, thresholds)];
  }));
}

/** Provenance of labels over a set of rows: what counts as ground truth and what is only unlabeled coverage. */
export function coverageReport(rows: readonly EvalRow[]) {
  const bySource: Record<string, number> = {};
  for (const row of rows) bySource[row.labelSource] = (bySource[row.labelSource] ?? 0) + 1;
  const count = (status: EvalRow["labelStatus"]) => rows.filter((row) => row.labelStatus === status).length;
  return { rows: rows.length, groundTruth: count("truth"), userLabelledButUnmapped: count("unmapped"), unlabeled: count("unlabeled"), groundTruthShare: pct(ratio(count("truth"), rows.length)), bySource };
}
