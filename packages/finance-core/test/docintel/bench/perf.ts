// Latency and memory of each system over a set of cases. Single-process Node measurements: they vary with the machine and load,
// they are not a mobile device's numbers, and they are kept out of the deterministic results file.
import type { BenchCase, Outcome } from "./adapters";

export interface LatencyStats { meanMs: number; p50Ms: number; p95Ms: number; maxMs: number; totalMsPerPass: number; documents: number; passes: number }
export interface MemoryStats { heapUsedBeforeMB: number; heapUsedAfterMB: number; gcForced: boolean; peakRssMB: number; note: string }

const round = (x: number) => Math.round(x * 1000) / 1000;
const quantile = (sorted: number[], q: number) => (sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]);
const MB = 1024 * 1024;

export async function measureSystem(cases: BenchCase[], run: (c: BenchCase) => Outcome | Promise<Outcome>, passes = 5): Promise<{ latency: LatencyStats; memory: MemoryStats }> {
  for (const c of cases) await run(c); // warm-up pass: JIT, caches
  const gc = (globalThis as { gc?: () => void }).gc;
  gc?.();
  const before = process.memoryUsage().heapUsed;
  const perDoc: number[][] = cases.map(() => []);
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < cases.length; i++) {
      const start = performance.now();
      await run(cases[i]);
      perDoc[i].push(performance.now() - start);
    }
  }
  const afterRaw = process.memoryUsage().heapUsed;
  gc?.();
  const after = gc ? process.memoryUsage().heapUsed : afterRaw;
  // Per-document latency = mean over the timed passes; the statistics are over documents.
  const means = perDoc.map((times) => times.reduce((a, b) => a + b, 0) / Math.max(1, times.length));
  const sorted = [...means].sort((a, b) => a - b);
  const total = means.reduce((a, b) => a + b, 0);
  return {
    latency: { meanMs: round(means.length ? total / means.length : 0), p50Ms: round(quantile(sorted, 0.5)), p95Ms: round(quantile(sorted, 0.95)), maxMs: round(sorted[sorted.length - 1] ?? 0), totalMsPerPass: round(total), documents: cases.length, passes },
    memory: {
      heapUsedBeforeMB: round(before / MB), heapUsedAfterMB: round(after / MB), gcForced: gc !== undefined,
      peakRssMB: round((process.resourceUsage().maxRSS * 1024) / MB),
      note: gc ? "heapUsed measured after a forced GC" : "global.gc is not exposed (run node with --expose-gc): heapUsed after is not collected, treat it as an upper bound",
    },
  };
}
