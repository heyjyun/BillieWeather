// Runs the PRODUCT pipeline (clients/universal/src/services/ocr/onnx/pipeline.ts) in Node over benchmark jobs,
// so the shipped pre/post-processing is scored by the same harness as every other engine.
//   node onnx/product-runner.mjs <jobs.json> --backend node|wasm [--threads 4] [--max-side 1536]
// OCR_BENCH_ORIENT=0 / OCR_BENCH_FLATTEN=0 / OCR_BENCH_RECOVER=0 switch off page orientation (Stage F3) / flattening of bent
// lines (Stage F A5) / blurred decimal recovery (Stage F A4).
// --backend wasm is the shipped configuration exactly (src/services/ocr/onnx/ortRuntime.ts: ORT Web's
// extern-wasm build, ONE thread, no proxy worker); --threads applies to the native node backend only.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ctcAlphabet, recognizePage, rgbaToBgr, type OrtSessionLike } from "../../../clients/universal/src/services/ocr/onnx/pipeline";
import { createOrtRuntime } from "../../../clients/universal/src/services/ocr/onnx/ortRuntime";
import { decode } from "./image";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const MODELS = join(HERE, "models");
const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const backend = flag("backend", "node");
const threads = Number(flag("threads", "4"));
const maxSide = Number(flag("max-side", "1536"));
let load: (name: string) => Promise<OrtSessionLike>;
let tensor: (data: Float32Array, dims: number[]) => unknown;
if (backend === "node") {
  const ort = await import("onnxruntime-node");
  const options = { executionProviders: ["cpu"], intraOpNumThreads: threads, interOpNumThreads: 1, enableCpuMemArena: false };
  load = (name) => ort.InferenceSession.create(new Uint8Array(readFileSync(join(MODELS, name))), options) as unknown as Promise<OrtSessionLike>;
  tensor = (data, dims) => new ort.Tensor("float32", data, dims);
} else {
  const runtime = await createOrtRuntime(`${join(HERE, "node_modules/onnxruntime-web/dist")}/`);
  load = (name) => runtime.createSession(new Uint8Array(readFileSync(join(MODELS, name))));
  tensor = runtime.tensor;
}
// OCR_BENCH_REC: lab only, another recogniser from tools/ocr-bench/models (e.g. korean_PP-OCRv5_rec_mobile); the app ships PP-OCRv6_rec_small.
const REC = process.env.OCR_BENCH_REC || "PP-OCRv6_rec_small";
const started = performance.now();
const models = { detector: await load("PP-OCRv6_det_small.onnx"), classifier: await load("ch_ppocr_mobile_v2.0_cls_mobile.onnx"), recognizer: await load(`${REC}.onnx`),
  alphabet: ctcAlphabet(readFileSync(join(MODELS, `${REC}.dict.txt`), "utf8")) };
const loadMs = performance.now() - started;
for (const job of JSON.parse(readFileSync(args[0], "utf8")) as Array<{ id: string; files: string[] }>) {
  const t0 = performance.now();
  const pages: unknown[] = []; const errors: unknown[] = []; const timing: unknown[] = [];
  for (const [i, file] of job.files.entries()) {
    try {
      const rgba = decode(new Uint8Array(readFileSync(file)));
      const result = await recognizePage(rgbaToBgr(rgba.data, rgba.width, rgba.height), models, tensor, { maxSide, orient: process.env.OCR_BENCH_ORIENT !== "0", recover: process.env.OCR_BENCH_RECOVER !== "0", flatten: process.env.OCR_BENCH_FLATTEN !== "0" });
      // the upright frame: width/height swap after a quarter turn (page orientation, Stage F3)
      pages.push({ page: i + 1, width: result.width, height: result.height, rotation: result.rotation, skew: result.skew, orientationUncertain: result.orientation.uncertain, ...(result.flatten ? { flatten: result.flatten } : {}), lines: result.lines.map((line) => {
        const xs = line.polygon.map((p) => p[0]); const ys = line.polygon.map((p) => p[1]);
        return { text: line.text, conf: line.confidence, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], ...(line.recovery ? { recovery: line.recovery } : {}) };
      }) });
      timing.push(result.timing);
    } catch (error) {
      errors.push({ page: i + 1, code: error instanceof Error && error.message === "undecodable" ? "decode_failed" : "recognition_failed", message: String(error).slice(0, 200) });
    }
  }
  process.stdout.write(`${JSON.stringify({ id: job.id, ms: performance.now() - t0, load_ms: loadMs, pages, errors, timing })}\n`);
}
