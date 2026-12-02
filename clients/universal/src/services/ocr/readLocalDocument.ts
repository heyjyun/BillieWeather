import { checkOcrImage, checkOcrPageCount, detectImage, isPdf, OCR_LANGUAGES, parseOcrResult, type OcrDocumentType, type OcrEngine, type OcrLine, type OcrPage, type ReceiptLine } from "@billie/finance-core";

/** Larger files are refused before anything is read (a receipt photo is a few MB). */
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
/** Pages with at least this many non-space characters have a usable text layer (as in ocr/pdfRaster.ts). */
const MIN_PDF_TEXT = 8;

export type ReceiptErrorCode = "too_large" | "unsupported" | "ocr_unavailable" | "ocr_failed" | "cancelled" | "no_text" | "pdf_unreadable";

export class ReceiptError extends Error {
  constructor(public code: ReceiptErrorCode) {
    super(code);
    this.name = "ReceiptError";
  }
}

export interface RecognizedReceipt {
  lines: ReceiptLine[];
  /** OCR engine id ("apple-vision", "mlkit-text-v2", "tesseract-…"), "pdf-text" for a PDF's text layer, "manual" when typed. */
  engine: string;
  source: "image" | "pdf_text" | "pdf_scanned" | "manual";
  /** Pages read (1 for an image). */
  pages?: number;
}

/**
 * Progress of one recognition, for an honest status line. Emitted by this module (stages, pages) and
 * forwarded from the OCR layer when it reports them: an engine (or Agent 4's orchestrator facade) may
 * call `onEvent` from the `recognize` request with `{ type: "fallback" }` when it switches to another
 * engine, and `{ type: "engine", id, version }` for the diagnostics disclosure. Engines that do not
 * know `onEvent` simply ignore it. Never carries document content.
 */
export type RecognitionEvent =
  | { type: "stage"; stage: "reading" | "identifying" | "preparing" }
  | { type: "page"; page: number; total: number }
  | { type: "fallback" }
  | { type: "engine"; id: string; version?: string };
export type RecognitionListener = (event: RecognitionEvent) => void;

/** Accepts only well-formed events from an engine; anything else is dropped. */
function forwardEngineEvent(onEvent: RecognitionListener | undefined, raw: unknown): void {
  if (!onEvent || !raw || typeof raw !== "object") return;
  const event = raw as Record<string, unknown>;
  if (event.type === "fallback") onEvent({ type: "fallback" });
  else if (event.type === "engine" && typeof event.id === "string" && /^[a-z0-9][a-z0-9._-]{0,39}$/.test(event.id)) {
    onEvent({ type: "engine", id: event.id, ...(typeof event.version === "string" ? { version: event.version.slice(0, 40) } : {}) });
  }
}

/**
 * Engines may return the label and the amount of one printed row as two observations ("TOTAL" on the
 * left, "48.60" on the right; Apple Vision does). Lines whose vertical centres are within half a line
 * height are one row: joined left to right, with the lowest confidence of its parts.
 */
export function receiptLinesFromPages(pages: readonly OcrPage[]): ReceiptLine[] {
  const out: ReceiptLine[] = [];
  for (const page of [...pages].sort((a, b) => a.page - b.page)) {
    const lines = page.lines.filter((line) => line.text.trim() !== "").sort((a, b) => a.y + a.height / 2 - (b.y + b.height / 2) || a.x - b.x);
    const rows: OcrLine[][] = [];
    for (const line of lines) {
      const row = rows[rows.length - 1];
      const centre = line.y + line.height / 2;
      if (row) {
        const first = row[0];
        const tolerance = Math.max(2, Math.min(first.height, line.height) / 2);
        if (Math.abs(first.y + first.height / 2 - centre) <= tolerance) {
          row.push(line);
          continue;
        }
      }
      rows.push([line]);
    }
    for (const row of rows) {
      row.sort((a, b) => a.x - b.x);
      const known = row.map((line) => line.confidence).filter((value): value is number => value !== null);
      out.push({ text: row.map((line) => line.text.trim()).join("   "), confidence: known.length === row.length ? Math.min(...known) : known.length > 0 ? Math.min(...known) : null });
    }
  }
  return out;
}

async function recognizeImages(images: Array<{ page: number; bytes: Uint8Array; kind: "png" | "jpeg" | "heic" | "webp" | "tiff" }>, engine: OcrEngine | null, signal?: AbortSignal, onEvent?: RecognitionListener): Promise<{ lines: ReceiptLine[]; engine: string }> {
  if (!engine || engine.info.location !== "device") throw new ReceiptError("ocr_unavailable");
  // No engine is handed an image the shared policy refuses (a rendered PDF page included).
  if (images.some((image) => checkOcrImage(image.bytes) !== null)) throw new ReceiptError("too_large");
  let raw: unknown;
  try {
    // `onEvent` is optional for engines: today's adapters ignore it (see RecognitionEvent).
    const request = { images, languages: [...OCR_LANGUAGES], signal, onEvent: (event: unknown) => forwardEngineEvent(onEvent, event) };
    raw = await engine.recognize(request);
  } catch (error) {
    if (signal?.aborted || (error as { name?: string } | null)?.name === "AbortError") throw new ReceiptError("cancelled");
    throw new ReceiptError("ocr_failed");
  }
  if (signal?.aborted) throw new ReceiptError("cancelled");
  const result = parseOcrResult(raw);
  const lines = receiptLinesFromPages(result.pages);
  // A page that could not be read may hold the total: the receipt is refused rather than half read.
  if (lines.length > 0 && result.errors.length > 0) throw new ReceiptError("ocr_failed");
  if (lines.length === 0) throw new ReceiptError(result.errors.length > 0 ? "ocr_failed" : "no_text");
  return { lines, engine: result.engine.id || engine.info.id };
}

/** Page count from the PDF's structure only: no text is read and nothing is rendered. */
async function pdfPageCount(bytes: Uint8Array): Promise<number> {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (typeof window !== "undefined" && typeof Worker !== "undefined" && !lib.GlobalWorkerOptions.workerSrc) {
    lib.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")).default;
  }
  const task = lib.getDocument({ data: bytes.slice(), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: lib.VerbosityLevel.ERRORS });
  try {
    return (await task.promise).numPages;
  } finally {
    void task.destroy();
  }
}

/**
 * The shared OCR document policy (finance-core ocr/policy.ts) is applied before anything is decoded:
 * an image whose header declares too many pixels is refused before the engine sees it (`too_large`),
 * and a PDF with more pages than `documentType` allows (or than `pageLimit`) is refused before any
 * text is read or any page is rendered (`unsupported`).
 */
/** Reads only the pages without a usable text layer. Page order survives mixed PDFs. */
export async function readLocalDocument(bytes: Uint8Array, filename: string, getEngine: () => Promise<OcrEngine | null>,
  pageLimit: number, signal?: AbortSignal, onPage?: (page: number, total: number) => void, onEvent?: RecognitionListener, documentType: OcrDocumentType = "generic"): Promise<RecognizedReceipt> {
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) throw new ReceiptError("too_large");
  const image = detectImage(bytes);
  if (image && checkOcrImage(bytes) !== null) throw new ReceiptError("too_large");
  onEvent?.({ type: "stage", stage: "reading" });
  const page = (number: number, total: number) => { onPage?.(number, total); onEvent?.({ type: "page", page: number, total }); };
  if (image) {
    page(1, 1);
    return { ...(await recognizeImages([{ page: 1, bytes, kind: image }], await getEngine(), signal, onEvent)), source: "image", pages: 1 };
  }
  if (!isPdf(bytes, filename)) throw new ReceiptError("unsupported");
  let count: number;
  try {
    count = await pdfPageCount(bytes);
  } catch {
    if (signal?.aborted) throw new ReceiptError("cancelled");
    throw new ReceiptError("pdf_unreadable");
  }
  if (count > pageLimit || checkOcrPageCount(count, documentType) !== null) throw new ReceiptError("unsupported");
  let pages: string[];
  try {
    const { readPdfPages } = await import("../pdfText");
    pages = await readPdfPages(bytes, signal);
  } catch {
    if (signal?.aborted) throw new ReceiptError("cancelled");
    throw new ReceiptError("pdf_unreadable");
  }
  if (pages.length > pageLimit) throw new ReceiptError("unsupported");
  const lines: ReceiptLine[] = [];
  let engine = "pdf-text";
  for (const [index, text] of pages.entries()) {
    if (signal?.aborted) throw new ReceiptError("cancelled");
    page(index + 1, pages.length);
    if (text.replace(/\s/g, "").length >= MIN_PDF_TEXT) {
      lines.push(...text.split("\n").filter(line => line.trim()).map(line => ({ text: line, confidence: null })));
      continue;
    }
    const pageEngine = await getEngine();
    if (!pageEngine) throw new ReceiptError("ocr_unavailable");
    let images;
    try {
      const { renderPages } = await import("./pdfRaster");
      images = await renderPages(bytes, [index + 1], signal);
    } catch (error) {
      if (signal?.aborted || (error as Error)?.name === "AbortError") throw new ReceiptError("cancelled");
      throw new ReceiptError("pdf_unreadable");
    }
    const result = await recognizeImages(images, pageEngine, signal, onEvent);
    lines.push(...result.lines);
    engine = result.engine;
  }
  if (!lines.length) throw new ReceiptError("no_text");
  return { lines, engine, source: engine === "pdf-text" ? "pdf_text" : "pdf_scanned", pages: pages.length };
}
