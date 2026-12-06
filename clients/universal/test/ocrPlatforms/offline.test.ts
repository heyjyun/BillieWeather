// Offline: with the models bundled, OCR makes no network request at all beyond the app's own
// ocr/onnx/ asset paths. The real PP-OCRv6 engine and models run (skipped, with the reason, when the
// verified models are absent), every network primitive the Worker could use is replaced by a guard that
// records and refuses anything outside the bundled asset list, and OCR must still complete.
// Also pins the desktop CSP (connect-src 'self' only; wasm allowed, no remote script) and the engines'
// refusal of non-local asset bases. Real-browser evidence: test/ocr/onnxBrowser.real.test.ts.
// Synthetic fixtures only.
import { readFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PPOCR_ASSET_DIR, PPOCR_MODEL_FILES } from "../../src/services/ocr/onnx/assetNames";
import { ppocrV6SmallEngineV2 } from "../../src/services/ocr/onnx/onnxEngine";
import { inProcessWorker } from "../ocrOnnx/inProcessWorker";
import { decodePng } from "../ocrOnnx/png";
import { verifiedModelDir } from "../ocrOnnx/realModels";

const CLIENT = join(__dirname, "../..");
const ORIGIN = "https://app.example.test/";
const models = verifiedModelDir();

/** Everything the app serves for OCR: the three models and the dictionary (the runtime files are read from the package, see below). */
const BUNDLED = new Set(Object.values(PPOCR_MODEL_FILES).map((name) => `${ORIGIN}${PPOCR_ASSET_DIR}${name}`));

const requests: string[] = [];
const denied: string[] = [];
const sockets: string[] = [];

function guardedNetwork() {
  const refuse = (kind: string) => (...args: unknown[]) => { denied.push(`${kind} ${String(args[0])}`); throw new Error(`${kind} is not allowed in OCR`); };
  vi.stubGlobal("fetch", async (input: unknown) => {
    const url = String(input instanceof Request ? input.url : input);
    requests.push(url);
    if (!BUNDLED.has(url)) { denied.push(`fetch ${url}`); throw new TypeError("network denied"); }
    const name = url.slice(`${ORIGIN}${PPOCR_ASSET_DIR}`.length);
    return new Response(readFileSync(join(models!, name)), { status: 200 });
  });
  vi.stubGlobal("XMLHttpRequest", class { constructor() { refuse("XMLHttpRequest")(); } });
  vi.stubGlobal("WebSocket", class { constructor(url: string) { refuse("WebSocket")(url); } });
  vi.stubGlobal("EventSource", class { constructor(url: string) { refuse("EventSource")(url); } });
  vi.stubGlobal("navigator", { sendBeacon: refuse("sendBeacon") });
  vi.spyOn(net.Socket.prototype, "connect").mockImplementation(function (this: net.Socket, ...args: unknown[]) {
    sockets.push(JSON.stringify(args[0]));
    throw new Error("socket denied");
  } as never);
}

beforeEach(() => { requests.length = 0; denied.length = 0; sockets.length = 0; });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The Worker's own asset loader (worker.ts fetchAsset), with the same fetch options, over the guarded fetch. */
const workerFetch = async (url: string) => {
  const response = await fetch(url, { credentials: "omit", redirect: "error" });
  if (!response.ok) throw new Error("asset_missing");
  return new Uint8Array(await response.arrayBuffer());
};

function engine() {
  return ppocrV6SmallEngineV2({
    assetBase: "/", documentUrl: ORIGIN, assetsPresent: async () => true, limits: { load: 120_000, page: 180_000 },
    createWorker: () => inProcessWorker({
      async runtime() {
        const { createOrtRuntime } = await import("../../src/services/ocr/onnx/ortRuntime");
        return createOrtRuntime(`${join(CLIENT, "node_modules/onnxruntime-web/dist")}/`);
      },
      fetchAsset: workerFetch,
      decode: async (bytes) => decodePng(bytes),
    }),
  });
}

describe.skipIf(!models)(`bundled models: OCR completes with the network denied${models ? "" : " (SKIPPED: verified models absent)"}`, () => {
  it("reads a synthetic statement; the only requests are the bundled model files, same origin; no socket, XHR, WebSocket or beacon", async () => {
    guardedNetwork();
    const ocr = engine();
    const bytes = new Uint8Array(readFileSync(join(CLIENT, "test/ocr-fixtures/us-debit-credit.png")));
    const output = await ocr.recognize({ images: [{ page: 1, bytes, kind: "png" }], languages: ["en"], documentType: "statement" });
    expect(output.errors).toEqual([]);
    expect(output.pages[0]!.lines.length).toBeGreaterThan(5);
    expect([...new Set(requests)].sort()).toEqual([...BUNDLED].sort());
    expect(requests.every((url) => url.startsWith(ORIGIN))).toBe(true);
    expect(denied).toEqual([]);
    expect(sockets).toEqual([]);
    await ocr.shutdown();
  }, 240_000);

  it("control: the guard really denies. A model asked from another origin makes the engine fail and the failure is typed, not a silent success", async () => {
    guardedNetwork();
    const hostile = ppocrV6SmallEngineV2({
      assetBase: "/", documentUrl: ORIGIN, assetsPresent: async () => true, limits: { load: 20_000, page: 20_000 },
      createWorker: () => inProcessWorker({
        runtime: async () => (await import("../../src/services/ocr/onnx/ortRuntime")).createOrtRuntime(`${join(CLIENT, "node_modules/onnxruntime-web/dist")}/`),
        fetchAsset: async (url) => workerFetch(url.replace(ORIGIN, "https://cdn.example.net/")),
        decode: async (bytes) => decodePng(bytes),
      }),
    });
    await expect(hostile.recognize({ images: [{ page: 1, bytes: new Uint8Array([1]), kind: "png" }], languages: ["en"], documentType: "statement" })).rejects.toMatchObject({ code: "init_failed" });
    expect(denied.length).toBeGreaterThan(0);
    expect(denied.every((entry) => entry.includes("cdn.example.net"))).toBe(true);
  }, 60_000);
});

describe("asset scope", () => {
  it("the engines refuse an asset base that is not a local path of the app", () => {
    for (const assetBase of ["https://cdn.example.net/", "//cdn.example.net/", "http://localhost:9/", "relative-without-slash"]) {
      expect(() => ppocrV6SmallEngineV2({ assetBase, createWorker: () => { throw new Error("must not start"); } }), assetBase).toThrow(/local path/);
    }
  });

  it("the desktop CSP allows only the app's own origin for connections and scripts, plus WebAssembly", () => {
    const config = JSON.parse(readFileSync(join(CLIENT, "src-tauri/tauri.conf.json"), "utf8")) as { app: { security: { csp: string } } };
    const csp = Object.fromEntries(config.app.security.csp.split(";").map((part) => part.trim().split(/\s+/)).filter((part) => part[0]).map(([name, ...values]) => [name, values]));
    expect(csp["default-src"]).toEqual(["'self'"]);
    expect(csp["connect-src"]).toEqual(["'self'", "ipc:", "http://ipc.localhost"]);
    expect(csp["script-src"]).toEqual(["'self'", "'wasm-unsafe-eval'"]); // Worker scripts fall back to script-src: no blob:, no remote
    expect(csp["worker-src"]).toBeUndefined();
    expect(JSON.stringify(csp)).not.toMatch(/https?:\/\/(?!ipc\.localhost)/);
  });

  it("the Worker's asset loader sends no credentials and refuses redirects (a redirect could leave the origin)", () => {
    const source = readFileSync(join(CLIENT, "src/services/ocr/onnx/worker.ts"), "utf8");
    expect(source).toMatch(/fetch\(url, \{ credentials: "omit", redirect: "error" \}\)/);
    expect(source).not.toMatch(/https?:\/\//);
  });
});
