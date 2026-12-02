// Agent 6 independent OCR acceptance harness (docs/qa/ocr/ACCEPTANCE_MATRIX.md).
//
// Not part of the default `npx vitest run`: files are named *.accept.ts(x), which the app's
// vite.config.ts `include` does not match, so a known defect here never turns the general suite red.
// Run explicitly:
//   cd clients/universal && npx vitest run --config test/ocr-acceptance/vitest.config.ts --maxWorkers=2
// or the wrapper docs/qa/ocr/scripts/run-acceptance.sh, which runs it against a `git archive` export.
//
// A missing prerequisite (browser, Swift compiler, app binary) is a FAILED test whose message
// starts with "BLOCKED:", never a silent skip: a green run must mean the checks really ran.
import base from "../../vite.config";

const config = base as unknown as { test: Record<string, unknown> } & Record<string, unknown>;

export default {
  ...config,
  test: {
    ...config.test,
    include: ["test/ocr-acceptance/**/*.accept.{ts,tsx}"],
    testTimeout: 120_000,
    hookTimeout: 900_000,
    maxWorkers: 2,
  },
};
