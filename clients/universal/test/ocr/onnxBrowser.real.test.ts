// PP-OCRv6 (ONNX Runtime Web) in real browsers. Opt-in: BILLIE_OCR_REAL_ONNX_BROWSER=1.
//
//   BILLIE_OCR_REAL_ONNX_BROWSER=1 npx vitest run --maxWorkers=2 test/ocr/onnxBrowser.real.test.ts
//
// What it does (nothing is downloaded: it uses the browsers already in Playwright's cache and the
// verified models in clients/universal/ocr-models, and skips with the reason when either is missing):
//   1. builds the website's reader bundle exactly as production does
//      (`vite build --config vite.rails-ocr.config.ts --outDir <tmp> --emptyOutDir`);
//   2. serves it from a static loopback server under /finance-ocr/ next to a page with the markup of
//      the Rails `_browser_ocr` partial;
//   3. per browser: draws a synthetic receipt on a canvas, chooses it as the file, waits for the
//      reader's "ready" status and records the ready time, the exact review text, requests by kind
//      (onnx / tesseract / other same-origin / off-site), IndexedDB databases, and page errors;
//   4. repeats with the manifest stripped of its PP-OCR entries (the bundle falls back to Tesseract).
// Browsers: webkit (Safari's engine) and chromium run here. Firefox is not installed in this
// environment and is never downloaded: it is reported as BLOCKED, not as passed. Synthetic data only.
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { chromium, firefox, webkit, type Browser, type BrowserType, type LaunchOptions, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifiedModelDir } from "../ocrOnnx/realModels";

const enabled = process.env.BILLIE_OCR_REAL_ONNX_BROWSER === "1";
const CLIENT = join(__dirname, "../..");
const models = verifiedModelDir();
const RECEIPT = ["SYNTHETIC COFFEE", "2026-11-24", "1 Latte 4.25", "1 Muffin 6.00", "TOTAL $10.25"];
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json", ".txt": "text/plain", ".onnx": "application/octet-stream", ".css": "text/css" };

const PAGE = `<!doctype html><meta charset="utf-8"><title>reader</title>
<script type="module" src="/finance-ocr/reader.js"></script>
<form data-browser-ocr="receipt" data-currency="USD" data-max-pages="5" data-max-text="20000" data-waiting="waiting" data-reading="reading" data-ready="ready"
  data-cancelled="cancelled" data-failure="failure" data-too-large="too_large" data-unsupported="unsupported">
  <input type="file" data-ocr-file accept="image/png,image/jpeg">
  <p role="status">waiting</p><button type="button" data-ocr-cancel hidden>cancel</button><pre data-ocr-preview></pre>
  <input type="hidden" data-ocr-checksum><input type="hidden" data-ocr-filename>
  <textarea data-ocr-text disabled></textarea><button type="submit" disabled>save</button>
</form>`;

interface Run { status: string; readyMs: number; text: string; preview: string; onnx: string[]; tesseract: string[]; other: string[]; offsite: string[]; databases: string[]; errors: string[]; saveEnabled: boolean }

let dist = "";
let server: Server;
let origin = "";
let stripOnnx = false;
/** Simulates a PP-OCR model that cannot be fetched after the manifest check passed (flaky network, evicted cache, corrupt deploy). */
let blockModel = false;

function serve(): Promise<void> {
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/") { response.writeHead(200, { "content-type": "text/html" }).end(PAGE); return; }
    const relative = normalize(decodeURIComponent(url.pathname)).replace(/^\/finance-ocr\//, "");
    const file = join(dist, relative);
    if (!url.pathname.startsWith("/finance-ocr/") || !file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
    createReadStream(file).pipe(response);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => { origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`; resolve(); }));
}

async function receiptPng(page: Page): Promise<Buffer> {
  const data = await page.evaluate((lines) => {
    const canvas = document.createElement("canvas");
    canvas.width = 800; canvas.height = 520;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "black"; ctx.font = "40px Arial, Helvetica, sans-serif";
    lines.forEach((line, index) => ctx.fillText(line, 40, 70 + index * 85));
    return canvas.toDataURL("image/png").split(",")[1]!;
  }, RECEIPT);
  return Buffer.from(data, "base64");
}

/** Playwright's default Chromium revision may be absent while another revision is cached: use the newest cached one (never downloaded). */
function launchOptions(type: BrowserType): LaunchOptions {
  if (type !== chromium) return {};
  const root = join(homedir(), "Library/Caches/ms-playwright");
  if (!existsSync(root)) return {};
  const found = readdirSync(root).filter((entry) => /^chromium_headless_shell-\d+$/.test(entry)).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))
    .flatMap((entry) => readdirSync(join(root, entry)).map((platform) => join(root, entry, platform, "chrome-headless-shell"))).filter(existsSync);
  return found[0] ? { executablePath: found[0] } : {};
}

async function readReceipt(type: BrowserType): Promise<{ run: Run; version: string }> {
  const browser: Browser = await type.launch(launchOptions(type));
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const run: Run = { status: "", readyMs: 0, text: "", preview: "", onnx: [], tesseract: [], other: [], offsite: [], databases: [], errors: [], saveEnabled: false };
    await context.route(/^https?:/, async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) { run.offsite.push(url.href); await route.abort(); return; }
      if (url.pathname === "/") return route.continue();
      if (stripOnnx && url.pathname === "/finance-ocr/ocr/manifest.json") {
        const response = await route.fetch();
        const manifest = (await response.json()) as { files?: Record<string, unknown> | Array<{ path?: string }> };
        const drop = (name: string) => name.includes("ocr/onnx/") || name.includes("onnx");
        if (Array.isArray(manifest.files)) manifest.files = manifest.files.filter((entry) => !drop(entry.path ?? ""));
        else if (manifest.files) manifest.files = Object.fromEntries(Object.entries(manifest.files).filter(([name]) => !drop(name)));
        run.other.push(url.pathname);
        return route.fulfill({ response, json: manifest });
      }
      if (blockModel && url.pathname.endsWith("PP-OCRv6_rec_small.onnx")) { run.onnx.push(`${url.pathname} (blocked)`); await route.abort(); return; }
      if (url.pathname.includes("/ocr/onnx/")) run.onnx.push(url.pathname);
      else if (/\/ocr\/(core|lang)\/|worker\.min\.js/.test(url.pathname)) run.tesseract.push(url.pathname);
      else run.other.push(url.pathname);
      return route.continue();
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => run.errors.push(`pageerror: ${error.message}`));
    page.on("console", (message) => { if (message.type() === "error") run.errors.push(`console: ${message.text()}`); });
    await page.goto(`${origin}/`);
    const png = await receiptPng(page);
    const started = Date.now();
    await page.locator("[data-ocr-file]").setInputFiles({ name: "receipt.png", mimeType: "image/png", buffer: png });
    await page.waitForFunction(() => { const s = document.querySelector("[role=status]")!.textContent; return s === "ready" || s === "failure" || s === "unsupported" || s === "too_large"; }, undefined, { timeout: 240_000 });
    run.readyMs = Date.now() - started;
    run.status = (await page.locator("[role=status]").textContent()) ?? "";
    run.text = await page.locator("[data-ocr-text]").inputValue();
    run.preview = (await page.locator("[data-ocr-preview]").textContent()) ?? "";
    run.saveEnabled = await page.locator("[type=submit]").isEnabled();
    run.databases = await page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name ?? "?"));
    await context.close();
    return { run, version: browser.version() };
  } finally {
    await browser.close();
  }
}

/** Which of the engines can start here at all (a missing browser is reported, never downloaded). */
async function launches(type: BrowserType): Promise<boolean> {
  try { await (await type.launch(launchOptions(type))).close(); return true; } catch { return false; }
}

const available: Record<string, boolean> = {};

describe.skipIf(!enabled || !models)(`PP-OCRv6 in real browsers (website reader bundle)${!enabled ? " (opt-in: BILLIE_OCR_REAL_ONNX_BROWSER=1)" : models ? "" : " (SKIPPED: verified models absent)"}`, () => {
  beforeAll(async () => {
    dist = join(mkdtempSync(join(tmpdir(), "billie-onnx-browser-")), "dist");
    execFileSync("npx", ["vite", "build", "--config", "vite.rails-ocr.config.ts", "--outDir", dist, "--emptyOutDir"], { cwd: CLIENT, stdio: "pipe", timeout: 300_000 });
    await serve();
    available.webkit = await launches(webkit);
    available.chromium = await launches(chromium);
    available.firefox = await launches(firefox);
    console.info(`[onnx browser] launchable: ${JSON.stringify(available)}`);
  }, 360_000);
  afterAll(() => {
    server?.close();
    if (dist) rmSync(join(dist, ".."), { recursive: true, force: true });
  });

  for (const [name, type] of [["webkit", webkit], ["chromium", chromium]] as const) {
    describe(name, () => {
      it("reads a synthetic receipt with PP-OCRv6: no Tesseract, no off-site request, no IndexedDB", async (context) => {
        if (!available[name]) return context.skip(`${name} is not installed here`);
        stripOnnx = false;
        const { run, version } = await readReceipt(type);
        console.info(`[onnx browser] ${name} ${version} ONNX: status=${run.status} ready=${run.readyMs} ms onnx=${run.onnx.length} (${[...new Set(run.onnx.map((p) => p.split("/").pop()))].join(", ")}) tesseract=${run.tesseract.length} offsite=${run.offsite.length} idb=${JSON.stringify(run.databases)} errors=${JSON.stringify(run.errors)}\n${run.text}\n--preview--\n${run.preview}`);
        expect(run.errors).toEqual([]);
        expect(run.status).toBe("ready");
        expect(run.onnx.length).toBeGreaterThanOrEqual(6);
        expect(run.tesseract).toEqual([]);
        expect(run.offsite).toEqual([]);
        expect(run.databases).toEqual([]);
        for (const line of ["SYNTHETIC COFFEE", "TOTAL"]) expect(run.text).toContain(line);
        expect(run.text.replace(/\s+/g, " ")).toMatch(/10\.25/);
        expect(run.saveEnabled).toBe(true);
      }, 300_000);

      it("falls back to Tesseract when the bundle does not list the PP-OCR assets", async (context) => {
        if (!available[name]) return context.skip(`${name} is not installed here`);
        stripOnnx = true;
        const { run } = await readReceipt(type);
        stripOnnx = false;
        console.info(`[onnx browser] ${name} Tesseract fallback: status=${run.status} ready=${run.readyMs} ms onnx=${run.onnx.length} tesseract=${run.tesseract.length} offsite=${run.offsite.length} errors=${JSON.stringify(run.errors)}\n${run.text}`);
        expect(run.status).toBe("ready");
        expect(run.onnx).toEqual([]);
        expect(run.tesseract.length).toBeGreaterThan(0);
        expect(run.offsite).toEqual([]);
        expect(run.text).toContain("TOTAL");
      }, 300_000);

      it("a PP-OCR model that fails to load after the manifest check: Tesseract still reads the receipt", async (context) => {
        if (!available[name]) return context.skip(`${name} is not installed here`);
        blockModel = true;
        let result: Awaited<ReturnType<typeof readReceipt>>;
        try { result = await readReceipt(type); } finally { blockModel = false; }
        const { run } = result;
        console.info(`[onnx browser] ${name} ONNX model blocked: status=${run.status} ready=${run.readyMs} ms onnx=${JSON.stringify(run.onnx.map((p) => p.split("/").pop()))} tesseract=${run.tesseract.length} offsite=${run.offsite.length}\n${run.text}`);
        expect(run.status).toBe("ready");
        expect(run.tesseract.length).toBeGreaterThan(0);
        expect(run.offsite).toEqual([]);
        expect(run.databases).toEqual([]);
        expect(run.text).toContain("TOTAL");
      }, 300_000);
    });
  }

  it("Firefox: BLOCKED unless installed (never downloaded)", () => {
    console.info(`[onnx browser] firefox ${available.firefox ? "is installed: add it to the matrix" : "BLOCKED: not installed, not downloaded"}`);
    expect(typeof available.firefox).toBe("boolean");
  });
});
