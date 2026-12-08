// Latency and memory measurement for a synchronous function over a list of inputs.
export interface LatencySummary { n: number; p50Ms: number; p95Ms: number; p99Ms: number; maxMs: number; meanMs: number; throughputPerSec: number }

export function percentile(sortedValues: readonly number[], p: number): number {
  if (!sortedValues.length) return NaN;
  const rank = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1));
  return sortedValues[rank];
}

export function summarizeLatency(samplesMs: readonly number[]): LatencySummary {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const total = sorted.reduce((a, b) => a + b, 0);
  return { n: sorted.length, p50Ms: percentile(sorted, 50), p95Ms: percentile(sorted, 95), p99Ms: percentile(sorted, 99), maxMs: sorted[sorted.length - 1] ?? NaN, meanMs: sorted.length ? total / sorted.length : NaN, throughputPerSec: total > 0 ? sorted.length / (total / 1000) : NaN };
}

export interface MemorySummary { rssBeforeMB: number; rssPeakMB: number; rssAfterMB: number; heapBeforeMB: number; heapAfterMB: number; rssGrowthMB: number }
const mb = (bytes: number) => Math.round((bytes / 1048576) * 10) / 10;

/** Runs `fn` on every input (after `warmup` untimed runs), timing each call and sampling RSS every `sampleEvery` calls. */
export function measure<T>(inputs: readonly T[], fn: (input: T) => unknown, options: { warmup?: number; sampleEvery?: number } = {}): { latency: LatencySummary; memory: MemorySummary } {
  const { warmup = 20, sampleEvery = 25 } = options;
  for (const input of inputs.slice(0, warmup)) fn(input);
  (globalThis as { gc?: () => void }).gc?.();
  const before = process.memoryUsage();
  let peak = before.rss;
  const samples: number[] = [];
  inputs.forEach((input, index) => {
    const start = performance.now();
    fn(input);
    samples.push(performance.now() - start);
    if (index % sampleEvery === 0) peak = Math.max(peak, process.memoryUsage().rss);
  });
  const after = process.memoryUsage();
  peak = Math.max(peak, after.rss);
  return {
    latency: summarizeLatency(samples),
    memory: { rssBeforeMB: mb(before.rss), rssPeakMB: mb(peak), rssAfterMB: mb(after.rss), heapBeforeMB: mb(before.heapUsed), heapAfterMB: mb(after.heapUsed), rssGrowthMB: mb(after.rss - before.rss) },
  };
}
