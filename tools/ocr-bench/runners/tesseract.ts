// Tesseract.js exactly as the app uses it: the app's adapter (clients/universal/src/services/ocr/
// tesseractEngine.ts), tesseract.js 7 from clients/universal/node_modules and the model files the app
// ships (OCR_ASSETS in clients/universal/ocrAssets.ts). Bundled by bench/build_runners.sh with esbuild.
//
//   node build/tesseract-runner.mjs <jobs.json> [--rotate]
// jobs.json: [{id, files: [absolute image paths]}]. Prints one JSON line per document:
//   {id, ms, pages, errors, unsupported, variants?}
// --rotate supplies the quarter-turn probe the WebView gets from a canvas, here with pngjs/jpeg-js
// (the Node test harness of the app has no canvas, so the app's own Node test runs without it).
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { tesseractEngine } from "../../../clients/universal/src/services/ocr/tesseractEngine";
import { OCR_ASSETS } from "../../../clients/universal/ocrAssets";
import { decode, encodePng, rotate } from "./image";

const require = createRequire(import.meta.url);
const NODE_WORKER = join(dirname(require.resolve("tesseract.js/package.json")), "src/worker-script/node/index.js");

const [jobsPath, ...flags] = process.argv.slice(2);
const jobs = JSON.parse(readFileSync(jobsPath, "utf8")) as Array<{ id: string; files: string[] }>;
const lang = mkdtempSync(join(tmpdir(), "bench-tess-lang-"));
for (const [name, path] of Object.entries(OCR_ASSETS)) if (name.startsWith("ocr/lang/")) symlinkSync(path, join(lang, name.slice("ocr/lang/".length)));
const rotateFn = flags.includes("--rotate")
  ? async (image: { bytes: Uint8Array }, degrees: 90 | 180 | 270) => encodePng(rotate(decode(image.bytes), degrees))
  : undefined;
const engine = tesseractEngine({ workerPath: NODE_WORKER, corePath: "node:tesseract.js-core", langPath: lang, cacheMethod: "none", rotate: rotateFn as never });

for (const job of jobs) {
  const images = job.files.map((file, index) => ({ page: index + 1, bytes: new Uint8Array(readFileSync(file)), kind: (file.endsWith(".jpg") ? "jpeg" : "png") as "jpeg" | "png" }));
  const started = performance.now();
  let out: Record<string, unknown>;
  try {
    const result = await engine.recognize({ images, languages: ["en", "zh-Hans", "zh-Hant"] });
    out = { id: job.id, ms: performance.now() - started, pages: result.pages, errors: result.errors, unsupported: result.unsupported, variants: result.scriptVariants ?? null };
  } catch (error) {
    out = { id: job.id, ms: performance.now() - started, pages: [], errors: [{ code: "exception", message: String(error) }] };
  }
  process.stdout.write(`${JSON.stringify(out)}\n`);
}
rmSync(lang, { recursive: true, force: true });
