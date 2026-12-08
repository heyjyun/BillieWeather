// Extended evaluation over the SYNTHETIC bench corpora (dev, validation). Never reads heldout.jsonl.
//   tools/nlp-real-eval/synth.sh [--set dev|validation|both] [--out report.json]
// Real data goes through eval.ts (private output). This runner is the validation of the metric code on labelled synthetic data;
// its figures describe the synthetic corpus and the current lexicon only.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Categorizer } from "../../packages/finance-core/src/categorizer";
import { inferKind } from "../../packages/finance-core/src/ledger/domain";
import { merchantIdentity } from "../../packages/finance-core/src/receipt/merchant";
import * as nlp from "../../packages/finance-core/src/nlp";
import { outcome, type BenchCase, type Prediction } from "../nlp-bench/metrics";
import { systems as engineSystems } from "../nlp-bench/systems";
import { breakdownBy, confusionPairs, errorsByCause, kindAccuracy, merchantResolution, regionOf, reportingImpact, type Observation } from "./analysis";
import { calibrationSummary, highConfidenceErrors, selectiveCurve, type Scored } from "./calibration";
import { measure } from "./perf";
import { banner, label, type Provenance } from "./provenance";

// The sealed split is not in this list and must never be added.
const CORPORA = { dev: "dev.jsonl", validation: "validation.jsonl" } as const;
type SetName = keyof typeof CORPORA;

const legacy = (() => {
  const categorizer = new Categorizer([], { region: null, nlp: false });
  return (item: BenchCase): Prediction => {
    const result = categorizer.explain(item.description, item.amountMinor, item.accountType as never);
    const identity = merchantIdentity(item.description);
    return { key: result.key, merchantNames: identity.known && identity.key ? [identity.key] : [], kind: inferKind({ amountMinor: item.amountMinor, accountType: item.accountType as never, description: item.description }) };
  };
})();

interface SystemUnderTest { name: string; provenance: Provenance; classify: (item: BenchCase) => Prediction }
export const SYSTEMS: SystemUnderTest[] = [
  { name: "baseline", provenance: "synthetic", classify: legacy },
  // Any system with an L4 trace runs a simulated model: its figures are mocked-model and never share an aggregate with the others.
  ...engineSystems.map((system) => ({ name: system.name, provenance: (system.l4 ? "mocked-model" : "synthetic") as Provenance, classify: system.classify })),
];

export function evaluateSystem(system: SystemUnderTest, cases: readonly BenchCase[], datasetProvenance: Provenance, apply = nlp.APPLY_THRESHOLD) {
  // A mocked model on a synthetic corpus is mocked-model; real data stays real only when the system is not mocked.
  const provenance: Provenance = system.provenance === "mocked-model" ? "mocked-model" : datasetProvenance;
  const observations: Observation[] = cases.map((item) => ({ item, prediction: system.classify(item), region: regionOf(null, item.lang) }));
  const scored: Scored[] = observations.filter(({ prediction }) => prediction.key !== null).map(({ item, prediction }) => ({ id: item.id, confidence: prediction.confidence ?? 1, correct: ["exact", "accepted"].includes(outcome(item, prediction)) }));
  const results = observations.map(({ item, prediction }) => outcome(item, prediction));
  return label(provenance, {
    cases: cases.length,
    accuracy: results.filter((r) => ["exact", "accepted", "abstain_ok"].includes(r)).length / cases.length,
    wrongAutoRate: results.filter((r) => r === "wrong" || r === "false_positive").length / cases.length,
    coverage: observations.filter(({ prediction }) => prediction.key !== null).length / cases.length,
    unscoredPredictions: observations.filter(({ prediction }) => prediction.key !== null && prediction.confidence === undefined).length,
    calibration: calibrationSummary(scored),
    highConfidenceErrors: highConfidenceErrors(scored, apply),
    selective: selectiveCurve(scored),
    errorCauses: errorsByCause(observations),
    confusions: confusionPairs(observations),
    reportingImpact: reportingImpact(observations, () => "unspecified"),
    merchant: merchantResolution(observations),
    kind: kindAccuracy(observations),
    byRegion: breakdownBy(observations, (o) => o.region ?? "unknown"),
    byLanguage: breakdownBy(observations, (o) => o.item.lang),
    // Latency of a simulated model says nothing about a real one (the mock replays recorded answers), so it is not measured.
    performance: provenance === "mocked-model" ? null : measure(cases, (item) => system.classify(item)),
  });
}

export function runSynthetic(repoRoot: string, sets: readonly SetName[]) {
  const out: Record<string, unknown> = {};
  for (const name of sets) {
    const cases = readFileSync(join(repoRoot, "tools/nlp-bench/corpus", CORPORA[name]), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as BenchCase);
    out[name] = { dataset: { provenance: "synthetic", cases: cases.length }, systems: Object.fromEntries(SYSTEMS.map((system) => [system.name, evaluateSystem(system, cases, "synthetic")])) };
  }
  return { kind: "nlp-extended-evaluation", provenance: "synthetic" as Provenance, lexicon: nlp.LEXICON_VERSION, thresholds: { apply: nlp.APPLY_THRESHOLD, suggest: nlp.SUGGEST_THRESHOLD }, sets: out };
}

function main(args: string[]) {
  const option = (name: string, fallback?: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  const which = option("--set", "both")!;
  const sets: SetName[] = which === "both" ? ["dev", "validation"] : [which as SetName];
  if (sets.some((s) => !(s in CORPORA))) throw new Error("--set must be dev, validation or both (the sealed split is not available here)");
  const report = runSynthetic(process.env.NLP_BENCH_ROOT ?? process.cwd(), sets);
  console.log(banner("synthetic") + `, lexicon ${report.lexicon}`);
  for (const [name, set] of Object.entries(report.sets as Record<string, { systems: Record<string, ReturnType<typeof evaluateSystem>> }>)) {
    for (const [system, result] of Object.entries(set.systems)) {
      const d = result.data;
      console.log(`[${result.provenance}] ${name}/${system}: acc ${(d.accuracy * 100).toFixed(1)}% wrong-auto ${(d.wrongAutoRate * 100).toFixed(1)}% ECE ${d.calibration.ece?.toFixed(3) ?? "n/a"} hi-conf wrong ${d.highConfidenceErrors.wrong}/${d.highConfidenceErrors.above} p95 ${d.performance ? d.performance.latency.p95Ms.toFixed(3) + "ms" : "n/a"}`);
    }
  }
  const outPath = option("--out");
  if (outPath) { writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n"); console.log(`report ${outPath}`); }
}

if (process.argv[1] && /synth-eval\.(mjs|ts)$/.test(process.argv[1]) && !process.env.VITEST) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(`error: ${(error as Error).message}`); process.exit(2); }
}
