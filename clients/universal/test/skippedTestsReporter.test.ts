// The end-of-run list of skipped tests, and BILLIE_REQUIRE_REAL_OCR=1 (PWA-117).
import { describe, expect, it } from "vitest";
import { OPT_IN, summarizeSkips } from "./skippedTestsReporter";
import { existsSync } from "node:fs";
import { join } from "node:path";

const models = { file: "test/ocrOnnx/realModel.test.ts", skipped: ["PP-OCRv6 small on the real models (SKIPPED: no verified models) > reads a receipt", "… > reads a statement"] };
const optIn = { file: "test/ocr/onnxBrowser.real.test.ts", skipped: ["PP-OCRv6 in real browsers (opt-in) > webkit > reads a synthetic receipt"] };
const shared = { file: "../../packages/finance-core/test/docintel/safety/bench.test.ts", skipped: ["H2 evaluation on known data > scores"] };
const elsewhere = { file: "test/somethingElse.test.ts", skipped: ["a test someone skipped"] };

describe("skipped tests summary", () => {
  it("prints nothing and passes when nothing was skipped", () => {
    expect(summarizeSkips([{ file: "test/a.test.ts", skipped: [] }], { BILLIE_REQUIRE_REAL_OCR: "1" })).toEqual({ lines: [], failed: false });
  });

  it("names every file with its count and reason, and does not fail an ordinary run", () => {
    const summary = summarizeSkips([optIn, models, shared, { file: "test/b.test.ts", skipped: [] }], {});
    expect(summary.failed).toBe(false);
    expect(summary.lines).toEqual([
      " Skipped (not run, so not passed): 4 tests in 3 files",
      "   ../../packages/finance-core/test/docintel/safety/bench.test.ts: 1 (opt-in, H2_BENCH is not set)",
      "   test/ocr/onnxBrowser.real.test.ts: 1 (opt-in, BILLIE_OCR_REAL_ONNX_BROWSER is not set)",
      "   test/ocrOnnx/realModel.test.ts: 2 (first: PP-OCRv6 small on the real models (SKIPPED: no verified models) > reads a receipt)",
    ]);
  });

  it("BILLIE_REQUIRE_REAL_OCR=1 fails on a skipped real-engine test, but not on a suite nobody opted into", () => {
    expect(summarizeSkips([optIn, shared], { BILLIE_REQUIRE_REAL_OCR: "1" }).failed).toBe(false);
    const summary = summarizeSkips([optIn, models], { BILLIE_REQUIRE_REAL_OCR: "1" });
    expect(summary.failed).toBe(true);
    expect(summary.lines.at(-2)).toContain("test/ocrOnnx/realModel.test.ts: 2 (REQUIRED first: ");
    expect(summary.lines.at(-1)).toBe(" BILLIE_REQUIRE_REAL_OCR=1: 2 real-engine tests were skipped, so this run FAILS.");
  });

  it("an opt-in suite whose flag is set must run too, and a skip outside the OCR suites is listed but never required", () => {
    const env = { BILLIE_REQUIRE_REAL_OCR: "1", BILLIE_OCR_REAL_ONNX_BROWSER: "1" };
    expect(summarizeSkips([optIn], env)).toMatchObject({ failed: true });
    expect(summarizeSkips([elsewhere], env)).toEqual({ lines: [" Skipped (not run, so not passed): 1 test in 1 file", "   test/somethingElse.test.ts: 1 (first: a test someone skipped)"], failed: false });
  });

  it("every opt-in suite it knows still exists", () => {
    for (const path of Object.keys(OPT_IN)) expect(existsSync(join(__dirname, path.startsWith("packages/") ? "../../.." : "..", path)), path).toBe(true);
  });
});
