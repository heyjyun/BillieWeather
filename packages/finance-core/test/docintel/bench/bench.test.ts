// Before/after scoring of OCR Stage H1. See README.md. Prints a table; with H1_BENCH_WRITE=1 writes tools/ocr-bench/results/h1-<split>.json
// (and h1-perf.json). Asserts only safety invariants: no thrown errors. The silent-incorrect count is reported, never asserted.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { H1Split } from "../corpus/types";
import { runBaseline, runH1, type BenchCase, type Outcome } from "./adapters";
import { measureSystem } from "./perf";
import { breakdown, compareRuns, scoreRun, summarize, totalOf, type GroupBy, type SystemRun } from "./score";
import { loadCorpus, loadReplay } from "./sets";

const split = (process.env.H1_BENCH_SPLIT === "heldout" ? "heldout" : "dev") as H1Split;
const write = process.env.H1_BENCH_WRITE === "1";
const withPerf = write || process.env.H1_BENCH_PERF === "1";
const resultsDir = fileURLToPath(new URL("../../../../../tools/ocr-bench/results/", import.meta.url));

const SYSTEMS: Array<{ name: string; run: (c: BenchCase) => Promise<Outcome> | Outcome }> = [
  { name: "baseline", run: runBaseline },
  { name: "h1", run: (c) => runH1(c) },
  { name: "h1+repairs", run: (c) => runH1(c, { acceptRepairs: true }) },
];

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((k) => [k, stable((value as Record<string, unknown>)[k])]));
  return value;
}
const json = (value: unknown) => `${JSON.stringify(stable(value), null, 2)}\n`;

async function runSet(cases: BenchCase[]) {
  const runs: SystemRun[] = [];
  for (const system of SYSTEMS) {
    const outcomes: Outcome[] = [];
    for (const c of cases) outcomes.push(await system.run(c));
    runs.push(scoreRun(system.name, cases, outcomes));
  }
  return runs;
}

const pct = (r: { rate: number | null }) => (r.rate === null ? "  n/a" : `${(r.rate * 100).toFixed(1).padStart(5)}%`);
const frac = (r: { n: number; d: number; rate: number | null }) => `${pct(r)} (${r.n}/${r.d})`;

function table(setName: string, runs: SystemRun[]): string {
  const rows = [["metric", ...runs.map((r) => r.system)]];
  const sums = runs.map((r) => summarize(totalOf(r), { docTypeApplicable: r.system !== "baseline" }));
  const line = (label: string, f: (s: (typeof sums)[number]) => string) => rows.push([label, ...sums.map(f)]);
  line("cases (errors)", (s) => `${s.cases} (${s.errors})`);
  line("tx recall", (s) => frac(s.transactions.recall));
  line("tx precision", (s) => frac(s.transactions.precision));
  line("tx date acc", (s) => frac(s.transactions.date));
  line("tx amount acc", (s) => frac(s.transactions.amount));
  line("tx balance acc", (s) => frac(s.transactions.balance));
  line("tx descr acc", (s) => frac(s.transactions.description));
  line("receipt total acc", (s) => frac(s.receiptFields.total));
  line("receipt date acc", (s) => frac(s.receiptFields.date));
  line("receipt merchant acc", (s) => frac(s.receiptFields.merchant));
  line("amount acc (pooled)", (s) => frac(s.amountAccuracy));
  line("date acc (pooled)", (s) => frac(s.dateAccuracy));
  line("currency acc", (s) => frac(s.currencyAccuracy));
  line("docType acc", (s) => (typeof s.docTypeAccuracy === "string" ? "n/a (routed)" : frac(s.docTypeAccuracy)));
  line("auto-accept coverage", (s) => frac(s.autoAcceptCoverage));
  line("SILENT INCORRECT", (s) => `${pct(s.silentIncorrect.rate)} (${s.silentIncorrect.wrong}/${s.silentIncorrect.acceptedValues}) in ${s.silentIncorrect.cases} cases`);
  line("recon claimed (clean)", (s) => frac(s.reconciliation.checkableCleanClaimed));
  line("FALSE reconciliation", (s) => String(s.reconciliation.falseReconciliations.count));
  line("ambiguous protected", (s) => frac(s.ambiguity.ambiguousOrUnrecoverableProtected));
  line("recoverable all right", (s) => frac(s.ambiguity.recoverableAllCorrect));
  line("recoverable + accepted", (s) => frac(s.ambiguity.recoverableAllCorrectAndAccepted));
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return [`=== ${setName} ===`, ...rows.map((r) => r.map((cell, i) => cell.padEnd(widths[i])).join("  "))].join("\n");
}

function report(runs: SystemRun[]) {
  const by = (g: GroupBy) => Object.fromEntries(runs.map((r) => [r.system, breakdown(r, g)]));
  return {
    cases: runs[0]?.cases.length ?? 0,
    systems: Object.fromEntries(runs.map((r) => [r.system, summarize(totalOf(r), { docTypeApplicable: r.system !== "baseline" })])),
    breakdowns: { docType: by("docType"), corruption: by("corruption"), family: by("family"), language: by("language"), engine: by("engine") },
    comparisons: [compareRuns(runs[0], runs[1]), compareRuns(runs[0], runs[2])],
  };
}

describe(`H1 bench (${split})`, async () => {
  const corpus = await loadCorpus(split);
  const replay = split === "dev" ? loadReplay() : [];
  const sets: Array<[string, BenchCase[]]> = [["corpus", corpus], ["replay", replay]];
  const output: Record<string, unknown> = { split };
  const perfOutput: Record<string, unknown> = {};

  for (const [name, cases] of sets) {
    it(`${name}: ${cases.length} cases`, async () => {
      if (cases.length === 0) {
        console.log(`=== ${name} (${split}): 0 cases ===`);
        output[name] = { cases: 0 };
        return;
      }
      const runs = await runSet(cases);
      output[name] = report(runs);
      console.log(table(`${name} (${split}), ${cases.length} cases`, runs));
      for (const c of (output[name] as ReturnType<typeof report>).comparisons) console.log(`${c.before} -> ${c.after}: regressions ${c.regressions.count} [${c.regressions.ids.join(", ")}], improvements ${c.improvements.count}`);
      const h1 = summarize(totalOf(runs[1]));
      console.log(`H1 SILENT INCORRECT VALUES (${name}): ${h1.silentIncorrect.wrong} of ${h1.silentIncorrect.acceptedValues} accepted; cases: ${h1.silentIncorrect.caseIds.join(", ") || "none"}`);
      if (withPerf) {
        perfOutput[name] = {};
        for (const system of SYSTEMS) {
          const result = await measureSystem(cases, system.run);
          (perfOutput[name] as Record<string, unknown>)[system.name] = result;
          console.log(`perf ${name} ${system.name}: mean ${result.latency.meanMs} ms, p50 ${result.latency.p50Ms}, p95 ${result.latency.p95Ms}, max ${result.latency.maxMs}, total/pass ${result.latency.totalMsPerPass} ms; heap ${result.memory.heapUsedBeforeMB} -> ${result.memory.heapUsedAfterMB} MB, peak RSS ${result.memory.peakRssMB} MB (${result.memory.note})`);
        }
      }
      // Safety invariant for H1 on any split: no case throws.
      for (const run of runs.slice(1)) expect(run.cases.filter((_, i) => run.outcomes[i].error !== null).map((c) => c.id), `${run.system} thrown errors`).toEqual([]);
    }, 600_000);
  }

  it("writes results when H1_BENCH_WRITE=1", () => {
    if (!write) return;
    mkdirSync(resultsDir, { recursive: true });
    writeFileSync(`${resultsDir}h1-${split}.json`, json(output));
    writeFileSync(`${resultsDir}h1-perf.json`, json(perfOutput));
  });
});
