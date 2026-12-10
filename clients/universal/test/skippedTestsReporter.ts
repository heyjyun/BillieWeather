// Names every skipped test at the end of a run (PWA-117). The real-engine OCR suites skip themselves when a
// model, a browser, a canvas or Apple Vision is missing, and the default reporter only counts that ("25 skipped"),
// so a run without the engines looked the same as a run with them. With BILLIE_REQUIRE_REAL_OCR=1 a skipped
// real-engine test fails the run. Listed in vite.config.ts after the default reporter; a --reporter given on the
// command line (ops/doctor.sh uses json) replaces both.
import type { Reporter, TestModule } from "vitest/node";

/** Suites that run only when their flag is set: skipping them is a choice, not a missing engine. */
export const OPT_IN: Record<string, string> = {
  "test/ocr/onnxBrowser.real.test.ts": "BILLIE_OCR_REAL_ONNX_BROWSER",
  "test/ocr/railsBrowser.real.test.ts": "BILLIE_TEST_RAILS_OCR_ORIGIN",
  "test/ocrOrchestrator/realEngines.real.test.ts": "BILLIE_OCR_REAL_ORCHESTRATOR",
  "packages/finance-core/test/docintel/fusion/realEngines.test.ts": "H5_REAL",
  "packages/finance-core/test/docintel/safety/bench.test.ts": "H2_BENCH",
};
const REAL_ENGINE = /(^|\/)(ocr[^/]*|railsOcr|docintel)\//;

export interface SkippedFile { file: string; skipped: string[] }
export interface SkipSummary { lines: string[]; failed: boolean }

export function summarizeSkips(files: SkippedFile[], env: Record<string, string | undefined>): SkipSummary {
  const withSkips = files.filter((entry) => entry.skipped.length > 0).sort((a, b) => a.file.localeCompare(b.file));
  if (withSkips.length === 0) return { lines: [], failed: false };
  const required = env.BILLIE_REQUIRE_REAL_OCR === "1";
  const total = withSkips.reduce((sum, entry) => sum + entry.skipped.length, 0);
  const lines = [` Skipped (not run, so not passed): ${total} ${total === 1 ? "test" : "tests"} in ${withSkips.length} ${withSkips.length === 1 ? "file" : "files"}`];
  let missing = 0;
  for (const { file, skipped } of withSkips) {
    const flag = Object.entries(OPT_IN).find(([path]) => file.endsWith(path))?.[1];
    const optedOut = flag !== undefined && !env[flag];
    const mustRun = required && REAL_ENGINE.test(file) && !optedOut;
    if (mustRun) missing += skipped.length;
    const why = optedOut ? `opt-in, ${flag} is not set` : `${mustRun ? "REQUIRED " : ""}first: ${skipped[0].slice(0, 160)}`;
    lines.push(`   ${file}: ${skipped.length} (${why})`);
  }
  if (missing > 0) lines.push(` BILLIE_REQUIRE_REAL_OCR=1: ${missing} real-engine ${missing === 1 ? "test was" : "tests were"} skipped, so this run FAILS.`);
  return { lines, failed: missing > 0 };
}

export default class SkippedTestsReporter implements Reporter {
  onTestRunEnd(modules: ReadonlyArray<TestModule>): void {
    const summary = summarizeSkips(modules.map((module) => ({ file: module.relativeModuleId, skipped: [...module.children.allTests("skipped")].map((test) => test.fullName) })), process.env);
    if (summary.lines.length > 0) console.log(`${summary.lines.join("\n")}\n`);
    // Vitest only ever raises the exit code, so this survives until the process ends.
    if (summary.failed) process.exitCode = 1;
  }
}
