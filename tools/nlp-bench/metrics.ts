// Scoring for the classification benchmark. Pure functions over (case, prediction) pairs; see README.md
// for what each figure means and LABELING.md for the labels.

export interface BenchCase {
  id: string;
  description: string;
  amountMinor: number;
  accountType: string | null;
  source: string;
  lang: string;
  /** Optional finer language label (ADR-007); when absent the bench detects it from the description. */
  language?: string;
  expect: { key: string | null; accept: string[]; kind: string; merchant: string | null };
  tags: string[];
}

export interface Prediction {
  /** Default-category key, or null for "abstain / Uncategorized". */
  key: string | null;
  /** Ranked alternatives, best first (may include `key`). */
  candidates?: string[];
  /** 0..1 heuristic score, when the classifier has one. */
  confidence?: number;
  /** Names the classifier resolved the merchant to (canonical id, display name, aliases), or empty. */
  merchantNames?: string[];
  kind?: string | null;
}

export type Outcome = "exact" | "accepted" | "abstain_ok" | "missed" | "wrong" | "false_positive";

const root = (key: string) => key.split(".")[0];

export function outcome(item: BenchCase, prediction: Prediction): Outcome {
  const { key, accept } = item.expect;
  if (prediction.key === null) return key === null ? "abstain_ok" : "missed";
  if (prediction.key === key) return "exact";
  if (accept.includes(prediction.key)) return "accepted";
  return key === null ? "false_positive" : "wrong";
}

const fold = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

export function merchantOutcome(item: BenchCase, prediction: Prediction): "hit" | "miss" | "wrong" | "none_ok" | "false_merchant" {
  const names = (prediction.merchantNames ?? []).map(fold).filter(Boolean);
  if (item.expect.merchant === null) return names.length ? "false_merchant" : "none_ok";
  if (!names.length) return "miss";
  // The label is a brand as people say it ("delta", "apple"); a classifier may name the legal entity or the
  // service ("Delta Air Lines", "Apple Store"). One containing the other (at least three characters) is a hit.
  const wanted = fold(item.expect.merchant);
  const same = (name: string) => name === wanted || (Math.min(name.length, wanted.length) >= 3 && (name.includes(wanted) || wanted.includes(name)));
  return names.some(same) ? "hit" : "wrong";
}

export interface Summary {
  cases: number;
  /** exact + accepted + correct abstentions, over all cases. */
  accuracy: number;
  /** exact, over cases that have a gold key. */
  exact: number;
  /** exact + accepted, over cases that have a gold key (recall of a usable category). */
  recall: number;
  /** exact + accepted, over the predictions made (how often a shown category is right). */
  precision: number;
  /** wrong + false_positive, over all cases: how often a person is shown a wrong category. */
  errorRate: number;
  /** predictions made, over all cases. */
  coverage: number;
  /** false_positive, over cases whose gold key is null (unknown / undeterminable lines). */
  falsePositiveOnUnknown: number;
  /** abstain_ok, over cases whose gold key is null. */
  unknownDetection: number;
  /** gold key within the first three candidates (or accepted), over cases that have a gold key. */
  top3: number;
  macroF1: number;
  weightedF1: number;
  kindAccuracy: number | null;
  merchant: { labelled: number; hit: number; wrong: number; miss: number; falseOnNone: number; accuracy: number; falseRate: number };
  outcomes: Record<Outcome, number>;
  perRoot: Record<string, { support: number; precision: number; recall: number; f1: number }>;
}

const ratio = (part: number, whole: number) => (whole === 0 ? 0 : part / whole);

export function summarize(pairs: ReadonlyArray<{ item: BenchCase; prediction: Prediction }>): Summary {
  const outcomes: Record<Outcome, number> = { exact: 0, accepted: 0, abstain_ok: 0, missed: 0, wrong: 0, false_positive: 0 };
  // Per root: tp = a correct prediction for a case of this root; fp = a prediction of this root that was not correct;
  // fn = a case of this root that was missed or filed elsewhere.
  const roots = new Map<string, { tp: number; fp: number; fn: number; support: number }>();
  const slot = (name: string) => roots.get(name) ?? roots.set(name, { tp: 0, fp: 0, fn: 0, support: 0 }).get(name)!;
  let top3 = 0, kinds = 0, kindHits = 0;
  const merchant = { labelled: 0, hit: 0, wrong: 0, miss: 0, falseOnNone: 0, none: 0 };
  for (const { item, prediction } of pairs) {
    const result = outcome(item, prediction);
    outcomes[result]++;
    const gold = item.expect.key;
    if (gold !== null) {
      slot(root(gold)).support++;
      if (result === "exact" || result === "accepted") slot(root(gold)).tp++;
      else slot(root(gold)).fn++;
      const ranked = [prediction.key, ...(prediction.candidates ?? [])].filter((key): key is string => !!key).filter((key, index, all) => all.indexOf(key) === index).slice(0, 3);
      if (ranked.some((key) => key === gold || item.expect.accept.includes(key))) top3++;
    }
    if (result === "wrong" || result === "false_positive") slot(root(prediction.key!)).fp++;
    if (prediction.kind !== undefined) {
      kinds++;
      if (prediction.kind === item.expect.kind) kindHits++;
    }
    const m = merchantOutcome(item, prediction);
    if (item.expect.merchant === null) {
      merchant.none++;
      if (m === "false_merchant") merchant.falseOnNone++;
    } else {
      merchant.labelled++;
      if (m === "hit") merchant.hit++;
      else if (m === "wrong") merchant.wrong++;
      else merchant.miss++;
    }
  }
  const total = pairs.length;
  const withKey = outcomes.exact + outcomes.accepted + outcomes.missed + outcomes.wrong;
  const unknown = outcomes.abstain_ok + outcomes.false_positive;
  const predicted = outcomes.exact + outcomes.accepted + outcomes.wrong + outcomes.false_positive;
  const perRoot: Summary["perRoot"] = {};
  let macro = 0, weighted = 0, classes = 0;
  for (const [name, counts] of [...roots].sort(([a], [b]) => a.localeCompare(b))) {
    const precision = ratio(counts.tp, counts.tp + counts.fp);
    const recall = ratio(counts.tp, counts.tp + counts.fn);
    const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
    perRoot[name] = { support: counts.support, precision, recall, f1 };
    if (counts.support > 0) {
      classes++;
      macro += f1;
      weighted += f1 * counts.support;
    }
  }
  return {
    cases: total,
    accuracy: ratio(outcomes.exact + outcomes.accepted + outcomes.abstain_ok, total),
    exact: ratio(outcomes.exact, withKey),
    recall: ratio(outcomes.exact + outcomes.accepted, withKey),
    precision: ratio(outcomes.exact + outcomes.accepted, predicted),
    errorRate: ratio(outcomes.wrong + outcomes.false_positive, total),
    coverage: ratio(predicted, total),
    falsePositiveOnUnknown: ratio(outcomes.false_positive, unknown),
    unknownDetection: ratio(outcomes.abstain_ok, unknown),
    top3: ratio(top3, withKey),
    macroF1: ratio(macro, classes),
    weightedF1: ratio(weighted, withKey),
    kindAccuracy: kinds ? kindHits / kinds : null,
    merchant: {
      labelled: merchant.labelled, hit: merchant.hit, wrong: merchant.wrong, miss: merchant.miss, falseOnNone: merchant.falseOnNone,
      accuracy: ratio(merchant.hit, merchant.labelled), falseRate: ratio(merchant.falseOnNone, merchant.none),
    },
    outcomes,
    perRoot,
  };
}

export interface CalibrationBin { from: number; to: number; count: number; meanConfidence: number; precision: number }

/** Reliability of the confidence score over the predictions made (abstentions carry no claim). */
export function calibration(pairs: ReadonlyArray<{ item: BenchCase; prediction: Prediction }>, edges = [0, 0.5, 0.7, 0.8, 0.9, 0.95, 1.0001]): { bins: CalibrationBin[]; ece: number } | null {
  const made = pairs.filter(({ prediction }) => prediction.key !== null && typeof prediction.confidence === "number");
  if (!made.length) return null;
  const bins: CalibrationBin[] = [];
  let ece = 0;
  for (let index = 0; index + 1 < edges.length; index++) {
    const inside = made.filter(({ prediction }) => prediction.confidence! >= edges[index] && prediction.confidence! < edges[index + 1]);
    if (!inside.length) continue;
    const right = inside.filter(({ item, prediction }) => ["exact", "accepted"].includes(outcome(item, prediction))).length;
    const meanConfidence = inside.reduce((sum, { prediction }) => sum + prediction.confidence!, 0) / inside.length;
    const precision = right / inside.length;
    bins.push({ from: edges[index], to: Math.min(edges[index + 1], 1), count: inside.length, meanConfidence, precision });
    ece += (inside.length / made.length) * Math.abs(meanConfidence - precision);
  }
  return { bins, ece };
}

/** Precision and error rate when only predictions at or above a confidence threshold are applied. */
export function coverageCurve(pairs: ReadonlyArray<{ item: BenchCase; prediction: Prediction }>, thresholds = [0, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95]) {
  return thresholds.map((threshold) => {
    const gated = pairs.map(({ item, prediction }) => ({ item, prediction: prediction.key !== null && (prediction.confidence ?? 1) < threshold ? { ...prediction, key: null } : prediction }));
    const summary = summarize(gated);
    return { threshold, coverage: summary.coverage, precision: summary.precision, recall: summary.recall, errorRate: summary.errorRate };
  });
}
