// Apple Vision entirely unavailable on a Mac: the desktop adapter must still complete OCR with the
// REAL bundled Tesseract (WebAssembly, the model files the app ships) and the real import pipeline.
// Vision's absence is simulated deterministically at the Tauri command, in each way the native side
// can report it (src-tauri/src/ocr/vision_process.rs), plus an IPC call that never answers.
// Prove it needs no network with:
//   sandbox-exec -p '(version 1)(allow default)(deny network*)' npx vitest run test/ocr/visionUnavailable.real.test.ts
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appleVisionDesktopEngine } from "../../src/services/ocr/nativeEngines";
import { tesseractEngine } from "../../src/services/ocr/tesseractEngine";
import { OCR_ASSETS } from "../../vite.config";
import { draftFor, imagesFor, score, TRUTH } from "./realEngine";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const require = createRequire(import.meta.url);
const NODE_WORKER = join(dirname(require.resolve("tesseract.js/package.json")), "src/worker-script/node/index.js");
const dirs: string[] = [];
afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

function tesseract() {
  const lang = mkdtempSync(join(tmpdir(), "billie-novision-lang-"));
  dirs.push(lang);
  for (const [name, path] of Object.entries(OCR_ASSETS)) if (name.startsWith("ocr/lang/")) symlinkSync(path, join(lang, name.slice("ocr/lang/".length)));
  return Promise.resolve(tesseractEngine({ workerPath: NODE_WORKER, corePath: "node:tesseract.js-core", langPath: lang, cacheMethod: "none" }));
}

const MODES: Array<[string, () => Promise<never>]> = [
  ["could not be prepared (engine_unavailable)", () => Promise.reject("engine_unavailable")],
  ["timed out (ocr_timeout)", () => Promise.reject("ocr_timeout")],
  ["crashed on every page (ocr_crashed)", () => Promise.reject("ocr_crashed")],
  ["never answers (the 20 s adapter deadline)", () => new Promise<never>(() => {})],
];

describe("Apple Vision unavailable: the bundled Tesseract completes OCR (real engine)", () => {
  it.each(MODES)("Vision %s: a two-page statement is read in full, nothing wrong is ready", async (_mode, answer) => {
    invoke.mockReset().mockImplementation((command: string) => (command === "ocr_recognize_image" ? answer() : Promise.resolve(undefined)));
    const started = Date.now();
    const result = await appleVisionDesktopEngine(tesseract).recognize({ images: imagesFor("multipage"), languages: ["en", "zh-Hans", "zh-Hant"] });
    const seconds = (Date.now() - started) / 1000;
    expect(result.engine.id).toBe("tesseract-js");
    expect(result.pages.map((page) => page.page)).toEqual([1, 2]);
    expect(result.errors).toEqual([]);
    const s = score("multipage", await draftFor("multipage", result));
    expect(s.wrongButReady).toBe(0);
    expect(s.correctRows).toBe(TRUTH.multipage.rows.length);
    console.info(`[vision unavailable] ${_mode}: ${s.correctRows}/${s.truthRows} rows, ${seconds.toFixed(1)} s`);
  }, 180_000);
});
