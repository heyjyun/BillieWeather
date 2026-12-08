// Benchmark runner. Bundled and run by run.sh:
//   tools/nlp-bench/run.sh [--set dev|validation|heldout|regional-dev|regional-heldout] [--system baseline|baseline-region|v2|l4|all] [--l4-answer-rate 0.6] [--l4-error-rate 0.1] [--json out.json] [--errors]
// It classifies every case of a corpus with each system and prints the figures defined in metrics.ts.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Categorizer } from "../../packages/finance-core/src/categorizer";
import { inferKind } from "../../packages/finance-core/src/ledger/domain";
import { merchantIdentity } from "../../packages/finance-core/src/receipt/merchant";
import { calibration, coverageCurve, merchantOutcome, outcome, summarize, type BenchCase, type Prediction } from "./metrics";
import { detectLanguage } from "../../packages/finance-core/src/nlp";
import { systems as extraSystems } from "./systems";
import { l4Metrics, type L4Trace } from "./l4sim";

export type System = { name: string; describe: string; classify: (item: BenchCase) => Prediction; /** MOCKED L4 systems only: what the escalation policy and the mock did for a case (l4sim.ts). */ l4?: (item: BenchCase) => L4Trace };

const legacy = (region: (item: BenchCase) => string | null): System["classify"] => {
  const byRegion = new Map<string | null, Categorizer>();
  return (item) => {
    const code = region(item);
    const categorizer = byRegion.get(code) ?? byRegion.set(code, new Categorizer([], { region: code, nlp: false })).get(code)!;
    const result = categorizer.explain(item.description, item.amountMinor, item.accountType as never);
    const identity = merchantIdentity(item.description);
    return {
      key: result.key,
      merchantNames: identity.known && identity.key ? [identity.key] : [],
      kind: inferKind({ amountMinor: item.amountMinor, accountType: item.accountType as never, description: item.description }),
    };
  };
};

const SYSTEMS: System[] = [
  { name: "baseline", describe: "finance-core Categorizer as on main, no statement region", classify: legacy(() => null) },
  { name: "baseline-region", describe: "same, with the statement region a person could choose (CN for Chinese text, US otherwise)", classify: legacy((item) => (item.lang === "en" ? "US" : "CN")) },
  ...extraSystems,
];

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const root = process.env.NLP_BENCH_ROOT ?? process.cwd();
const set = option("--set", "dev");
const wanted = option("--system", "all");
// Regional sets (regional-dev, regional-heldout) live in corpus/regional/. regional-heldout is sealed: engine and lexicon
// editors never read it, and error-level output is refused for it (aggregate figures only).
const regionalSet = set.startsWith("regional-");
if (set === "regional-heldout" && (args.includes("--errors") || args.includes("--merchants") || args.includes("--missed"))) throw new Error("regional-heldout is sealed: aggregate figures only (no --errors, --merchants, --missed)");
const file = join(root, "tools/nlp-bench/corpus", regionalSet ? "regional" : "", `${set}.jsonl`);
if (!existsSync(file)) throw new Error(`no corpus ${file}`);
const cases: (BenchCase & { region?: string })[] = readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));

const KNOWN_LANGUAGES = new Set(["en", "latin", "zh", "zh-Hans", "zh-Hant", "ja", "ko", "cyrillic", "arabic", "und"]);
const languageOf = (item: BenchCase) => { const label = item.language ?? detectLanguage(item.description).language; return KNOWN_LANGUAGES.has(label) ? label : "other"; };

const percent = (value: number | null) => (value === null ? "   n/a" : `${(value * 100).toFixed(1).padStart(5)}%`);
const report: Record<string, unknown> = { set, cases: cases.length, systems: {} };

for (const system of SYSTEMS.filter((entry) => wanted === "all" || entry.name === wanted || (wanted === "l4" && !!entry.l4))) {
  const pairs = cases.map((item) => ({ item, prediction: system.classify(item) }));
  const summary = summarize(pairs);
  // Timing: whole corpus, repeated; the first pass above warmed every cache.
  const rounds = Number(option("--rounds", "20"));
  const started = performance.now();
  for (let round = 0; round < rounds; round++) for (const item of cases) system.classify(item);
  const elapsed = performance.now() - started;
  const perCaseMicros = (elapsed * 1000) / (rounds * cases.length);
  const tags = [...new Set(cases.flatMap((item) => item.tags))].sort();
  const perTag = Object.fromEntries(tags.map((tag) => {
    const part = summarize(pairs.filter(({ item }) => item.tags.includes(tag)));
    return [tag, { cases: part.cases, accuracy: part.accuracy, errorRate: part.errorRate, recall: part.recall }];
  }));
  // Opt-in (--by-language) so the default report and JSON stay byte for byte as before. Uses the case's own
  // `language` label when it has one, otherwise the engine's detector (ADR-007); unknown labels count as "other".
  const perLanguage = args.includes("--by-language") ? Object.fromEntries([...new Set(cases.map(languageOf))].sort().map((language) => {
    const part = summarize(pairs.filter(({ item }) => languageOf(item) === language));
    return [language, { cases: part.cases, accuracy: part.accuracy, errorRate: part.errorRate, recall: part.recall, coverage: part.coverage }];
  })) : null;
  // Regional sets carry a `region` per case; report accuracy, wrong-auto (error rate) and abstention per region.
  const regions = [...new Set(cases.map((item) => item.region).filter((region): region is string => !!region))];
  const perRegion = Object.fromEntries(regions.map((region) => {
    const part = summarize(pairs.filter(({ item }) => (item as { region?: string }).region === region));
    return [region, { cases: part.cases, accuracy: part.accuracy, wrongAuto: part.errorRate, abstention: 1 - part.coverage, recall: part.recall, precision: part.precision }];
  }));
  const reliability = calibration(pairs);
  (report.systems as Record<string, unknown>)[system.name] = { describe: system.describe, summary, perTag, ...(perLanguage ? { perLanguage } : {}), ...(regions.length ? { perRegion } : {}), calibration: reliability, coverage: reliability ? coverageCurve(pairs) : null, perCaseMicros, casesPerSecond: 1e6 / perCaseMicros };

  console.log(`\n== ${system.name} on ${set} (${cases.length} cases) — ${system.describe}`);
  console.log(`accuracy ${percent(summary.accuracy)}   precision ${percent(summary.precision)}   recall ${percent(summary.recall)}   exact ${percent(summary.exact)}   top3 ${percent(summary.top3)}`);
  console.log(`error rate ${percent(summary.errorRate)}   coverage ${percent(summary.coverage)}   unknown detected ${percent(summary.unknownDetection)}   false positive on unknown ${percent(summary.falsePositiveOnUnknown)}`);
  console.log(`macro F1 ${percent(summary.macroF1)}   weighted F1 ${percent(summary.weightedF1)}   kind ${percent(summary.kindAccuracy)}   merchant ${percent(summary.merchant.accuracy)} (wrong ${summary.merchant.wrong}, false on none ${summary.merchant.falseOnNone})`);
  console.log(`outcomes ${JSON.stringify(summary.outcomes)}   ${perCaseMicros.toFixed(1)} µs/case (${Math.round(1e6 / perCaseMicros)} cases/s)`);
  console.log("root            n   prec    rec     f1");
  for (const [name, row] of Object.entries(summary.perRoot)) console.log(`${name.padEnd(14)} ${String(row.support).padStart(3)} ${percent(row.precision)} ${percent(row.recall)} ${percent(row.f1)}`);
  console.log("tag             n    acc    err");
  for (const [tag, row] of Object.entries(perTag)) console.log(`${tag.padEnd(14)} ${String(row.cases).padStart(3)} ${percent(row.accuracy)} ${percent(row.errorRate)}`);
  if (perLanguage) {
    console.log("language        n    acc    err    rec    cov");
    for (const [language, row] of Object.entries(perLanguage)) console.log(`${language.padEnd(14)} ${String(row.cases).padStart(3)} ${percent(row.accuracy)} ${percent(row.errorRate)} ${percent(row.recall)} ${percent(row.coverage)}`);
  }
  if (regions.length) {
    console.log("region          n    acc  wrong-auto  abstain");
    for (const [region, row] of Object.entries(perRegion)) console.log(`${region.padEnd(14)} ${String(row.cases).padStart(3)} ${percent(row.accuracy)} ${percent(row.wrongAuto)}  ${percent(row.abstention)}`);
  }
  if (system.l4) {
    const rows = pairs.map(({ item, prediction }) => ({ item, trace: system.l4!(item), final: prediction }));
    const l4 = l4Metrics(rows);
    const l4ByLanguage = args.includes("--by-language") ? Object.fromEntries([...new Set(cases.map(languageOf))].sort().map((language) => [language, l4Metrics(rows.filter(({ item }) => languageOf(item) === language))])) : null;
    (report.systems as Record<string, { l4?: unknown }>)[system.name].l4 = { metrics: l4, ...(l4ByLanguage ? { byLanguage: l4ByLanguage } : {}) };
    const line = (name: string, m: typeof l4) => `${name.padEnd(14)} ${String(m.cases).padStart(3)} sent ${String(m.escalated).padStart(3)} (${percent(m.escalationRate)})  proposals ${String(m.proposals).padStart(3)}  recovered ${String(m.recovered).padStart(3)} (${percent(m.abstentionReduction.ofAll)} of all, ${percent(m.abstentionReduction.ofGold)} of gold)  wrong ${String(m.wrongProposals).padStart(3)} (${percent(m.wrongProposalRisk.ofAll)} of all, ${percent(m.wrongProposalRisk.ofEscalated)} of sent)  violations ${m.neverEscalateViolations}`;
    console.log(`L4 (MOCKED model): ${line("all", l4)}`);
    console.log(`  rejections ${JSON.stringify(l4.rejections)}   distinct sent ${l4.distinctSent} in ${l4.requests} request(s) of at most 150`);
    console.log("  reason                            sent   rate  accepted rejected right wrong");
    for (const [reason, row] of Object.entries(l4.byReason)) console.log(`  ${reason.padEnd(30)} ${String(row.cases).padStart(6)} ${percent(row.rate)} ${String(row.accepted).padStart(8)} ${String(row.rejected).padStart(8)} ${String(row.right).padStart(5)} ${String(row.wrong).padStart(5)}`);
    if (l4ByLanguage) for (const [language, m] of Object.entries(l4ByLanguage)) console.log(`  ${line(language, m)}`);
  }
  if (reliability) {
    console.log(`calibration (ECE ${percent(reliability.ece)}): ` + reliability.bins.map((bin) => `[${bin.from}-${bin.to}) n=${bin.count} conf ${percent(bin.meanConfidence)} right ${percent(bin.precision)}`).join("  "));
  }
  if (args.includes("--merchants")) {
    for (const { item, prediction } of pairs) {
      const result = merchantOutcome(item, prediction);
      if (result === "wrong" || result === "false_merchant" || result === "miss") console.log(`  ${result.padEnd(14)} ${item.id} ${JSON.stringify(item.description.slice(0, 60))} -> ${JSON.stringify(prediction.merchantNames)} (want ${item.expect.merchant})`);
    }
  }
  if (args.includes("--errors")) {
    for (const { item, prediction } of pairs) {
      const result = outcome(item, prediction);
      if (result === "wrong" || result === "false_positive" || (args.includes("--missed") && result === "missed")) {
        console.log(`  ${result.padEnd(14)} ${item.id} ${JSON.stringify(item.description.slice(0, 70))} -> ${prediction.key} (want ${item.expect.key})`);
      }
    }
  }
}

if (args.includes("--json")) writeFileSync(option("--json", "bench.json"), JSON.stringify(report, null, 2) + "\n");
