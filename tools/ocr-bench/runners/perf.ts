// Latency and resource runner for the SHIPPED PP-OCRv6 Worker (Stage F, Agent C; driver: bench/perf.py).
// It drives the real Worker message handler (clients/universal/src/services/ocr/onnx/workerCore.ts) with
// the shipped runtime (ortRuntime.ts: onnxruntime-web extern-wasm build, ONE thread, no proxy), so every
// byte between "load" and the "page" answer is product code. Only the platform parts differ from the
// app: assets are read from disk instead of fetched, and images are decoded with pngjs/jpeg-js instead of
// createImageBitmap + OffscreenCanvas (decode time is reported separately for that reason).
//
//   node onnx/perf-runner.mjs <jobs.json> [--models <dir>]
//
// stdout, one JSON object per line:
//   {"type":"load", ms:{runtime,det,cls,rec,dict,total}, since_start_ms, mem, cpu_ms}
//   {"type":"page", id, page, index, ms, decode_ms, timing, lines, mem, cpu_ms, rss_peak_mb}
//   {"type":"done", total_ms, rss_peak_mb, cpu_ms}
// `index` counts pages in this process (0 = the first page after the load, i.e. "first page");
// `mem` is process.memoryUsage() in MB after the page; `cpu_ms` is user+system CPU of the step.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PPOCR_MODEL_FILES } from "@ocr-onnx/assetNames";
import { createOrtRuntime } from "@ocr-onnx/ortRuntime";
import { createOnnxWorkerHandler, OnnxDecodeTooLarge, type OnnxRuntime, type OnnxWorkerResponse } from "@ocr-onnx/workerCore";
import { decode } from "./image";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const MODELS = flag("models", join(HERE, "models"));
const WASM = `${join(HERE, "node_modules/onnxruntime-web/dist")}/`;
const MAX_PIXELS = Number(flag("max-pixels", "40000000"));

const mb = (bytes: number) => Math.round((bytes / 1e6) * 10) / 10;
function mem() {
  const m = process.memoryUsage();
  return { rss: mb(m.rss), heapUsed: mb(m.heapUsed), external: mb(m.external), arrayBuffers: mb(m.arrayBuffers) };
}
// libuv reports ru_maxrss in kilobytes on every platform (it divides macOS's bytes by 1024).
const peakMb = () => Math.round(process.resourceUsage().maxRSS / 1000);
const cpuMs = (since: NodeJS.CpuUsage) => { const d = process.cpuUsage(since); return Math.round((d.user + d.system) / 1000); };
const emit = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

/**
 * Lab only (the native-runtime assessment, RESULTS.md §14): OCR_PERF_BACKEND=node swaps the shipped wasm runtime for
 * onnxruntime-node (native CPU EP) with OCR_PERF_THREADS intra-op threads (default 1); the pipeline is unchanged.
 */
async function nativeRuntime(): Promise<OnnxRuntime> {
  const ort = await import("onnxruntime-node");
  const threads = Number(process.env.OCR_PERF_THREADS || "1");
  return {
    version: `onnxruntime-node (native, ${threads} thread)`,
    createSession: (model) => ort.InferenceSession.create(model, { executionProviders: ["cpu"], intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: "all" }) as never,
    tensor: (data, dims) => new ort.Tensor("float32", data, dims),
  };
}

const loadMs: Record<string, number> = {};
let lastDecodeMs = 0;
let answer: OnnxWorkerResponse | null = null;
const handle = createOnnxWorkerHandler({
  async runtime(assetUrl) {
    void assetUrl; // the app's wasm comes from its ocr/onnx/ assets; here from the package's dist (same 1.31.1 files)
    const t0 = performance.now();
    const runtime: OnnxRuntime = process.env.OCR_PERF_BACKEND === "node" ? await nativeRuntime() : await createOrtRuntime(WASM);
    loadMs.runtime = performance.now() - t0;
    const kinds = ["det", "cls", "rec"];
    let n = 0;
    return {
      ...runtime,
      async createSession(model) {
        const kind = kinds[n++] ?? `extra${n}`;
        const t1 = performance.now();
        const session = await runtime.createSession(model);
        loadMs[kind] = performance.now() - t1;
        return session;
      },
    };
  },
  async fetchAsset(url) {
    const name = url.slice(url.lastIndexOf("/") + 1);
    const t0 = performance.now();
    const bytes = new Uint8Array(readFileSync(join(MODELS, name)));
    if (name === PPOCR_MODEL_FILES.dictionary) loadMs.dict = performance.now() - t0;
    return bytes;
  },
  async decode(bytes, maxPixels) {
    const t0 = performance.now();
    const image = decode(bytes);
    lastDecodeMs = performance.now() - t0;
    if (image.width * image.height > maxPixels) throw new OnnxDecodeTooLarge();
    return { rgba: image.data, width: image.width, height: image.height };
  },
  post(message) { answer = message; },
});

const sinceStart = performance.now(); // performance.now() is relative to process start (timeOrigin)
const cpu0 = process.cpuUsage();
const t0 = performance.now();
await handle({ type: "load", base: "file:///bench/" });
const loadAnswer = answer as OnnxWorkerResponse | null;
if (!loadAnswer || loadAnswer.type !== "ready") { emit({ type: "error", stage: "load", answer: loadAnswer }); process.exit(2); }
emit({ type: "load", ms: { ...Object.fromEntries(Object.entries(loadMs).map(([k, v]) => [k, Math.round(v)])), total: Math.round(performance.now() - t0) },
  since_start_ms: Math.round(sinceStart), mem: mem(), cpu_ms: cpuMs(cpu0), rss_peak_mb: peakMb() });

let index = 0;
let id = 1;
for (const job of JSON.parse(readFileSync(args[0], "utf8")) as Array<{ id: string; files: string[] }>) {
  for (const [p, file] of job.files.entries()) {
    const bytes = new Uint8Array(readFileSync(file));
    const c0 = process.cpuUsage();
    const s0 = performance.now();
    answer = null;
    await handle({ type: "page", id: id++, bytes, maxPixels: MAX_PIXELS });
    const ms = performance.now() - s0;
    const a = answer as OnnxWorkerResponse | null;
    emit({ type: "page", id: job.id, page: p + 1, index: index++, ms: Math.round(ms), decode_ms: Math.round(lastDecodeMs), cpu_ms: cpuMs(c0), mem: mem(), rss_peak_mb: peakMb(),
      ...(a && a.type === "page" ? { timing: Object.fromEntries(Object.entries(a.timing).map(([k, v]) => [k, Math.round(v as number)])), lines: a.lines.length, rotation: a.rotation ?? 0,
        texts: process.env.OCR_PERF_TEXTS === "1" ? a.lines.map((l) => l.text) : undefined } : { failed: a }) });
  }
}
emit({ type: "done", total_ms: Math.round(performance.now() - t0), rss_peak_mb: peakMb(), cpu_ms: cpuMs(cpu0) });
