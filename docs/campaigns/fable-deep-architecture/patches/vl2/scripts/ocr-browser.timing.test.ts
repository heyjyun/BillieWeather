// REAL Tesseract WebAssembly OCR in a real Chromium (the engine used on the Web and in Windows
// WebView2 builds), including pdf.js rendering of an image-only PDF. Every request the page and
// its workers make is recorded, and DNS for every host except localhost is disabled: OCR must
// work with only the app's own origin. Uses Playwright's own Chromium, else any other installed
// Playwright Chromium revision, else Google Chrome; with none of them it FAILS as BLOCKED (it never
// skips silently, which would read as a pass). BILLIE_TEST_CHROMIUM_CHANNEL forces a channel.
import { createServer, type ViteDevServer } from "vite";
import { chromium, type Browser, type LaunchOptions } from "playwright-core";
import { appendFileSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { table, TRUTH, type Score } from "./realEngine";

/** Chromium executables of every Playwright revision installed on this machine, newest first. */
function installedChromiums(): string[] {
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright"),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "ms-playwright")].filter((root): root is string => Boolean(root) && existsSync(root as string));
  const names = ["chrome-headless-shell", "chrome-headless-shell.exe", "chrome", "chrome.exe", "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"];
  const found: Array<[number, string]> = [];
  for (const root of roots) {
    for (const entry of readdirSync(root)) {
      const revision = Number(/^chromium(?:_headless_shell)?-(\d+)$/.exec(entry)?.[1]);
      if (!revision) continue;
      for (const platform of readdirSync(join(root, entry))) {
        for (const name of names) if (existsSync(join(root, entry, platform, name))) found.push([revision, join(root, entry, platform, name)]);
      }
    }
  }
  return found.sort((a, b) => b[0] - a[0]).map(([, path]) => path);
}

const forced = process.env.BILLIE_TEST_CHROMIUM_CHANNEL;
const candidates: LaunchOptions[] = forced ? [{ channel: forced }] : [{}, ...installedChromiums().map((executablePath) => ({ executablePath })), { channel: "chrome" }];
let launch: LaunchOptions | null = null;
const failures: string[] = [];
for (const candidate of candidates) {
  try {
    await (await chromium.launch(candidate)).close();
    launch = candidate;
    break;
  } catch (error) {
    failures.push(`${candidate.channel ?? candidate.executablePath ?? "playwright default"}: ${String(error).split("\n")[0].slice(0, 160)}`);
  }
}
const browserAvailable = launch !== null;

// Registered only when no browser started: with `describe.runIf` it showed up as a skipped test on every
// successful run, and ops/doctor.sh (OCR on) counts any skipped real-engine test as a failure.
if (!browserAvailable) describe("Tesseract WebAssembly in Chromium (real engine)", () => {
  it("BLOCKED: no Chromium could be started, so the browser OCR path is NOT TESTED", () => {
    throw new Error(`BLOCKED: install Playwright's Chromium (npx playwright-core install chromium-headless-shell) or Google Chrome. Tried:\n${failures.join("\n")}`);
  });
});

type Run = { milliseconds: number; engine: { id: string; version: string }; unsupported: string[]; pages: Array<{ rotation: number }>; scanned: number[] | null; needs: string[]; committable: boolean;
  rows: Array<{ date: string | null; amount: number | null; status: string; decision: string; description: string; page?: number }> };

function scoreRun(fixture: string, run: Run): Score {
  const truth = TRUTH[fixture];
  const keys = new Set(truth.rows.map((row) => `${row.date}|${row.amountMinor}`));
  const used = new Set<number>();
  let correct = 0;
  let descriptionExact = 0;
  for (const expected of truth.rows) {
    const index = run.rows.findIndex((row, i) => !used.has(i) && row.date === expected.date && row.amount === expected.amountMinor);
    if (index < 0) continue;
    used.add(index);
    correct += 1;
    if (run.rows[index].description === expected.description) descriptionExact += 1;
  }
  const ready = run.rows.filter((row) => row.status === "valid" && row.decision === "include");
  return {
    fixture, truthRows: truth.rows.length, extractedRows: run.rows.length, correctRows: correct, readyRows: ready.filter((row) => keys.has(`${row.date}|${row.amount}`)).length,
    wrongButReady: ready.filter((row) => !keys.has(`${row.date}|${row.amount}`)).length, needsReview: run.rows.filter((row) => row.status === "needs_review").length,
    rejected: run.rows.filter((row) => row.status === "rejected").length, descriptionExact,
    reviewRate: run.rows.length === 0 ? 1 : run.rows.filter((row) => row.status !== "valid").length / run.rows.length, committable: run.committable,
  };
}

describe.skipIf(!browserAvailable)("Tesseract WebAssembly in Chromium (real engine, network guarded)", () => {
  let server: ViteDevServer;
  let browser: Browser;
  let origin = "";
  const requests: string[] = [];
  const scores: Score[] = [];
  let page: Awaited<ReturnType<Browser["newPage"]>>;
  let context: Awaited<ReturnType<Browser["newContext"]>>;

  beforeAll(async () => {
    server = await createServer({ configFile: join(__dirname, "../../vite.config.ts"), server: { port: 0, strictPort: false, hmr: false }, logLevel: "silent" });
    await server.listen();
    origin = `http://localhost:${(server.httpServer!.address() as { port: number }).port}`;
    // Any host other than localhost fails to resolve, for the page and all of its workers.
    browser = await chromium.launch({ ...launch, args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
    console.info(`[browser OCR] ${launch?.channel ?? launch?.executablePath ?? "playwright default"}, ${browser.version()}`);
    context = await browser.newContext();
    context.on("request", (request) => requests.push(request.url()));
    page = await context.newPage();
    page.on("worker", (worker) => requests.push(`worker:${worker.url()}`));
    await page.goto(`${origin}/e2e/ocr.html`);
    await page.waitForFunction(() => document.getElementById("status")?.textContent?.startsWith("ready"), undefined, { timeout: 60_000 });
    expect(await page.textContent("#status")).toBe("ready"); // the OCR service worker controls the page
  }, 120_000);

  afterAll(async () => {
    const t0 = performance.now();
    await browser?.close();
    const t1 = performance.now();
    await server?.close();
    const t2 = performance.now();
    console.log(`[vl2 timing] browser.close=${Math.round(t1 - t0)}ms server.close=${Math.round(t2 - t1)}ms total=${Math.round(t2 - t0)}ms`);
    appendFileSync(process.env.VL2_TIMING_LOG ?? "/dev/null", `${new Date().toISOString()} browser.close=${Math.round(t1 - t0)} server.close=${Math.round(t2 - t1)} total=${Math.round(t2 - t0)} pool=${process.env.VL2_POOL ?? "default"}\n`);
    if (scores.length > 0) {
      const report = table(scores);
      writeFileSync(join(tmpdir(), "billie-ocr-tesseract-chromium.txt"), `${report}\n`);
      console.log(`Tesseract (Chromium) results\n${report}`);
    }
  }, 300_000);

  const run = (files: string[], currency: string, script?: string) => page.evaluate(([f, c, s]) => (window as unknown as { runOcr: (...args: unknown[]) => Promise<unknown> }).runOcr(f, c, s), [files, currency, script] as const) as Promise<Run>;

  const CASES: Array<[string, string[], string?]> = [
    ["us-debit-credit.png", ["us-debit-credit.png"]], ["us-signed-amount.jpg", ["us-signed-amount.jpg"]], ["zh-cn.png", ["zh-cn.png"], "zh-Hans"],
    ["zh-tw.png", ["zh-tw.png"], "zh-Hant"], ["us-blurred.png", ["us-blurred.png"]], ["us-rotated-90.png", ["us-rotated-90.png"]], ["us-skew-3.png", ["us-skew-3.png"]],
    ["ambiguous-columns.png", ["ambiguous-columns.png"]], ["multipage", ["multipage-1.png", "multipage-2.png"]], ["scanned-statement.pdf", ["scanned-statement.pdf"]],
  ];

  it.each(CASES)("%s", async (fixture, files, script) => {
    const result = await run(files, TRUTH[fixture].currency, script);
    expect(result.engine.id).toBe("tesseract-js");
    const s = scoreRun(fixture, result);
    scores.push(s);
    expect(s.wrongButReady).toBe(0);
    if (s.needsReview > 0) expect(result.committable).toBe(false);
    if (fixture === "scanned-statement.pdf") {
      // The PDF has no text layer: both pages were rendered locally and read in order.
      expect(result.scanned).toEqual([1, 2]);
      expect([...new Set(result.rows.map((row) => row.page))]).toEqual([1, 2]);
    }
    if (fixture === "us-rotated-90.png") expect(result.pages[0].rotation).toBe(90);
  }, 240_000);

  it("reads a synthetic receipt offline and extracts the merchant, currency and exact total", async () => {
    await context.setOffline(true);
    try {
      const receipt = await page.evaluate(() => (window as unknown as { runReceipt: () => Promise<unknown> }).runReceipt());
      expect(receipt).toEqual({ engine: "tesseract-js", merchant: "SYNTHETIC COFFEE", currency: "USD", total: "10.25" });
    } finally {
      await context.setOffline(false);
    }
  }, 240_000);

  it("made no request outside the app's own origin (page and workers)", () => {
    const outside = requests.map((url) => url.replace(/^worker:/, "")).filter((url) => !url.startsWith(origin) && !url.startsWith("blob:") && !url.startsWith("data:"));
    expect(outside).toEqual([]);
    // The engine's assets came from the app itself.
    expect(requests.some((url) => url.startsWith(`${origin}/ocr/lang/eng.traineddata.gz`))).toBe(true);
    expect(requests.some((url) => /\/ocr\/core\/tesseract-core-.*lstm\.wasm\.js$/.test(url))).toBe(true);
  });

  it("after the first use, works with the browser offline (models cached on the device)", async () => {
    await context.setOffline(true);
    try {
      const result = await run(["us-debit-credit.png"], "USD");
      expect(scoreRun("us-debit-credit.png", result).correctRows).toBe(8);
    } finally {
      await context.setOffline(false);
    }
  }, 240_000);
});
