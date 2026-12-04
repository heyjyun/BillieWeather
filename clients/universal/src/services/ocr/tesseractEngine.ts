// Tesseract (WebAssembly, via tesseract.js) as an on-device OCR engine. Used in the browser and
// in Tauri desktop builds without a native engine (Windows WebView2, Linux). Everything it loads
// is shipped with the app and served from the app's own origin (see `ocrAssets` in
// vite.config.ts): the worker script, the WASM core and the eng/chi_sim/chi_tra models.
// tesseract.js falls back to the jsDelivr CDN when corePath/langPath are missing, so this module
// refuses to start without them. Images and recognized text never leave the device.
import { checkOcrImage, OCR_DOCUMENT_POLICY, OCR_LANGUAGES, type OcrElement, type OcrEngine, type OcrImage, type OcrLine, type OcrPage, type OcrResult } from "@billie/finance-core";
import { imageSize } from "./imageSize";
import { toTesseractPixels, type PixelDecoder } from "./pixelInput";

const LANGUAGE_DATA: Record<string, string> = { en: "eng", "zh-Hans": "chi_sim", "zh-Hant": "chi_tra" };
export const TESSERACT_VERSION = "tesseract.js 7.0.0 (tesseract-core 7.0.0, 4.0.0_best_int models)";

export interface TesseractAssets {
  /** URL (browser) or file path (Node tests) of worker.min.js. Unused in Node. */
  workerPath: string;
  /** Directory URL with tesseract-core-*-lstm.wasm.js (browser). Unused in Node. */
  corePath: string;
  /** Directory URL or path with <lang>.traineddata.gz. */
  langPath: string;
  /**
   * Always "none". tesseract.js's own model cache ("write": IndexedDB in browsers, files in Node) is read back
   * before the network and is never re-hashed, so a copy changed by anything with access to the origin's
   * storage would be loaded on every later read (QA D-24). Models are verified on the way in instead: the
   * apps bundle them, browsers get them through the hash-checking service worker (public/ocr-sw.js), and
   * the Rails website through the HTTP cache of its own origin. Any other value is refused.
   */
  cacheMethod: "none";
  /** Rotates images for the quarter-turn probe (needs a canvas); omitted where unavailable. */
  rotate?: (image: OcrImage, degrees: 90 | 180 | 270) => Promise<Uint8Array>;
  /**
   * Pixel-only input (src/services/ocr/pixelInput.ts): when given, every page (and every rotated copy) is
   * decoded by this platform decoder and Tesseract receives a BMP written from the pixels, so the PNG/JPEG
   * decoders compiled into tesseract.js-core (libjpeg 9a, libpng 1.6.38, zlib 1.2.12) never parse document
   * bytes. `null` means "required, but this platform has none": every page is then refused, never sent
   * encoded. The apps and the website always pass it; only Node tests and the benchmark leave it out.
   */
  pixels?: PixelDecoder | null;
}

/** Starting the engine and loading its models (about 20 MB, from the app itself). */
const LOAD_LIMIT_MS = 60_000;
/** One reading of one page. A page takes a few seconds; a stuck worker would otherwise wait forever. */
const PAGE_LIMIT_MS = 90_000;
export const TESSERACT_LIMITS = { load: LOAD_LIMIT_MS, page: PAGE_LIMIT_MS };
/**
 * Pages are checked against the shared document policy (packages/finance-core/src/ocr/policy.ts) from
 * their header, before anything decodes them: a ~100 KB PNG can declare 100 MP and take ~700 MB and tens
 * of seconds to decode. This engine decodes only PNG and JPEG (HEIC is refused below, and formats
 * whose size the header does not give are refused as undecodable), so nothing escapes the check.
 */

/**
 * Asset sets (model path + languages) whose models failed to load in this run. tesseract.js reports a
 * missing or corrupt model only to `errorHandler` and never settles `createWorker`, so the worker it
 * started cannot be stopped; remembering the failure keeps that to one stuck worker per run, and
 * later documents are refused at once instead of after the load limit.
 */
const brokenAssets = new Set<string>();

/** Cancelled or out of time: the worker is stopped, and the promises it still owes never settle. */
class Stopped extends Error {
  constructor(public reason: "cancelled" | "timeout") { super(reason); }
}

function bounded<T>(work: Promise<T>, milliseconds: number, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const finish = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
    const abort = () => { finish(); reject(new Stopped("cancelled")); };
    const timer = setTimeout(() => { finish(); reject(new Stopped("timeout")); }, milliseconds);
    signal?.addEventListener("abort", abort, { once: true });
    work.then((value) => { finish(); resolve(value); }, (error: unknown) => { finish(); reject(error instanceof Error ? error : new Error(String(error))); });
    if (signal?.aborted) abort();
  });
}

interface TesseractWord { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }
interface TesseractLine extends TesseractWord { words: TesseractWord[] }
interface TesseractBlock { paragraphs: Array<{ lines: TesseractLine[] }> }

function element(item: TesseractWord): OcrElement {
  const { x0, y0, x1, y1 } = item.bbox;
  return { text: item.text.trim(), confidence: Number.isFinite(item.confidence) ? Math.min(1, Math.max(0, item.confidence / 100)) : null, x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/u;

/**
 * Tesseract returns Chinese text one glyph per "word". Glyphs of one word sit closer together than
 * half a glyph height; those are joined without a space (a real space keeps them apart).
 */
function joinCjk(words: OcrElement[]): OcrElement[] {
  const out: OcrElement[] = [];
  for (const word of words) {
    const previous = out[out.length - 1];
    const gap = previous ? word.x - (previous.x + previous.width) : Infinity;
    if (previous && CJK.test(previous.text.slice(-1)) && CJK.test(word.text[0]) && gap < Math.max(previous.height, word.height) * 0.5) {
      const right = Math.max(previous.x + previous.width, word.x + word.width);
      const bottom = Math.max(previous.y + previous.height, word.y + word.height);
      const top = Math.min(previous.y, word.y);
      out[out.length - 1] = {
        text: previous.text + word.text, x: previous.x, y: top, width: right - previous.x, height: bottom - top,
        confidence: previous.confidence === null || word.confidence === null ? null : Math.min(previous.confidence, word.confidence),
      };
    } else {
      out.push(word);
    }
  }
  return out;
}

function linesOf(blocks: TesseractBlock[] | null): OcrLine[] {
  return (blocks ?? []).flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines.map((line) => {
    const words = joinCjk(line.words.map(element).filter((word) => word.text !== ""));
    return { ...element(line), text: words.map((word) => word.text).join(" "), words };
  }))).filter((line) => line.text !== "");
}



/**
 * Used to pick the upright orientation: confidence summed over words read confidently (>= 0.7).
 * A sideways page yields many low-confidence garbage words, which must not outweigh fewer clean ones.
 */
function quality(lines: OcrLine[]): number {
  return lines.flatMap((line) => line.words).filter((word) => (word.confidence ?? 0) >= 0.7 && /[\p{L}\p{N}]/u.test(word.text))
    .reduce((sum, word) => sum + (word.confidence ?? 0), 0);
}

export function tesseractEngine(assets: TesseractAssets): OcrEngine {
  if (!assets.corePath || !assets.langPath || !assets.workerPath) throw new Error("Tesseract assets must be local paths; refusing to fall back to a CDN.");
  if (assets.cacheMethod !== "none") throw new Error("Tesseract's model cache is never used: it is read back without verification (QA D-24).");
  return {
    info: { id: "tesseract-js", location: "device", languages: [...OCR_LANGUAGES] },
    async recognize({ images: requested, languages, signal }): Promise<OcrResult> {
      let images = requested;
      const codes = languages.map((language) => LANGUAGE_DATA[language]).filter(Boolean);
      const unsupported = languages.filter((language) => !LANGUAGE_DATA[language]).map((language) => `language:${language}`);
      const result: OcrResult = { engine: { id: "tesseract-js", version: TESSERACT_VERSION }, languages, pages: [], errors: [], unsupported };
      if (!assets.rotate) result.unsupported.push("rotation_detection");
      // Refused from the header, before the engine starts or anything is decoded.
      const oversized = new Set(images.filter((image) => checkOcrImage(image.bytes, OCR_DOCUMENT_POLICY) !== null).map((image) => image.page));
      for (const page of oversized) result.errors.push({ page, code: "too_large", message: "The image has too many pixels." });
      images = images.filter((image) => !oversized.has(image.page));
      if (images.length === 0) return result;
      const { createWorker, OEM } = await import("tesseract.js");
      // Loading chi_sim and chi_tra together makes Tesseract mix the scripts (美团 read as 美團), so
      // each page is read with English + one Chinese model, and re-read with the other only when
      // Chinese text is present; the more confident reading wins.
      const latin = codes.filter((code) => !code.startsWith("chi_"));
      const chinese = codes.filter((code) => code.startsWith("chi_"));
      const sets = chinese.length > 0 ? chinese.map((code) => [...latin, code]) : [latin.length > 0 ? latin : ["eng"]];
      let loaded = sets[0];
      const traditional = new Map<number, OcrPage>();
      const assetKey = `${assets.corePath}|${assets.langPath}|${sets.flat().join("+")}`;
      const unavailable = (page: number) => result.errors.push({ page, code: "engine_unavailable", message: "The text recognition files could not be loaded." });
      if (brokenAssets.has(assetKey)) {
        for (const image of images) unavailable(image.page);
        return result;
      }
      // A model that is missing or corrupt is reported only here (see brokenAssets).
      let failStart: (error: Error) => void = () => undefined;
      const startFailed = new Promise<never>((_resolve, reject) => { failStart = reject; });
      startFailed.catch(() => undefined);
      const starting = createWorker(loaded, OEM.LSTM_ONLY, {
        workerPath: assets.workerPath, corePath: assets.corePath, langPath: assets.langPath, workerBlobURL: false, gzip: true,
        cacheMethod: "none", logger: () => undefined, errorHandler: () => failStart(new Error("load_failed")),
      });
      /** Why nothing more can be read: the worker is stopped once, and the remaining pages say so. */
      let stopped: Stopped["reason"] | null = null;
      const refuse = (page: number) => result.errors.push(stopped === "cancelled" || signal?.aborted
        ? { page, code: "cancelled", message: "Cancelled." } : { page, code: "recognition_failed", message: "Text recognition failed." });
      let worker: Awaited<typeof starting>;
      try {
        worker = await bounded(Promise.race([starting, startFailed]), LOAD_LIMIT_MS, signal);
      } catch (error) {
        // Whenever it does start, it is not left running.
        starting.then((late) => late.terminate(), () => undefined).catch(() => undefined);
        if (error instanceof Error && error.message === "load_failed") {
          brokenAssets.add(assetKey);
          for (const image of images) unavailable(image.page);
          return result;
        }
        stopped = error instanceof Stopped ? error.reason : "timeout";
        for (const image of images) refuse(image.page);
        return result;
      }
      try {
        for (const image of images) {
          if (stopped || signal?.aborted) {
            refuse(image.page);
            continue;
          }
          if (image.kind === "heic") {
            result.errors.push({ page: image.page, code: "unsupported_format", message: "HEIC images cannot be decoded by this engine." });
            result.unsupported.push("format:heic");
            continue;
          }
          try {
            result.pages.push(await recognizePage(image));
          } catch (error) {
            if (error instanceof Stopped) stopped = error.reason;
            refuse(image.page);
          }
        }
      } finally {
        await worker.terminate().catch(() => undefined);
      }
      result.unsupported = [...new Set(result.unsupported)];
      if (traditional.size > 0) {
        // Tesseract cannot tell Simplified from Traditional Chinese reliably: both readings go to the preview.
        result.scriptVariants = { "zh-Hans": result.pages, "zh-Hant": result.pages.map((page) => traditional.get(page.page) ?? page) };
        result.unsupported.push("script_detection:zh");
      }
      return result;

      async function readWith(languagesToLoad: string[], bytes: Uint8Array): Promise<OcrLine[]> {
        if (languagesToLoad.join("+") !== loaded.join("+")) {
          await bounded(worker.reinitialize(languagesToLoad.join("+"), OEM.LSTM_ONLY), LOAD_LIMIT_MS, signal);
          loaded = languagesToLoad;
        }
        const output = await bounded(worker.recognize(bytes as never, {}, { blocks: true, text: false, hocr: false, tsv: false }), PAGE_LIMIT_MS, signal);
        return linesOf((output.data as unknown as { blocks: TesseractBlock[] | null }).blocks);
      }

      /**
       * What Tesseract is given for one image: a BMP written from platform-decoded pixels when the pixel
       * boundary is on, otherwise (Node tests, benchmark) the encoded bytes.
       */
      async function input(bytes: Uint8Array, kind: OcrImage["kind"]): Promise<{ bytes: Uint8Array; width?: number; height?: number }> {
        if (assets.pixels === undefined) return { bytes };
        const decoded = await toTesseractPixels({ bytes, kind }, assets.pixels);
        return { bytes: decoded.bmp, width: decoded.width, height: decoded.height };
      }

      /** Reading with the first model set, plus the Traditional reading when Chinese text is present. */
      async function read(encoded: Uint8Array, kind: OcrImage["kind"]): Promise<{ lines: OcrLine[]; traditional: OcrLine[] | null; width?: number; height?: number }> {
        const { bytes, width, height } = await input(encoded, kind);
        const lines = await readWith(sets[0], bytes);
        const traditionalSet = sets.find((set) => set.includes("chi_tra"));
        if (traditionalSet && traditionalSet !== sets[0] && lines.some((line) => CJK.test(line.text))) return { lines, traditional: await readWith(traditionalSet, bytes), width, height };
        return { lines, traditional: null, width, height };
      }

      async function recognizePage(image: OcrImage): Promise<OcrPage> {
        const header = imageSize(image.bytes);
        if (!header) throw new Error("undecodable");
        let reading = await read(image.bytes, image.kind);
        // The platform applies EXIF orientation, so the decoded sides are the ones the lines refer to.
        const size = reading.width && reading.height ? { width: reading.width, height: reading.height } : header;
        let lines = reading.lines;
        let rotation: OcrPage["rotation"] = 0;
        // A sideways or upside-down page reads poorly: try the other quarter turns and keep the best.
        const confident = lines.length >= 3 && lines.reduce((sum, line) => sum + (line.confidence ?? 0), 0) / lines.length >= 0.75;
        if (!confident && assets.rotate) {
          let best = quality(lines);
          for (const degrees of [90, 180, 270] as const) {
            const candidate = await read(await assets.rotate(image, degrees), "png");
            if (quality(candidate.lines) > best) {
              best = quality(candidate.lines);
              reading = candidate;
              lines = candidate.lines;
              rotation = degrees;
            }
          }
        }
        const swapped = rotation === 90 || rotation === 270;
        const page: OcrPage = { page: image.page, width: swapped ? size.height : size.width, height: swapped ? size.width : size.height, rotation, lines };
        if (reading.traditional) traditional.set(image.page, { ...page, lines: reading.traditional });
        return page;
      }
    },
  };
}
