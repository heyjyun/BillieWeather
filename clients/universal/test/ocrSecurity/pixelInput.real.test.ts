// REAL Tesseract (tesseract.js 7.0.0 WASM, the shipped models) fed through the pixel-only boundary
// (src/services/ocr/pixelInput.ts): the fixture is decoded by Skia (@napi-rs/canvas, standing in for the
// browser/WebView decoder that the apps use) and Tesseract receives only the BMP written from the pixels.
// Recognition must be as good as with the encoded file. Synthetic fixtures only; skipped without the canvas package.
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PixelDecoder } from "../../src/services/ocr/pixelInput";
import { tesseractEngine } from "../../src/services/ocr/tesseractEngine";
import { TESSERACT_ASSETS } from "../../ocrAssets";
import { draftFor, imagesFor, score } from "../ocr/realEngine";

const require = createRequire(import.meta.url);
const NODE_WORKER = join(dirname(require.resolve("tesseract.js/package.json")), "src/worker-script/node/index.js");
let canvas: { createCanvas(width: number, height: number): { getContext(kind: "2d"): { drawImage(image: unknown, x: number, y: number): void; getImageData(x: number, y: number, w: number, h: number): { width: number; height: number; data: Uint8ClampedArray } } }; loadImage(source: Buffer): Promise<{ width: number; height: number }> } | null = null;
try { canvas = require("@napi-rs/canvas"); } catch { canvas = null; }

const skia: PixelDecoder = async (bytes) => {
  const image = await canvas!.loadImage(Buffer.from(bytes));
  const context = canvas!.createCanvas(image.width, image.height).getContext("2d");
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, image.width, image.height);
};

const lang = mkdtempSync(join(tmpdir(), "billie-f1-lang-"));
for (const [name, path] of Object.entries(TESSERACT_ASSETS)) if (name.startsWith("ocr/lang/")) symlinkSync(path, join(lang, name.slice("ocr/lang/".length)));
afterAll(() => rmSync(lang, { recursive: true, force: true }));
const engine = (pixels?: PixelDecoder) => tesseractEngine({ workerPath: NODE_WORKER, corePath: "node:tesseract.js-core", langPath: lang, cacheMethod: "none", pixels });

// Upright fixtures (Node has no rotation probe), PNG and JPEG, Latin and Chinese.
const CASES = ["us-debit-credit.png", "us-signed-amount.jpg", "zh-cn.png", "zh-tw.png", "us-skew-3.png"] as const;

describe.skipIf(!canvas)(`Tesseract with pixel-only input (real engine, Node)${canvas ? "" : " (SKIPPED: @napi-rs/canvas missing)"}`, () => {
  it.each(CASES)("%s: same recognition quality as the encoded file, nothing wrong marked ready", async (fixture) => {
    const languages = ["en", "zh-Hans", "zh-Hant"];
    const encoded = score(fixture, await draftFor(fixture, await engine().recognize({ images: imagesFor(fixture), languages })));
    const pixelResult = await engine(skia).recognize({ images: imagesFor(fixture), languages });
    expect(pixelResult.errors).toEqual([]);
    const pixels = score(fixture, await draftFor(fixture, pixelResult));
    console.log(`${fixture}: encoded ${encoded.correctRows}/${encoded.truthRows}, pixels ${pixels.correctRows}/${pixels.truthRows}`);
    expect(pixels.wrongButReady).toBe(0);
    expect(pixels.correctRows).toBeGreaterThanOrEqual(encoded.correctRows);
  }, 240_000);
});
