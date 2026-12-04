// The review layer's correction signal for the local OCR statistics (services/ocr/orchestrator/stats.ts):
// how many values the OCR filled in and how many of those the person changed before confirming. Counts
// only: no value, field name, document text or file name is recorded. Nothing is recorded for values
// that were not read by OCR (a PDF's own text layer, a document filled in by hand).
import { OCR_ENGINE_ID, OCR_LANGUAGES, type OcrDocumentType } from "@billie/finance-core";
import { ocrStatistics } from "../../services/ocrEngine";

/** Recognition ids that are not an OCR engine. */
const NOT_OCR = new Set(["pdf-text", "manual", "unknown", "none", "other"]);

/** Values filled in by recognition (non-empty at first) and how many of them differ when confirmed. */
export function countCorrections<K extends string>(initial: Readonly<Record<K, string>>, confirmed: Readonly<Record<K, string>>, keys: readonly K[]): { fields: number; changed: number } {
  const norm = (value: string | undefined) => (value ?? "").trim();
  const filled = keys.filter((key) => norm(initial[key]) !== "");
  return { fields: filled.length, changed: filled.filter((key) => norm(initial[key]) !== norm(confirmed[key])).length };
}

/**
 * Records one confirmed review. `engine` is the recognition id ("apple-vision", or "ppocr-v6 1.0" from
 * the diagnostics); returns false when nothing was recorded (no OCR engine, no OCR value, no statistics).
 */
export function recordOcrCorrections(engine: string | null | undefined, documentType: OcrDocumentType, counts: { fields: number; changed: number }): boolean {
  const id = (engine ?? "").split(" ")[0];
  if (!id || NOT_OCR.has(id) || !OCR_ENGINE_ID.test(id) || counts.fields <= 0) return false;
  const stats = ocrStatistics();
  if (!stats) return false;
  stats.recordCorrection({ engine: id, documentType, languages: [...OCR_LANGUAGES] }, counts.fields, Math.min(counts.changed, counts.fields));
  return true;
}
