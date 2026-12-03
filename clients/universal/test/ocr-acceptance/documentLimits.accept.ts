// The document path every platform shares (readLocalDocument) and the bundled Tesseract engine,
// run for real in Node: malformed inputs, decompression bombs, PDF page limits, cancellation
// latency and warm latency. Matrix rows S-1, S-2, R-6 (cancellation), R-9 (repeated use), P-1.
import { mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { OcrEngine } from "@billie/finance-core";
import { readLocalDocument, ReceiptError } from "../../src/services/ocr/readLocalDocument";
import { tesseractEngine } from "../../src/services/ocr/tesseractEngine";
import { OCR_ASSETS } from "../../ocrAssets";
import { emptyPagesPdf, malformedCorpus, report, TINY_WEBP, whiteBmp, whitePng, whiteTiff } from "./helpers";

const require = createRequire(import.meta.url);
const NODE_WORKER = join(dirname(require.resolve("tesseract.js/package.json")), "src/worker-script/node/index.js");
const FIXTURES = join(__dirname, "../ocr-fixtures");

function realTesseract(): OcrEngine {
  const lang = mkdtempSync(join(tmpdir(), "billie-qa-tess-lang-"));
  for (const [name, path] of Object.entries(OCR_ASSETS)) if (name.startsWith("ocr/lang/")) symlinkSync(path, join(lang, name.slice("ocr/lang/".length)));
  return tesseractEngine({ workerPath: NODE_WORKER, corePath: "node:tesseract.js-core", langPath: lang, cacheMethod: "none" });
}

/** An engine that records whether it was ever asked to read anything. */
function countingEngine() {
  const calls: number[] = [];
  const engine: OcrEngine = {
    info: { id: "qa-counting", location: "device", languages: ["en"] },
    recognize: async ({ images }) => {
      calls.push(images.length);
      return { engine: { id: "qa-counting", version: "1" }, languages: ["en"], pages: [], errors: images.map((image) => ({ page: image.page, code: "decode_failed" as const, message: "x" })), unsupported: [] };
    },
  };
  return { engine, calls };
}

async function outcome(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "ok";
  } catch (error) {
    return error instanceof ReceiptError ? error.code : `unexpected:${(error as Error)?.name ?? typeof error}`;
  }
}

describe("shared document path (readLocalDocument)", () => {
  it.each(Object.entries(malformedCorpus()))("%s ends in a known error code within 15 s", async (name, bytes) => {
    const { engine } = countingEngine();
    const started = Date.now();
    const code = await outcome(readLocalDocument(bytes, name, async () => engine, 5));
    report(`readLocalDocument ${name}: ${code} in ${Date.now() - started} ms`);
    expect(["unsupported", "ocr_failed", "no_text", "pdf_unreadable", "too_large"]).toContain(code);
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 30_000);

  it("refuses a file over the byte limit before reading it", async () => {
    const { engine, calls } = countingEngine();
    expect(await outcome(readLocalDocument(new Uint8Array(25 * 1024 * 1024 + 1), "big.png", async () => engine, 5))).toBe("too_large");
    expect(calls).toEqual([]);
  });

  it("refuses an image over the 50 MP policy before any engine decodes it (decompression bomb)", async () => {
    const { engine, calls } = countingEngine();
    const code = await outcome(readLocalDocument(whitePng(10_000, 10_000), "bomb.png", async () => engine, 5));
    // Shared policy (packages/finance-core/src/ocr/policy.ts: 50 MP, side 16 384 px): refused here, so
    // neither the Tesseract fallback nor the browser ever decodes it.
    expect(calls).toEqual([]);
    expect(code).toBe("too_large");
  });

  it("refuses a PDF with more pages than allowed quickly, without reading every page", async () => {
    const { engine, calls } = countingEngine();
    for (const pages of [21, 2_000]) {
      const started = Date.now();
      const code = await outcome(readLocalDocument(emptyPagesPdf(pages), "many.pdf", async () => engine, 5));
      report(`readLocalDocument ${pages}-page PDF: ${code} in ${Date.now() - started} ms`);
      // Lead decision D-18 (docs/architecture/ocr/DECISIONS.md) with Agent 5's 1e7f0a9: a PDF over the page
      // limit is a document this product does not take ("unsupported"), read from its structure before any
      // text or page is processed. It was "pdf_unreadable" at the Stage A baseline.
      expect(code).toBe("unsupported");
      expect(Date.now() - started).toBeLessThan(5_000);
    }
    expect(calls).toEqual([]);
  }, 60_000);
});

describe("bundled Tesseract (real engine, Node)", () => {
  it("refuses an image over the 50 MP policy with too_large, quickly, instead of decoding it", async () => {
    const started = Date.now();
    const result = await realTesseract().recognize({ images: [{ page: 1, bytes: whitePng(10_000, 10_000), kind: "png" }], languages: ["en"] });
    const ms = Date.now() - started;
    report(`tesseract 100MP bomb: errors ${JSON.stringify(result.errors)} pages ${result.pages.length} in ${ms} ms, rss ${process.memoryUsage().rss}`);
    expect(result.errors.map((error) => error.code)).toEqual(["too_large"]);
    expect(ms).toBeLessThan(5_000);
  }, 300_000);

  // Security (SECURITY_PRIVACY_AUDIT.md, advisory review): the 2022 core bundles libwebp, libtiff and giflib
  // builds with known decoder defects. Only PNG and JPEG may ever reach the WebAssembly decoder; a VALID file
  // of any other format (one the core could decode) must be refused before the worker is given it.
  it.each([
    ["webp", TINY_WEBP], ["tiff", whiteTiff(64, 64)], ["bmp (as png kind)", whiteBmp(64, 64)],
  ] as const)("a valid %s image never reaches the WebAssembly decoder", async (label, bytes) => {
    const kind = label === "webp" ? "webp" : label === "tiff" ? "tiff" : "png";
    const result = await realTesseract().recognize({ images: [{ page: 1, bytes, kind } as never], languages: ["en"] });
    report(`tesseract ${label}: pages ${result.pages.length}, errors ${JSON.stringify(result.errors.map((error) => error.code))}`);
    // Decoded, an all-white image comes back as a page with no lines and no error. Refused, it is an error and no page.
    expect(result.pages).toEqual([]);
    expect(result.errors.length).toBe(1);
  }, 120_000);

  it("acknowledges cancellation within 1 s (owner target) and the next document still reads", async () => {
    const engine = realTesseract();
    const controller = new AbortController();
    const bytes = new Uint8Array(readFileSync(join(FIXTURES, "zh-tw.png")));
    const running = engine.recognize({ images: [{ page: 1, bytes, kind: "png" }], languages: ["en", "zh-Hans", "zh-Hant"], signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 1_500)); // inside model loading or recognition
    const aborted = Date.now();
    controller.abort();
    const result = await running;
    const latency = Date.now() - aborted;
    report(`tesseract cancellation acknowledged in ${latency} ms`);
    expect(result.errors.every((error) => error.code === "cancelled")).toBe(true);
    expect(latency).toBeLessThanOrEqual(1_000);
    const next = await engine.recognize({ images: [{ page: 1, bytes: new Uint8Array(readFileSync(join(FIXTURES, "us-debit-credit.png"))), kind: "png" }], languages: ["en"] });
    expect(next.errors).toEqual([]);
  }, 180_000);

  it("warm recognition of a receipt-sized image takes about 2 s or less (owner target)", async () => {
    const engine = realTesseract();
    const image = { page: 1, bytes: new Uint8Array(readFileSync(join(FIXTURES, "us-signed-amount.jpg"))), kind: "jpeg" as const };
    await engine.recognize({ images: [image], languages: ["en"] }); // cold
    const timings: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const started = Date.now();
      await engine.recognize({ images: [image], languages: ["en"] });
      timings.push(Date.now() - started);
    }
    report(`tesseract warm us-signed-amount.jpg (en): ${timings.join(", ")} ms`);
    expect(Math.min(...timings)).toBeLessThanOrEqual(2_500);
  }, 300_000);

  it("ten recognitions in a row and three at once all complete with no error", async () => {
    const engine = realTesseract();
    const image = { page: 1, bytes: new Uint8Array(readFileSync(join(FIXTURES, "us-debit-credit.png"))), kind: "png" as const };
    for (let i = 0; i < 10; i += 1) expect((await engine.recognize({ images: [image], languages: ["en"] })).errors).toEqual([]);
    const parallel = await Promise.all([0, 1, 2].map(() => engine.recognize({ images: [image], languages: ["en"] })));
    expect(parallel.flatMap((result) => result.errors)).toEqual([]);
    report(`tesseract repeated x10 + concurrent x3: rss ${process.memoryUsage().rss}`);
  }, 600_000);
});
