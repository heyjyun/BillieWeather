// Shared helpers for the real-engine OCR tests: ground truth, scoring, and the import pipeline
// driven by a real engine's output. Synthetic fixtures only (test/ocr-fixtures/generate.py).
import { afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Categorizer, commitPlan, createOcrDraft, decisionFor, reviseDraft, type ImportContext, type ImportDraft, type OcrEngine, type OcrImage, type OcrResult } from "@billie/finance-core";
import { CURRENCIES } from "@billie/shared-types";

export const FIXTURES = join(__dirname, "../ocr-fixtures");

/** beforeAll budget for buildVisionCli: compiling (up to 170 s), another worker's preparation (up to 300 s), then this one's (up to 300 s). */
export const VISION_SETUP_TIMEOUT = 800_000;

/**
 * Compiles the exact Swift source the app links (src-tauri/ocr-apple) into a CLI and prepares Apple
 * Vision's text models once, the way the app does (src-tauri/src/ocr/preparation.rs).
 *
 * The first recognition by an executable makes macOS compile the models for the Neural Engine
 * (ANECompilerService, over XPC) and cache them in ~/Library/Caches/<executable name>/com.apple.e5rt.e5bundlecache,
 * per OS build. Measured on Darwin 27.2: 62-93 s cold alone, 226 s cold inside a test run, 0.7 s warm. A
 * process killed mid-compile throws the work away and leaves a *.tmp.* bundle, so the 25 s per-call limits
 * on a cold cache failed on every run, forever. The name stays "billie-vision-cli" so every temporary build
 * shares one cache, and one worker prepares at a time so the others find it warm instead of compiling again.
 */
/**
 * A temporary directory removed when this test worker exits (pass or fail). The real-engine suites run
 * nightly; before this helper every run left its directories behind (1,404 under $TMPDIR by 2026-12-06).
 */
const scratchDirs: string[] = [];
// Registered while the importing test file is collected, so it runs after that file's tests. (A
// process "exit" hook does not fire: Vitest tears its workers down.)
afterAll(() => { for (const item of scratchDirs.splice(0)) rmSync(item, { recursive: true, force: true }); });
export function scratchDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratchDirs.push(dir);
  return dir;
}

export function buildVisionCli(): string {
  const swift = join(__dirname, "../../src-tauri/ocr-apple");
  const cli = join(scratchDir("billie-vision-"), "billie-vision-cli");
  execFileSync("xcrun", ["swiftc", "-O", join(swift, "BillieVisionOCR.swift"), join(swift, "cli/main.swift"), "-o", cli], {
    stdio: "pipe", timeout: 170_000, killSignal: "SIGKILL",
  });
  withLock(join(tmpdir(), "billie-vision-prepare.lock"), () => {
    const prepared = JSON.parse(execFileSync(cli, ["en-US,zh-Hans,zh-Hant", join(FIXTURES, "zh-cn.png")], {
      encoding: "utf8", timeout: 300_000, killSignal: "SIGKILL",
    })) as { errors?: unknown[] };
    if (prepared.errors?.length) throw new Error(`Apple Vision could not prepare its models: ${JSON.stringify(prepared.errors)}`);
  });
  return cli;
}

/** A lock shared by test workers (separate processes); a lock left by a killed worker expires. */
function withLock(path: string, work: () => void): void {
  const expires = 15 * 60_000;
  for (;;) {
    try {
      mkdirSync(path);
      break;
    } catch {
      try {
        if (Date.now() - statSync(path).mtimeMs > expires) rmSync(path, { recursive: true, force: true });
      } catch { /* released meanwhile */ }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
  }
  try {
    work();
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}

export interface TruthRow { date: string; description: string; amountMinor: number; balanceMinor: number }
export interface Truth { currency: string; opening: number; rows: TruthRow[]; pages?: string[]; variant?: string }
export const TRUTH = JSON.parse(readFileSync(join(FIXTURES, "truth.json"), "utf8")) as Record<string, Truth>;

export const IMAGE_CASES = ["us-debit-credit.png", "us-signed-amount.jpg", "zh-cn.png", "zh-tw.png", "us-blurred.png", "us-rotated-90.png", "us-skew-3.png", "ambiguous-columns.png", "multipage"] as const;

export function imagesFor(name: string): OcrImage[] {
  const files = TRUTH[name].pages ?? [name];
  return files.map((file, index) => ({ page: index + 1, bytes: new Uint8Array(readFileSync(join(FIXTURES, file))), kind: file.endsWith(".jpg") ? "jpeg" : "png" }));
}

export function context(engine: OcrEngine, currency: string): ImportContext {
  return {
    categorizer: new Categorizer([]), customCategories: [], templates: [], existing: [], existingFileHashes: new Set(), deviceCurrency: currency,
    storableCurrencies: CURRENCIES, today: "2026-12-31", ocr: engine,
  };
}

export function fixedEngine(result: OcrResult): OcrEngine {
  return { info: { id: result.engine.id, location: "device", languages: result.languages }, recognize: async () => result };
}

export interface Score {
  fixture: string;
  truthRows: number;
  extractedRows: number;
  /** Truth rows found with the right date and amount (any status). */
  correctRows: number;
  /** Truth rows marked ready without review. */
  readyRows: number;
  /** Rows marked ready whose date, amount or direction is wrong. MUST be 0. */
  wrongButReady: number;
  needsReview: number;
  rejected: number;
  descriptionExact: number;
  reviewRate: number;
  committable: boolean;
}

/** Scores a draft against ground truth by matching each truth row to the extracted row with the same date and amount. */
export function score(fixture: string, draft: ImportDraft): Score {
  const truth = TRUTH[fixture];
  const used = new Set<string>();
  let correctRows = 0;
  let descriptionExact = 0;
  for (const expected of truth.rows) {
    const match = draft.rows.find((row) => !used.has(row.id) && row.transactionDate === expected.date && row.amountMinor === expected.amountMinor);
    if (!match) continue;
    used.add(match.id);
    correctRows += 1;
    if (match.originalDescription === expected.description) descriptionExact += 1;
  }
  const truthKeys = new Set(truth.rows.map((row) => `${row.date}|${row.amountMinor}`));
  const ready = draft.rows.filter((row) => decisionFor(draft, row) === "include" && row.status === "valid");
  const wrongButReady = ready.filter((row) => !truthKeys.has(`${row.transactionDate}|${row.amountMinor}`)).length;
  return {
    fixture, truthRows: truth.rows.length, extractedRows: draft.rows.length, correctRows,
    readyRows: ready.filter((row) => truthKeys.has(`${row.transactionDate}|${row.amountMinor}`)).length, wrongButReady,
    needsReview: draft.rows.filter((row) => row.status === "needs_review").length, rejected: draft.rows.filter((row) => row.status === "rejected").length,
    descriptionExact, reviewRate: draft.rows.length === 0 ? 1 : draft.rows.filter((row) => row.status !== "valid").length / draft.rows.length,
    committable: commitPlan(draft, { deviceCurrency: truth.currency, storableCurrencies: CURRENCIES }).ok,
  };
}

/** The Chinese script a person would pick for each fixture when the engine asks. */
const SCRIPT: Record<string, "zh-Hans" | "zh-Hant"> = { "zh-cn.png": "zh-Hans", "zh-tw.png": "zh-Hant" };

export async function draftFor(fixture: string, result: OcrResult): Promise<ImportDraft> {
  const truth = TRUTH[fixture];
  const images = imagesFor(fixture);
  const ctx = context(fixedEngine(result), truth.currency);
  const draft = await createOcrDraft({ bytes: images[0].bytes, filename: fixture, format: images.length > 1 ? "pdf_scanned" : "image", images }, ctx);
  return draft.needs.includes("ocrScript") ? reviseDraft(draft, { conventions: { ocrScript: SCRIPT[fixture] ?? "zh-Hans" } }, ctx) : draft;
}

export function table(scores: readonly Score[]): string {
  const head = "fixture | truth | extracted | correct date+amount | ready (verified) | WRONG but ready | review | rejected | desc exact | review rate";
  return [head, ...scores.map((s) => [s.fixture, s.truthRows, s.extractedRows, s.correctRows, s.readyRows, s.wrongButReady, s.needsReview, s.rejected, s.descriptionExact, `${Math.round(s.reviewRate * 100)}%`].join(" | "))].join("\n");
}
