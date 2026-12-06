// The PP-OCRv6 engine (onnxEngine.ts) against the contract v2 `OcrEngineV2`, with the real Worker
// message handling (workerCore.ts) in-process and scripted networks: lifecycle, page results, the
// failure codes the orchestrator relies on, cancellation and timeouts. No model, no browser.
import { OCR_ENGINE_ID, OcrEngineError, type OcrEvent, type OcrImage } from "@billie/finance-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PPOCR_ASSET_NAMES, PPOCR_MODEL_FILES } from "../../src/services/ocr/onnx/assetNames";
import {
  absoluteAssetBase, PPOCR_ENGINE_ID, ppocrAssetsInManifest, ppocrV6SmallEngine, ppocrV6SmallEngineV2, type PpOcrV2Options,
} from "../../src/services/ocr/onnx/onnxEngine";
import type { OrtSessionLike } from "../../src/services/ocr/onnx/pipeline";
import type { OnnxWorkerDeps } from "../../src/services/ocr/onnx/workerCore";
import { inProcessWorker, type TestWorker } from "./inProcessWorker";

const DICTIONARY = "4\n2\n.";
const CLASSES = 1 + 3 + 1;

/** Scripted networks: the detector marks one text line; the recogniser reads "42.4" at 0.95. */
function session(kind: "det" | "cls" | "rec"): OrtSessionLike {
  return {
    inputNames: ["x"], outputNames: ["y"],
    run: async (feeds) => {
      const dims = (feeds.x as { dims: number[] }).dims;
      if (kind === "det") {
        const [h, w] = [dims[2], dims[3]];
        const map = new Float32Array(w * h);
        for (let y = Math.round(h * 0.3); y < Math.round(h * 0.3) + 24; y += 1) for (let x = Math.round(w * 0.1); x < Math.round(w * 0.7); x += 1) map[y * w + x] = 0.9;
        return { y: { data: map, dims: [1, 1, h, w] } };
      }
      if (kind === "cls") return { y: { data: new Float32Array(dims[0] * 2).map((_, i) => (i % 2 === 0 ? 0.99 : 0.01)), dims: [dims[0], 2] } };
      const steps = 4;
      const data = new Float32Array(dims[0] * steps * CLASSES);
      for (let k = 0; k < dims[0]; k += 1) [1, 2, 3, 1].forEach((best, step) => { data[(k * steps + step) * CLASSES + best] = 0.95; });
      return { y: { data, dims: [dims[0], steps, CLASSES] } };
    },
  };
}

const white = { rgba: new Uint8Array(640 * 800 * 4).fill(255), width: 640, height: 800 };
function deps(overrides: Partial<Omit<OnnxWorkerDeps, "post">> = {}, fetched: string[] = []): Omit<OnnxWorkerDeps, "post"> {
  return {
    runtime: async () => ({
      version: "test",
      createSession: async (model) => session(new TextDecoder().decode(model) as "det" | "cls" | "rec"),
      tensor: (data, dims) => ({ data, dims }),
    }),
    fetchAsset: async (url) => {
      fetched.push(url);
      const name = url.slice(url.lastIndexOf("/") + 1);
      const bytes = { [PPOCR_MODEL_FILES.detector]: "det", [PPOCR_MODEL_FILES.classifier]: "cls", [PPOCR_MODEL_FILES.recognizer]: "rec", [PPOCR_MODEL_FILES.dictionary]: DICTIONARY }[name];
      if (bytes === undefined) throw new Error("missing");
      return new TextEncoder().encode(bytes);
    },
    decode: async () => white,
    ...overrides,
  };
}

const image = (page: number, kind: OcrImage["kind"] = "png"): OcrImage => ({ page, bytes: new Uint8Array([1, 2, 3, page]), kind });
const workers: TestWorker[] = [];
function engine(workerDeps: Omit<OnnxWorkerDeps, "post"> = deps(), options: Partial<PpOcrV2Options> = {}) {
  return ppocrV6SmallEngineV2({
    assetBase: "./", documentUrl: "https://app.example.test/index.html", assetsPresent: async () => true,
    createWorker: () => { const worker = inProcessWorker(workerDeps); workers.push(worker); return worker; },
    ...options,
  });
}
afterEach(() => { workers.length = 0; vi.unstubAllGlobals(); });

describe("PP-OCRv6 engine: descriptor and availability", () => {
  it("is ppocr-v6-small of the onnx family, on device, for desktop WebViews and the Web, never Korean", () => {
    const { descriptor } = engine();
    expect(descriptor.id).toBe(PPOCR_ENGINE_ID);
    expect(descriptor.id).toBe("ppocr-v6-small");
    expect(descriptor.id).toMatch(OCR_ENGINE_ID);
    expect(descriptor.family).toBe("onnx");
    expect(descriptor.location).toBe("device");
    expect([...descriptor.platforms].sort()).toEqual(["linux", "macos", "web", "windows"]);
    expect(descriptor.languages).toEqual(["en", "zh-Hans", "zh-Hant", "ja", "es", "fr", "de"]);
    expect(descriptor.maxConcurrency).toBe(1);
    expect(descriptor.version).toMatch(/PP-OCRv6 small FP32, onnxruntime-web 1\.31\.1 \(wasm, 1 thread\)/);
  });

  it("refuses any asset origin that is not the app's own", () => {
    for (const assetBase of ["https://cdn.example.com/", "//cdn.example.com/", "", "./ocr"]) expect(() => ppocrV6SmallEngineV2({ assetBase })).toThrow(/local path/);
    expect(() => ppocrV6SmallEngine({ assetBase: "http://x/" })).toThrow(/local path/);
  });

  it("resolves a relative asset base against the page, because the Worker lives at another URL", () => {
    expect(absoluteAssetBase("./", "https://app.example.test/app/index.html")).toBe("https://app.example.test/app/");
    expect(absoluteAssetBase("/", "tauri://localhost/index.html")).toBe("tauri://localhost/");
  });

  it("available() reads the build's manifest (no model) and needs Worker and WebAssembly", async () => {
    const all = Object.fromEntries(PPOCR_ASSET_NAMES.map((name) => [name, "sha256-x"]));
    const fetcher = (files: Record<string, string>, ok = true) => vi.fn(async () => ({ ok, json: async () => ({ version: "0123456789abcdef", files }) }) as unknown as Response);
    expect(await ppocrAssetsInManifest("./", "https://a.test/", fetcher(all))).toBe(typeof Worker !== "undefined"); // Node has no Worker
    vi.stubGlobal("Worker", class {});
    const good = fetcher(all);
    expect(await ppocrAssetsInManifest("./", "https://a.test/x/", good)).toBe(true);
    expect(good.mock.calls[0]).toEqual(["https://a.test/x/ocr/manifest.json", expect.objectContaining({ credentials: "omit" })]);
    const { [PPOCR_ASSET_NAMES[0]]: _missing, ...partial } = all;
    expect(await ppocrAssetsInManifest("./", "https://a.test/", fetcher(partial))).toBe(false);
    expect(await ppocrAssetsInManifest("./", "https://a.test/", fetcher(all, false))).toBe(false);
    expect(await ppocrAssetsInManifest("./", "https://a.test/", vi.fn(async () => { throw new Error("offline"); }))).toBe(false);
  });

  it("health: unavailable when the assets are not shipped, uninitialized before the first use, ready after it", async () => {
    const missing = engine(deps(), { assetsPresent: async () => false });
    expect(await missing.available()).toBe(false);
    expect(await missing.health()).toEqual({ status: "unavailable", reason: "assets_missing" });
    const ok = engine();
    expect(await ok.available()).toBe(true);
    expect((await ok.health()).status).toBe("uninitialized");
    await ok.initialize();
    expect(await ok.health()).toEqual({ status: "ready" });
    await ok.initialize(); // idempotent: one Worker
    expect(workers).toHaveLength(1);
    await ok.shutdown();
    expect(workers[0].terminated).toBe(true);
    expect((await ok.health()).status).toBe("uninitialized");
  });
});

describe("PP-OCRv6 engine: recognition", () => {
  it("reads every page, loads the models from the app's own absolute URL, reports progress and what it cannot do", async () => {
    const fetched: string[] = [];
    const ocr = engine(deps({}, fetched));
    const events: OcrEvent[] = [];
    const output = await ocr.recognize({ images: [image(1), image(2)], languages: ["en", "ko"], documentType: "statement", onEvent: (event) => { events.push(event); } });
    expect(fetched.every((url) => url.startsWith("https://app.example.test/ocr/onnx/"))).toBe(true);
    expect(fetched).toHaveLength(4);
    expect(output.engine.id).toBe("ppocr-v6-small");
    expect(output.errors).toEqual([]);
    expect(output.pages.map((page) => [page.page, page.width, page.height, page.rotation])).toEqual([[1, 640, 800, 0], [2, 640, 800, 0]]);
    const line = output.pages[0].lines[0];
    expect(line.text).toBe("42.4");
    expect(line.confidence).toBeCloseTo(0.95, 5);
    expect(line.words).toHaveLength(1);
    expect(line.polygon).toHaveLength(4);
    expect(output.languages).toEqual(["en"]);
    expect(output.unsupported).toEqual(expect.arrayContaining(["language:ko", "word_boxes", "word_confidence"]));
    expect(output.unsupported).not.toContain("rotation_detection"); // pages are turned upright since Stage F3 (orientation.ts)
    expect(output.pages[0]).toMatchObject({ rotation: 0 });
    expect(output.pages[0]).not.toHaveProperty("orientationUncertain");
    expect(output.reread).toBeUndefined();
    expect(output.health).toBeUndefined();
    expect(events).toEqual([{ type: "engine", id: "ppocr-v6-small", version: expect.any(String) }, { type: "page", page: 1, total: 2 }, { type: "page", page: 2, total: 2 }]);
    expect(workers).toHaveLength(1);
  });

  it("a load that fails rejects with init_failed (v2) or reports every page engine_unavailable (v1)", async () => {
    const broken = deps({ fetchAsset: async () => { throw new Error("404"); } });
    const ocr = engine(broken);
    const error = await ocr.recognize({ images: [image(1)], languages: ["en"], documentType: "receipt" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OcrEngineError);
    expect((error as OcrEngineError).code).toBe("init_failed");
    expect((error as OcrEngineError).engine).toBe("ppocr-v6-small");
    expect(await ocr.health()).toEqual({ status: "degraded", reason: "load_failed" });
    await expect(ocr.initialize()).rejects.toMatchObject({ code: "init_failed" });

    const v1 = ppocrV6SmallEngine({ assetBase: "/", documentUrl: "https://a.test/", createWorker: () => inProcessWorker(broken) });
    const result = await v1.recognize({ images: [image(1), image(2)], languages: ["en"] });
    expect(result.errors.map((e) => [e.page, e.code, e.native])).toEqual([[1, "engine_unavailable", "onnx_load_failed"], [2, "engine_unavailable", "onnx_load_failed"]]);
  });

  it("a load that never finishes rejects with init_timeout and ends the Worker", async () => {
    const ocr = engine(deps({ runtime: () => new Promise(() => undefined) }), { limits: { load: 30 } });
    await expect(ocr.recognize({ images: [image(1)], languages: ["en"], documentType: "statement" })).rejects.toMatchObject({ code: "init_timeout" });
    expect(workers[0].terminated).toBe(true);
  });

  it("a page that hangs times out: the Worker is ended, later pages fail too, the output is marked as an engine fault", async () => {
    let calls = 0;
    const ocr = engine(deps({ decode: async () => { calls += 1; return calls === 1 ? new Promise(() => undefined) : white; } }), { limits: { page: 1_000 } });
    const output = await ocr.recognize({ images: [image(1), image(2)], languages: ["en"], documentType: "statement" });
    expect(output.errors.map((e) => [e.page, e.code, e.native])).toEqual([[1, "recognition_failed", "onnx_timeout"], [2, "recognition_failed", "onnx_timeout"]]);
    expect(output.health).toBe("fault");
    expect(workers[0].terminated).toBe(true);
    // The next document starts a fresh Worker.
    const again = await ocr.recognize({ images: [image(3)], languages: ["en"], documentType: "statement" });
    expect(again.errors).toEqual([]);
    expect(workers).toHaveLength(2);
  });

  it("page problems are page errors: undecodable HEIC is unsupported_format, other undecodable bytes decode_failed, oversized pixels too_large", async () => {
    const ocr = engine(deps({ decode: async (bytes) => {
      if (bytes[3] === 3) return { rgba: new Uint8Array(4), width: 10_000, height: 10_000 };
      throw new Error("undecodable");
    } }));
    const output = await ocr.recognize({ images: [image(1, "heic"), image(2, "png"), image(3, "png")], languages: ["en"], documentType: "receipt" });
    expect(output.errors.map((e) => [e.page, e.code])).toEqual([[1, "unsupported_format"], [2, "decode_failed"], [3, "too_large"]]);
    expect(output.unsupported).toContain("format:heic");
    expect(output.health).toBeUndefined(); // the engine is fine; the pages were not
    expect(workers).toHaveLength(1);
    expect(workers[0].terminated).toBe(false);
  });

  it("cancel() and the request's signal stop at once: the running Worker is ended and the rest of the pages are cancelled", async () => {
    let release: (() => void) | null = null;
    const ocr = engine(deps({ decode: () => new Promise((resolve) => { release = () => resolve(white); }) }));
    const running = ocr.recognize({ images: [image(1), image(2)], languages: ["en"], documentType: "statement" });
    await vi.waitFor(() => expect(release).not.toBeNull());
    await ocr.cancel!();
    const output = await running;
    expect(output.errors.map((e) => [e.page, e.code])).toEqual([[1, "cancelled"], [2, "cancelled"]]);
    expect(workers[0].terminated).toBe(true);

    const controller = new AbortController();
    controller.abort();
    const aborted = await ocr.recognize({ images: [image(1)], languages: ["en"], documentType: "statement", signal: controller.signal });
    expect(aborted.errors.map((e) => [e.page, e.code])).toEqual([[1, "cancelled"]]);
    expect(workers).toHaveLength(1); // an already-cancelled request starts nothing
  });

  it("a load cancelled by the request's signal rejects as an AbortError", async () => {
    const controller = new AbortController();
    const ocr = engine(deps({ runtime: () => new Promise(() => undefined) }));
    const loading = ocr.recognize({ images: [image(1)], languages: ["en"], documentType: "statement", signal: controller.signal }).catch((error: unknown) => error);
    await vi.waitFor(() => expect(workers[0]?.received.length).toBe(1));
    controller.abort();
    const error = await loading;
    expect(error).toBeInstanceOf(OcrEngineError);
    expect((error as OcrEngineError).code).toBe("cancelled");
    expect((error as OcrEngineError).name).toBe("AbortError");
    expect(workers[0].terminated).toBe(true);
  });

  it("documents are read one after another, never two at once in the Worker", async () => {
    const order: string[] = [];
    const ocr = engine(deps({ decode: async (bytes) => { order.push(`start ${bytes[3]}`); await new Promise((resolve) => setTimeout(resolve, 10)); order.push(`end ${bytes[3]}`); return white; } }));
    await Promise.all([
      ocr.recognize({ images: [image(1)], languages: ["en"], documentType: "statement" }),
      ocr.recognize({ images: [image(2)], languages: ["en"], documentType: "statement" }),
    ]);
    expect(order).toEqual(["start 1", "end 1", "start 2", "end 2"]);
  });
});

describe("PP-OCRv6 engine: page orientation (Stage F3)", () => {
  /** Five text lines: tall columns when the page is landscape (sideways text), wide rows otherwise; `vote` scripts the 0/180 classifier per crop. */
  function oriented(vote: (crop: number) => number): Omit<OnnxWorkerDeps, "post"> {
    const base = deps();
    return {
      ...base,
      runtime: async () => ({
        version: "test",
        tensor: (data, dims) => ({ data, dims }),
        createSession: async (model) => {
          const kind = new TextDecoder().decode(model) as "det" | "cls" | "rec";
          if (kind === "rec") return session("rec");
          if (kind === "cls") return { inputNames: ["x"], outputNames: ["y"], run: async (feeds) => {
            const n = (feeds.x as { dims: number[] }).dims[0];
            return { y: { data: new Float32Array(n * 2).map((_, i) => (i % 2 ? vote(Math.floor(i / 2)) : 1 - vote(Math.floor(i / 2)))), dims: [n, 2] } };
          } };
          return { inputNames: ["x"], outputNames: ["y"], run: async (feeds) => {
            const [, , h, w] = (feeds.x as { dims: number[] }).dims;
            const map = new Float32Array(w * h);
            for (let k = 0; k < 5; k += 1) {
              if (h < w) for (let y = Math.round(h * 0.1); y < Math.round(h * 0.8); y += 1) for (let x = 40 + k * 60; x < 60 + k * 60; x += 1) map[y * w + x] = 0.9;
              else for (let y = 40 + k * 60; y < 60 + k * 60; y += 1) for (let x = Math.round(w * 0.1); x < Math.round(w * 0.8); x += 1) map[y * w + x] = 0.9;
            }
            return { y: { data: map, dims: [1, 1, h, w] } };
          } };
        },
      }),
    };
  }
  const landscape = { rgba: new Uint8Array(1200 * 800 * 4).fill(255), width: 1200, height: 800 };

  it("a sideways page comes back upright: rotation set, width and height swapped, nothing to review for orientation", async () => {
    const ocr = engine({ ...oriented(() => 0.02), decode: async () => landscape });
    const output = await ocr.recognize({ images: [image(1)], languages: ["en"], documentType: "statement" });
    expect(output.pages[0]).toMatchObject({ rotation: 270, width: 800, height: 1200 });
    expect(output.pages[0].lines).toHaveLength(5);
    expect(output.pages[0]).not.toHaveProperty("orientationUncertain");
    expect(output.warnings ?? []).not.toContain("orientation_uncertain");
  });

  it("split orientation evidence: the page is marked, sent for a second reading and warned about (v2); unverified on the v1 face", async () => {
    const split = oriented((crop) => (crop % 2 === 0 ? 0.99 : 0.01));
    const output = await engine(split).recognize({ images: [image(1)], languages: ["en"], documentType: "statement" });
    expect(output.pages[0]).toMatchObject({ rotation: 0, orientationUncertain: true });
    expect(output.reread).toEqual([1]);
    expect(output.warnings).toContain("orientation_uncertain");
    const legacy = ppocrV6SmallEngine({ assetBase: "./", documentUrl: "https://app.example.test/index.html", createWorker: () => inProcessWorker(split) });
    const v1 = await legacy.recognize({ images: [image(1)], languages: ["en"] }) as { warnings?: string[]; pages: Array<{ orientationUncertain?: boolean }> };
    expect(v1.pages[0].orientationUncertain).toBe(true);
    expect(v1.warnings).toEqual(expect.arrayContaining(["orientation_uncertain", "unverified_reading"]));
  });
});

describe("PP-OCRv6 engine: blurred decimal point (Stage F A4)", () => {
  // The page read gives "424-24"; the sharpened views read "424.24" (scripted by call count).
  const dictionary = "4\n2\n-\n.";
  function blurred(): Omit<OnnxWorkerDeps, "post"> {
    let recCalls = 0;
    const base = deps();
    return {
      ...base,
      fetchAsset: async (url) => (url.endsWith(PPOCR_MODEL_FILES.dictionary) ? new TextEncoder().encode(dictionary) : base.fetchAsset(url)),
      runtime: async (assetUrl) => {
        const runtime = await base.runtime(assetUrl);
        return {
          ...runtime,
          createSession: async (model) => {
            if (new TextDecoder().decode(model) !== "rec") return runtime.createSession(model);
            return { inputNames: ["x"], outputNames: ["y"], run: async (feeds) => {
              const n = (feeds.x as { dims: number[] }).dims[0];
              recCalls += 1;
              const text = recCalls === 1 ? [1, 2, 1, 3, 2, 1] : [1, 2, 1, 4, 2, 1];
              const classes = 1 + 4 + 1;
              const data = new Float32Array(n * text.length * classes);
              for (let k = 0; k < n; k += 1) text.forEach((best, step) => { data[(k * text.length + step) * classes + best] = 0.95; });
              return { y: { data, dims: [n, text.length, classes] } };
            } } satisfies OrtSessionLike;
          },
        };
      },
    };
  }

  it("a recovered amount stays reviewable: confidence below 0.9 and the warning decimal_recovered (v2 and v1)", async () => {
    const output = await engine(blurred()).recognize({ images: [image(1)], languages: ["en"], documentType: "statement" });
    expect(output.pages[0].lines[0].text).toBe("424.24");
    expect(output.pages[0].lines[0].confidence).toBeLessThan(0.9);
    expect(output.pages[0].lines[0].words.every((word) => (word.confidence ?? 1) < 0.9)).toBe(true);
    expect(output.warnings).toContain("decimal_recovered");
    const legacy = ppocrV6SmallEngine({ assetBase: "./", documentUrl: "https://app.example.test/index.html", createWorker: () => inProcessWorker(blurred()) });
    const v1 = await legacy.recognize({ images: [image(1)], languages: ["en"] }) as { warnings?: string[] };
    expect(v1.warnings).toContain("decimal_recovered");
  });

  it("a page without a candidate carries no recovery warning", async () => {
    const output = await engine().recognize({ images: [image(1)], languages: ["en"], documentType: "statement" });
    expect(output.warnings ?? []).not.toContain("decimal_recovered");
  });
});
