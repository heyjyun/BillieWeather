// The real Tesseract WebAssembly path in headless Chromium and WebKit, driven through the app's
// own test harness page (e2e/ocr.html), with:
// - every request outside the page's own origin blocked AND recorded (page and its workers);
// - the desktop app's production Content-Security-Policy (src-tauri/tauri.conf.json plus the two
//   origins scripts/tauri.mjs adds) applied to the document, with violations collected;
// - missing and corrupt language models, which must fail cleanly and never fall back to a CDN
//   (tesseract.js defaults to cdn.jsdelivr.net when its paths are absent);
// - a 100-megapixel PNG decompression bomb.
// Unlike test/ocr/browser.real.test.ts this never skips: no browser means a BLOCKED failure.
// Matrix rows N-1..N-4 (network/CSP), M-2/M-3 (models), S-2 (bombs), E-1 (WebApp real engine).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, webkit, type Browser, type BrowserContext, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
// @ts-expect-error plain JS build script (same pattern as test/package.test.ts)
import { cspWithOrigin } from "../../scripts/tauri.mjs";
import { APP_ROOT, blocked, chromiumExecutable, report, whitePng } from "./helpers";

const PRODUCTION_CSP = cspWithOrigin(
  (JSON.parse(readFileSync(join(APP_ROOT, "src-tauri/tauri.conf.json"), "utf8")) as { app: { security: { csp: string } } }).app.security.csp,
  "http://localhost:3000", "http://localhost:8100",
);

let server: ViteDevServer;
let origin = "";

beforeAll(async () => {
  server = await createServer({ configFile: join(APP_ROOT, "vite.config.ts"), root: APP_ROOT, server: { port: 0, strictPort: false, hmr: false }, logLevel: "silent" });
  await server.listen();
  origin = `http://localhost:${(server.httpServer!.address() as { port: number }).port}`;
}, 120_000);

afterAll(async () => {
  await server?.close();
});

interface Session { browser: Browser; context: BrowserContext; page: Page; outside: string[]; all: string[]; violations: string[] }

async function open(kind: "chromium" | "webkit", options: { lang?: "missing" | "corrupt"; bomb?: boolean } = {}): Promise<Session> {
  let browser: Browser;
  try {
    if (kind === "chromium") {
      const executablePath = chromiumExecutable();
      if (!executablePath) blocked("no Chromium headless shell found (set BILLIE_QA_CHROMIUM)");
      browser = await chromium.launch({ executablePath, args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
    } else {
      browser = await webkit.launch();
    }
  } catch (error) {
    if (String(error).startsWith("Error: BLOCKED")) throw error;
    blocked(`${kind} could not start: ${String((error as Error).message).split("\n")[0]}`);
  }
  // Service workers are blocked so every request (page and workers) passes through the router below;
  // the installed apps never register the OCR service worker (ocrEngine.ts: not in Tauri).
  const context = await browser.newContext({ serviceWorkers: "block" });
  const outside: string[] = [];
  const all: string[] = [];
  const violations: string[] = [];
  context.on("request", (request) => all.push(request.url()));
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    if (!url.startsWith(origin)) {
      outside.push(url);
      return route.abort("blockedbyclient");
    }
    const path = new URL(url).pathname;
    if (options.lang && path.startsWith("/ocr/lang/")) {
      return options.lang === "missing" ? route.fulfill({ status: 404, body: "" }) : route.fulfill({ status: 200, contentType: "application/octet-stream", body: Buffer.from(whitePng(8, 8)) });
    }
    if (options.bomb && path === "/test/ocr-fixtures/qa-bomb.png") {
      return route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from(whitePng(10_000, 10_000)) });
    }
    if (route.request().resourceType() === "document") {
      const response = await route.fetch();
      return route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": PRODUCTION_CSP } });
    }
    return route.fallback();
  });
  const page = await context.newPage();
  page.on("console", (message) => { if (/Content.Security.Policy|Refused to/i.test(message.text())) violations.push(message.text()); });
  page.on("worker", (worker) => all.push(`worker:${worker.url()}`));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      ((window as unknown as { __csp: string[] }).__csp ??= []).push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  await page.goto(`${origin}/e2e/ocr.html`);
  // The harness sets "ready" only after its service-worker registration settles, which never happens with
  // service workers blocked; the functions it exposes are what this test needs.
  await page.waitForFunction(() => typeof (window as unknown as { runOcr?: unknown }).runOcr === "function", undefined, { timeout: 90_000 });
  return { browser, context, page, outside, all, violations };
}

async function cspViolations(session: Session): Promise<string[]> {
  const all = [...session.violations, ...((await session.page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? [])) as string[])];
  // The Vite dev server's client (this harness only, never in a build) opens ws://localhost:<port>; the
  // desktop CSP correctly blocks it. Anything else is a real violation.
  return all.filter((text) => !/ws:\/\/localhost:\d+\/\?token=/.test(text));
}

type Outcome = { ok: true; value: unknown; ms: number } | { ok: false; error: string; ms: number };
function call(page: Page, fn: "runOcr" | "runReceipt", args: unknown[] = []): Promise<Outcome> {
  return page.evaluate(async ([name, list]) => {
    const started = performance.now();
    try {
      const value = await (window as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name as string](...(list as unknown[]));
      return { ok: true as const, value, ms: Math.round(performance.now() - started) };
    } catch (error) {
      return { ok: false as const, error: String((error as { code?: string })?.code ?? error), ms: Math.round(performance.now() - started) };
    }
  }, [fn, args] as const) as Promise<Outcome>;
}

describe.each(["chromium", "webkit"] as const)("%s: real Tesseract under the desktop CSP, network blocked", (kind) => {
  it("reads a synthetic receipt and a statement image with zero outside requests and zero CSP violations", async () => {
    const session = await open(kind);
    try {
      const receipt = await call(session.page, "runReceipt");
      report(`${kind} receipt: ${JSON.stringify(receipt)}`);
      expect(receipt).toMatchObject({ ok: true, value: { engine: "tesseract-js", total: "10.25", currency: "USD" } });
      const statement = await call(session.page, "runOcr", [["us-debit-credit.png"], "USD"]);
      report(`${kind} us-debit-credit.png: ok=${statement.ok} in ${statement.ms} ms`);
      expect(statement.ok).toBe(true);
      expect(session.outside).toEqual([]);
      expect(await cspViolations(session)).toEqual([]);
      expect(session.all.some((url) => url.includes("/ocr/lang/eng.traineddata.gz"))).toBe(true);
    } finally {
      await session.browser.close();
    }
  }, 300_000);

  it.each(["missing", "corrupt"] as const)("%s language model: fails cleanly within 30 s and never reaches a CDN", async (lang) => {
    const session = await open(kind, { lang });
    try {
      const receipt = await call(session.page, "runReceipt");
      report(`${kind} ${lang} model: ${JSON.stringify(receipt)} outside=${JSON.stringify(session.outside)}`);
      expect(receipt.ok).toBe(false);
      expect(receipt.ms).toBeLessThan(30_000);
      expect(session.outside).toEqual([]);
    } finally {
      await session.browser.close();
    }
  }, 180_000);

  it("refuses a 100-megapixel PNG bomb within 10 s instead of decoding it", async () => {
    const session = await open(kind, { bomb: true });
    try {
      const result = await call(session.page, "runOcr", [["qa-bomb.png"], "USD"]);
      report(`${kind} 100MP bomb: ${JSON.stringify(result).slice(0, 300)}`);
      expect(result.ok).toBe(false);
      expect(result.ms).toBeLessThan(10_000);
    } finally {
      await session.browser.close();
    }
  }, 300_000);
});
