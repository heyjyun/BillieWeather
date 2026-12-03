// Apple Vision: malformed inputs, decompression bombs and near-limit images must end with a clean
// contract error, inside the app's 18 s deadline, without unbounded memory.
// Matrix rows D-1, D-2, E-3, S-1, S-2, S-5.
//
// Two ways to reach the same Swift code (src-tauri/ocr-apple/BillieVisionOCR.swift):
// - BILLIE_QA_APP_BINARY set: the app's own worker mode (`<binary> --billie-vision-worker`, image on
//   stdin) — the product path, and the ONE executable every Vision run should use, because each new
//   executable name makes macOS compile the models again and stalls every Vision client meanwhile.
// - otherwise: the test CLI compiled from the same source (name "billie-vision-cli").
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blocked, buildVisionCli, malformedCorpus, measured, report, whitePng, writeTemp } from "./helpers";

/** src-tauri/src/ocr/vision_process.rs DEADLINE. */
const APP_DEADLINE_MS = 18_000;
const LANGS = "en-US,zh-Hans,zh-Hant";
const FIXTURES = join(__dirname, "../ocr-fixtures");
const BINARY = process.env.BILLIE_QA_APP_BINARY;

interface Outcome { ms: number; maxRssBytes: number | null; killed: boolean; status: number | null; result: { pages: unknown[]; errors: Array<{ code: string }> } | null }

describe(`Apple Vision limits (${BINARY ? "app worker mode" : "CLI built from src-tauri/ocr-apple"})`, () => {
  let cli = "";
  let cleanup = () => {};
  let dir = "";

  async function read(file: string, timeoutMs: number): Promise<Outcome> {
    const run = BINARY
      ? await measured(BINARY, ["--billie-vision-worker", LANGS, "1"], timeoutMs, file)
      : await measured(cli, [LANGS, file], timeoutMs);
    let result: Outcome["result"] = null;
    try { result = JSON.parse(run.stdout.trim().split("\n")[0]) as Outcome["result"]; } catch { /* no JSON: judged by status */ }
    return { ms: run.ms, maxRssBytes: run.maxRssBytes, killed: run.killed, status: run.status, result };
  }

  beforeAll(async () => {
    if (BINARY) {
      if (BINARY.includes(".app/")) blocked("refusing to run an app bundle's executable; use a cargo-built binary");
    } else {
      ({ cli, cleanup } = buildVisionCli());
    }
    dir = mkdtempSync(join(tmpdir(), "billie-qa-vision-input-"));
    // One read first, so a model compile (minutes when the system compiler is busy) is not billed to a case.
    const warm = await read(join(FIXTURES, "us-debit-credit.png"), 600_000);
    report(`vision first read before the cases: ${warm.ms} ms, killed ${warm.killed}`);
  }, 900_000);

  afterAll(() => {
    cleanup();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it.each(Object.entries(malformedCorpus()))("%s: refused cleanly in under 5 s, never read as text", async (name, bytes) => {
    const run = await read(writeTemp(dir, name, bytes), 30_000);
    report(`vision malformed ${name}: ${run.ms} ms, rss ${run.maxRssBytes}, status ${run.status}, codes ${JSON.stringify(run.result?.errors.map((error) => error.code))}`);
    expect(run.killed).toBe(false);
    expect(run.ms).toBeLessThan(5_000);
    if (run.result) {
      expect(run.status).toBe(0);
      expect(run.result.pages).toEqual([]);
      expect(["decode_failed", "too_large"]).toContain(run.result.errors[0]?.code);
    } else {
      // Worker mode refuses an empty input before recognition: exit 1, nothing on stdout.
      expect(BINARY && bytes.length === 0).toBeTruthy();
      expect(run.status).toBe(1);
    }
  }, 60_000);

  it("refuses a 100-megapixel PNG bomb (about 100 KB on disk) quickly and without decoding it", async () => {
    const run = await read(writeTemp(dir, "bomb-10000x10000.png", whitePng(10_000, 10_000)), 60_000);
    report(`vision bomb 100MP: ${run.ms} ms, rss ${run.maxRssBytes}`);
    expect(run.result?.errors[0]?.code).toBe("too_large");
    expect(run.ms).toBeLessThan(5_000);
    // Refused before the pixels are decoded: far below the 400 MB an RGBA decode would need.
    expect(run.maxRssBytes ?? 0).toBeLessThan(250 * 1024 * 1024);
  }, 120_000);

  it("refuses an image with one side over 16 384 px even when its area is small", async () => {
    const run = await read(writeTemp(dir, "strip-20000x100.png", whitePng(20_000, 100)), 60_000);
    report(`vision 20000x100 strip: ${run.ms} ms, codes ${JSON.stringify(run.result?.errors.map((error) => error.code))}`);
    expect(run.result?.errors[0]?.code).toBe("too_large");
  }, 120_000);

  it("an image just under the 50 MP policy limit finishes inside the app deadline with bounded memory", async () => {
    const run = await read(writeTemp(dir, "near-limit-7000x7000.png", whitePng(7_000, 7_000)), 120_000);
    report(`vision near-limit 49MP: ${run.ms} ms, rss ${run.maxRssBytes}, killed ${run.killed}, status ${run.status}`);
    expect(run.killed).toBe(false);
    expect(run.ms).toBeLessThan(APP_DEADLINE_MS);
    expect(run.maxRssBytes ?? Infinity).toBeLessThan(2 * 1024 * 1024 * 1024);
  }, 180_000);

  it("warm recognition of a statement-sized screenshot is about 2 s or less (owner target)", async () => {
    const timings: number[] = [];
    for (let i = 0; i < 3; i += 1) timings.push((await read(join(FIXTURES, "us-debit-credit.png"), 60_000)).ms);
    report(`vision warm us-debit-credit.png (process spawn included): ${timings.join(", ")} ms`);
    expect(Math.min(...timings)).toBeLessThanOrEqual(2_500);
  }, 240_000);

  it("ten sequential and three concurrent reads all succeed", async () => {
    const file = join(FIXTURES, "us-signed-amount.jpg");
    const sequential: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const run = await read(file, 60_000);
      expect(run.result?.pages.length).toBe(1);
      sequential.push(run.ms);
    }
    const parallel = await Promise.all([0, 1, 2].map(() => read(file, 60_000)));
    expect(parallel.map((run) => run.result?.pages.length)).toEqual([1, 1, 1]);
    report(`vision x10 sequential: ${sequential.join(", ")} ms; x3 concurrent: ${parallel.map((run) => run.ms).join(", ")} ms`);
  }, 900_000);

  it("never treats the file name as anything but a path", async () => {
    if (BINARY) return; // worker mode has no file name at all: the image arrives on stdin
    const { readFileSync } = await import("node:fs");
    const file = writeTemp(dir, "..%2F..%2Fetc%2Fpasswd;rm -rf ~.jpg", readFileSync(join(FIXTURES, "us-signed-amount.jpg")));
    const run = await read(file, 60_000);
    expect(run.status).toBe(0);
    expect(run.result?.pages.length).toBe(1);
  }, 120_000);
});
