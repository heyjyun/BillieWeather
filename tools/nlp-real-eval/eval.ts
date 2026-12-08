// Real-data evaluation runner (local only, no network, no external AI). See tools/nlp-real-eval/REAL-DATA.md.
//   tools/nlp-real-eval/run.sh --input ~/.billieweather-eval/statements.csv --mapping billie-sqlite [--set dev|validation | --held-out]
// Input and per-row output live outside the repository; stdout and the report file hold aggregates only.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Categorizer } from "../../packages/finance-core/src/categorizer";
import { inferKind } from "../../packages/finance-core/src/ledger/domain";
import { merchantIdentity } from "../../packages/finance-core/src/receipt/merchant";
import * as nlp from "../../packages/finance-core/src/nlp";
import { outcome, type BenchCase, type Prediction } from "../nlp-bench/metrics";
import { systems as engineSystems } from "../nlp-bench/systems";
import { PRESETS, readRows, TRUTH_SOURCES, type ColumnMapping, type EvalRow } from "./adapters";
import { assertInputAllowed, assertPrivateOutputDir } from "./guard";
import { toCsv } from "./csv";
import { benchCase, breakdown, coverageReport, DEFAULT_MIN_CELL, metrics, type Entry } from "./score";
import type { Split } from "./split";

export interface EvalOptions {
  input: string;
  repoRoot: string;
  outDir: string;
  mapping: ColumnMapping;
  set: Split;
  /** Must be true to evaluate the held-out split. */
  heldOut: boolean;
  synthetic: boolean;
  truthSources?: readonly string[];
  categoryMap?: Record<string, string>;
  minCell?: number;
  writeRows?: boolean;
  systems?: string;
  now?: Date;
}

type Classify = (item: BenchCase) => Prediction;
// The shipped categorizer with the engine switched off, as tools/nlp-bench/run.ts builds its baseline.
const legacy: Classify = (() => {
  const categorizer = new Categorizer([], { region: null, nlp: false });
  return (item) => {
    const result = categorizer.explain(item.description, item.amountMinor, item.accountType as never);
    const identity = merchantIdentity(item.description);
    return { key: result.key, merchantNames: identity.known && identity.key ? [identity.key] : [], kind: inferKind({ amountMinor: item.amountMinor, accountType: item.accountType as never, description: item.description }) };
  };
})();
// Systems whose model is MOCKED (tools/nlp-bench l4System, describe starts with "MOCKED:") never run on a default or
// "all" evaluation: their figures are mocked-model results and must not appear beside real or synthetic ones in the same
// report. Name one explicitly (--system v2+l4-oracle) to run it alone.
export const SYSTEMS: { name: string; classify: Classify; mocked: boolean }[] = [
  { name: "baseline", classify: legacy, mocked: false },
  ...engineSystems.map(({ name, classify, describe }) => ({ name, classify, mocked: describe.startsWith("MOCKED:") })),
];

/** Language label as the engine exposes it: the finer `language` when present, else the coarse `lang`. Read generically. */
export function languageOf(text: string): string {
  const detected = (nlp as unknown as { detectLanguage?: (value: string) => Record<string, unknown> }).detectLanguage?.(text) ?? {};
  return String(detected.language ?? detected.lang ?? "und");
}

function merchantTypeOf(row: EvalRow): string {
  const result = nlp.sharedNlp().classify({ description: row.text, amountMinor: row.amountMinor, accountType: row.accountType as never });
  if (result.merchant?.known) return result.processor ? "known-via-processor" : "known-merchant";
  if (result.decided) return "no-merchant-decided";
  return "unresolved";
}

const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const git = (root: string) => { try { return execFileSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(); } catch { return "unknown"; } };

export function runEval(options: EvalOptions) {
  const { repoRoot } = options;
  if (options.set === "held-out" && !options.heldOut) throw new Error("the held-out split is sealed: pass --held-out explicitly (and run it once, after tuning on dev and validation)");
  assertInputAllowed(options.input, repoRoot, options.synthetic);
  assertPrivateOutputDir(options.outDir, repoRoot);

  const raw = readFileSync(options.input);
  const parsed = readRows(raw.toString("utf8"), { mapping: options.mapping, truthSources: options.truthSources, categoryMap: options.categoryMap });
  if (parsed.missingColumns.length) throw new Error(`input is missing mapped columns: ${parsed.missingColumns.join(", ")}`);
  const selected = parsed.rows.filter((row) => row.split === options.set);
  const thresholds = { apply: nlp.APPLY_THRESHOLD, suggest: nlp.SUGGEST_THRESHOLD };
  const minCell = options.minCell ?? DEFAULT_MIN_CELL;

  const report: Record<string, unknown> = {
    kind: "real-data-evaluation", synthetic: options.synthetic, set: options.set, lexicon: nlp.LEXICON_VERSION, commit: git(repoRoot), thresholds,
    truthSources: options.truthSources ?? TRUTH_SOURCES, minCell, skippedRows: parsed.skipped,
    splitSizes: Object.fromEntries((["dev", "validation", "held-out"] as const).map((split) => [split, parsed.rows.filter((row) => row.split === split).length])),
    unlabeledCoverage: coverageReport(selected), allSplitsCoverage: coverageReport(parsed.rows), systems: {},
  };
  const rowLog: Record<string, Record<string, string | number | null>> = {};
  for (const system of SYSTEMS.filter(({ name, mocked }) => options.systems === name || (!mocked && (!options.systems || options.systems === "all")))) {
    const entries: Entry[] = selected.map((row) => {
      const item = benchCase({ ...row, labelKey: row.labelKey ?? "other" });
      const prediction = system.classify(item);
      return { row, prediction, language: languageOf(row.text), merchantType: merchantTypeOf(row), kindGuess: row.kind ?? inferKind({ amountMinor: row.amountMinor, accountType: row.accountType as never, description: row.text }) };
    });
    (report.systems as Record<string, unknown>)[system.name] = {
      overall: metrics(entries, thresholds),
      byLanguage: breakdown(entries, (entry) => entry.language, thresholds, minCell),
      byInstitution: breakdown(entries, (entry) => entry.row.institution, thresholds, minCell),
      byFormat: breakdown(entries, (entry) => entry.row.format, thresholds, minCell),
      byKind: breakdown(entries, (entry) => entry.kindGuess, thresholds, minCell),
      byMerchantType: breakdown(entries, (entry) => entry.merchantType, thresholds, minCell),
    };
    if (options.writeRows) for (const { row, prediction } of entries) {
      const slot = (rowLog[row.row] ??= { row: row.row, split: row.split, text: row.tagged, institution: row.institution, format: row.format, amountMinor: row.amountMinor, currency: row.currency, labelStatus: row.labelStatus, labelSource: row.labelSource, label: row.labelKey });
      slot[`${system.name}_key`] = prediction.key;
      slot[`${system.name}_confidence`] = prediction.confidence ?? null;
      slot[`${system.name}_outcome`] = row.labelStatus === "truth" ? outcome(benchCase(row), prediction) : null;
    }
  }

  const stamp = (options.now ?? new Date()).toISOString().replace(/[:.]/g, "-");
  mkdirSync(join(options.outDir, "reports"), { recursive: true });
  const reportPath = join(options.outDir, "reports", `${stamp}-${options.set}.json`);
  const logPath = join(options.outDir, "runs.jsonl");
  const previous = existsSync(logPath) ? readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  const heldOutRuns = previous.filter((entry) => entry.set === "held-out").length;
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  // The run log: which input (hash only), which lexicon, which commit, which split. Held-out runs are counted.
  appendFileSync(logPath, JSON.stringify({ at: stamp, set: options.set, lexicon: nlp.LEXICON_VERSION, commit: report.commit, inputSha256: sha(raw), rows: selected.length, labelled: (report.unlabeledCoverage as { groundTruth: number }).groundTruth, synthetic: options.synthetic }) + "\n");
  let rowsPath: string | null = null;
  if (options.writeRows && Object.keys(rowLog).length) {
    mkdirSync(join(options.outDir, "rows"), { recursive: true });
    rowsPath = join(options.outDir, "rows", `${stamp}-${options.set}.csv`);
    const records = Object.values(rowLog);
    const columns = Object.keys(records.reduce((all, record) => Object.assign(all, record), {}));
    writeFileSync(rowsPath, toCsv([columns, ...records.map((record) => columns.map((column) => record[column] ?? null))]), { mode: 0o600 });
  }
  return { report, reportPath, rowsPath, heldOutRuns: options.set === "held-out" ? heldOutRuns + 1 : heldOutRuns };
}

const percent = (value: number | null) => (value === null ? "   n/a" : `${(value * 100).toFixed(1).padStart(5)}%`);

function main(args: string[]) {
  const option = (name: string, fallback?: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  const flag = (name: string) => args.includes(name);
  const repoRoot = process.env.NLP_BENCH_ROOT ?? process.cwd();
  const input = option("--input");
  if (!input) throw new Error("usage: run.sh --input <csv outside the repo> [--mapping billie-sqlite|billie-export|generic|<file.json>] [--out ~/.billieweather-eval/out] [--set dev|validation] [--held-out] [--rows] [--synthetic]");
  const mappingName = option("--mapping", "generic")!;
  const mapping: ColumnMapping = PRESETS[mappingName] ?? JSON.parse(readFileSync(resolve(mappingName), "utf8"));
  if (option("--default-source")) mapping.defaults = { ...mapping.defaults, categorySource: option("--default-source") };
  if (option("--institution")) mapping.defaults = { ...mapping.defaults, institution: option("--institution") };
  if (option("--format")) mapping.defaults = { ...mapping.defaults, format: option("--format") };
  const heldOut = flag("--held-out");
  const set = (heldOut ? "held-out" : option("--set", "dev")) as Split;
  if (!["dev", "validation", "held-out"].includes(set)) throw new Error(`unknown --set ${set}`);
  const result = runEval({
    input: resolve(input), repoRoot, outDir: resolve((option("--out", join(homedir(), ".billieweather-eval", "out")) as string).replace(/^~(?=$|\/)/, homedir())), mapping, set, heldOut,
    synthetic: flag("--synthetic"), truthSources: option("--truth-sources")?.split(","), categoryMap: option("--category-map") ? JSON.parse(readFileSync(resolve(option("--category-map")!), "utf8")) : undefined,
    minCell: option("--min-cell") ? Number(option("--min-cell")) : undefined, writeRows: flag("--rows"), systems: option("--system"),
  });
  const { report } = result;
  const cov = report.unlabeledCoverage as ReturnType<typeof coverageReport>;
  console.log(`${report.synthetic ? "SYNTHETIC DATA. " : ""}Real-data evaluation, set ${report.set}, lexicon ${report.lexicon}, commit ${report.commit}`);
  console.log(`rows in set ${cov.rows}: ground truth ${cov.groundTruth}, user label not in default taxonomy ${cov.userLabelledButUnmapped}, unlabeled coverage ${cov.unlabeled} (sources ${JSON.stringify(cov.bySource)})`);
  if (set === "held-out") console.log(`held-out run number ${result.heldOutRuns} in this output directory (logged)`);
  for (const [name, value] of Object.entries(report.systems as Record<string, { overall: ReturnType<typeof metrics> }>)) {
    const m = value.overall;
    console.log(`\n== ${name}: labelled ${m.labelled}`);
    console.log(`accuracy ${percent(m.accuracy)}  precision ${percent(m.precision)}  recall ${percent(m.recall)}  wrong-auto ${percent(m.wrongAutoRate)} (of filed ${percent(m.wrongOfFiled)})  abstention ${percent(m.abstention)}`);
    console.log(`parent ${percent(m.parentAccuracy)}  sub ${percent(m.subcategoryAccuracy)}  kind ${percent(m.kindAccuracy)} (n ${m.kindLabelled})  merchant resolved ${percent(m.merchantResolution)}  high-confidence wrong ${m.highConfidence.wrong}/${m.highConfidence.filed}`);
    console.log(`reporting impact: ${m.reportingImpact.rows} rows (${percent(m.reportingImpact.shareOfRows)}), ${percent(m.reportingImpact.shareOfAbsolute)} of absolute amount`);
  }
  console.log(`\nreport ${result.reportPath}${result.rowsPath ? `\nrow-level ${result.rowsPath}` : ""}`);
}

if (process.argv[1] && /eval\.(mjs|ts)$/.test(process.argv[1]) && !process.env.VITEST) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(`error: ${(error as Error).message}`); process.exit(2); }
}
