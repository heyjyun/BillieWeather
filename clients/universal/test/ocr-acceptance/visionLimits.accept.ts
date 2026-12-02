// Apple Vision (the Swift source the app links, built as a CLI): malformed inputs, decompression
// bombs and near-limit images must end with a clean contract error, inside the app's 18 s
// deadline, without unbounded memory. Matrix rows S-1 (untrusted images), S-2 (resource limits).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildVisionCli, malformedCorpus, measured, report, whitePng, writeTemp } from "./helpers";

/** src-tauri/src/ocr/vision_process.rs DEADLINE. */
const APP_DEADLINE_MS = 18_000;
const LANGS = "en-US,zh-Hans,zh-Hant";

describe("Apple Vision limits (built from src-tauri/ocr-apple)", () => {
  let cli = "";
  let cleanup = () => {};
  let dir = "";

  beforeAll(() => {
    ({ cli, cleanup } = buildVisionCli());
    dir = mkdtempSync(join(tmpdir(), "billie-qa-vision-input-"));
    // Warm the models once (a cold Neural Engine compile is measured separately in the matrix).
    measured(cli, [LANGS, join(APP_ROOT_FIXTURES, "us-debit-credit.png")], 600_000);
  }, 900_000);

  afterAll(() => {
    cleanup();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const corpus = Object.entries(malformedCorpus());
  it.each(corpus)("%s: refused with a contract error, exit 0, under 5 s", (name, bytes) => {
    const file = writeTemp(dir, name, bytes);
    const run = measured(cli, [LANGS, file], 30_000);
    report(`vision malformed ${name}: ${run.ms} ms, rss ${run.maxRssBytes}, status ${run.status}`);
    expect(run.killed).toBe(false);
    expect(run.status).toBe(0);
    const result = JSON.parse(run.stdout.trim().split("\n")[0]) as { pages: unknown[]; errors: Array<{ code: string }> };
    expect(result.pages).toEqual([]);
    expect(["decode_failed", "too_large"]).toContain(result.errors[0]?.code);
    expect(run.ms).toBeLessThan(5_000);
  });

  it("refuses a 100-megapixel PNG bomb (about 100 KB on disk) quickly and without decoding it", () => {
    const file = writeTemp(dir, "bomb-10000x10000.png", whitePng(10_000, 10_000));
    const run = measured(cli, [LANGS, file], 60_000);
    report(`vision bomb 100MP: ${run.ms} ms, rss ${run.maxRssBytes}`);
    const result = JSON.parse(run.stdout.trim()) as { errors: Array<{ code: string }> };
    expect(result.errors[0]?.code).toBe("too_large");
    expect(run.ms).toBeLessThan(5_000);
    // Refused before the pixels are decoded: far below the 400 MB an RGBA decode would need.
    expect(run.maxRssBytes ?? 0).toBeLessThan(250 * 1024 * 1024);
  });

  it("an image just under the 60 MP limit finishes inside the app deadline with bounded memory", () => {
    const file = writeTemp(dir, "near-limit-7700x7700.png", whitePng(7_700, 7_700));
    const run = measured(cli, [LANGS, file], 120_000);
    report(`vision near-limit 59.3MP: ${run.ms} ms, rss ${run.maxRssBytes}, killed ${run.killed}`);
    expect(run.killed).toBe(false);
    expect(run.ms).toBeLessThan(APP_DEADLINE_MS);
    expect(run.maxRssBytes ?? Infinity).toBeLessThan(2 * 1024 * 1024 * 1024);
  });

  it("warm recognition of a statement-sized screenshot is about 2 s or less (owner target)", () => {
    const timings: number[] = [];
    for (let i = 0; i < 3; i += 1) timings.push(measured(cli, [LANGS, join(APP_ROOT_FIXTURES, "us-debit-credit.png")], 60_000).ms);
    const best = Math.min(...timings);
    report(`vision warm us-debit-credit.png (process spawn included): ${timings.join(", ")} ms`);
    expect(best).toBeLessThanOrEqual(2_500);
  });

  it("never reads the file name: a traversal-looking name is just a path argument", () => {
    const bytes = readFileSync(join(APP_ROOT_FIXTURES, "us-signed-amount.jpg"));
    const file = writeTemp(dir, "..%2F..%2Fetc%2Fpasswd;rm -rf ~.jpg", bytes);
    const run = measured(cli, [LANGS, file], 60_000);
    expect(run.status).toBe(0);
    expect((JSON.parse(run.stdout.trim()) as { pages: unknown[] }).pages.length).toBe(1);
  });
});

const APP_ROOT_FIXTURES = join(__dirname, "../ocr-fixtures");
