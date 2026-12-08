// Confidence calibration over generic scored items (works for category, merchant, kind and OCR field confidences).
export interface Scored { id: string; confidence: number; correct: boolean }

export interface ReliabilityBin { from: number; to: number; count: number; meanConfidence: number; accuracy: number; gap: number }

export const DEFAULT_EDGES = [0, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 1.0001];

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** Reliability bins over [from, to); empty bins are omitted. Confidences are clamped into [0, 1]. */
export function reliabilityBins(items: readonly Scored[], edges: readonly number[] = DEFAULT_EDGES): ReliabilityBin[] {
  const bins: ReliabilityBin[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const inside = items.filter(({ confidence }) => { const c = clamp01(confidence); return c >= edges[i] && c < edges[i + 1]; });
    if (!inside.length) continue;
    const meanConfidence = inside.reduce((sum, item) => sum + clamp01(item.confidence), 0) / inside.length;
    const accuracy = inside.filter((item) => item.correct).length / inside.length;
    bins.push({ from: edges[i], to: Math.min(edges[i + 1], 1), count: inside.length, meanConfidence, accuracy, gap: meanConfidence - accuracy });
  }
  return bins;
}

export interface CalibrationSummary { n: number; ece: number | null; mce: number | null; brier: number | null; overconfident: number | null; bins: ReliabilityBin[] }

/** Expected / maximum calibration error, Brier score and the share of items in over-confident bins (mean confidence above accuracy). */
export function calibrationSummary(items: readonly Scored[], edges: readonly number[] = DEFAULT_EDGES): CalibrationSummary {
  const bins = reliabilityBins(items, edges);
  const n = items.length;
  if (!n) return { n: 0, ece: null, mce: null, brier: null, overconfident: null, bins };
  const ece = bins.reduce((sum, bin) => sum + (bin.count / n) * Math.abs(bin.gap), 0);
  const mce = Math.max(...bins.map((bin) => Math.abs(bin.gap)));
  const brier = items.reduce((sum, item) => sum + (clamp01(item.confidence) - (item.correct ? 1 : 0)) ** 2, 0) / n;
  const overconfident = bins.filter((bin) => bin.gap > 0).reduce((sum, bin) => sum + bin.count, 0) / n;
  return { n, ece, mce, brier, overconfident, bins };
}

/** Wrong items at or above `threshold`, most confident first. Ids only: the caller decides what else may be shown. */
export function highConfidenceErrors(items: readonly Scored[], threshold: number): { threshold: number; above: number; wrong: number; wrongRate: number | null; ids: string[] } {
  const above = items.filter((item) => item.confidence >= threshold);
  const wrong = above.filter((item) => !item.correct).sort((a, b) => b.confidence - a.confidence || a.id.localeCompare(b.id));
  return { threshold, above: above.length, wrong: wrong.length, wrongRate: above.length ? wrong.length / above.length : null, ids: wrong.map((item) => item.id) };
}

/** Accuracy and coverage when only items at or above each threshold are accepted. */
export function selectiveCurve(items: readonly Scored[], thresholds: readonly number[] = [0, 0.5, 0.7, 0.8, 0.9, 0.95]) {
  return thresholds.map((threshold) => {
    const kept = items.filter((item) => item.confidence >= threshold);
    return { threshold, coverage: items.length ? kept.length / items.length : null, accuracy: kept.length ? kept.filter((item) => item.correct).length / kept.length : null };
  });
}
