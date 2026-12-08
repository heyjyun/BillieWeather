// Real PP-OCRv6 output committed by OCR Stage F (synthetic documents), as OcrResults.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { OcrElement, OcrLine, OcrResult } from "../../src/universal/ocr";

const fixture = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../clients/universal/test/ocr-fixtures/${name}`, import.meta.url)), "utf8"));

/** Word boxes as the shipped ONNX engine estimates them: the line's box shared out by character count. */
export function estimateWords(text: string, box: { x: number; y: number; width: number; height: number }, confidence: number | null): OcrElement[] {
  const total = Math.max(1, [...text].length);
  const words: OcrElement[] = [];
  let offset = 0;
  for (const part of text.split(/(\s+)/)) {
    const length = [...part].length;
    if (part.trim() !== "") words.push({ text: part, confidence, x: box.x + (offset / total) * box.width, y: box.y, width: (length / total) * box.width, height: box.height });
    offset += length;
  }
  return words;
}

export interface ReplayDocument { id: string; ocr: OcrResult; rows: Array<{ date: string; amount: string; balance: string }> }

export function replayDocuments(): ReplayDocument[] {
  const out: ReplayDocument[] = [];
  const yearless = fixture("yearless-statements.json").documents as Record<string, { page: { width: number; height: number; lines: Array<[string, number, number, number, number, number]> }; rows: ReplayDocument["rows"] }>;
  for (const [id, document] of Object.entries(yearless)) {
    const lines: OcrLine[] = document.page.lines.map(([text, confidence, x0, y0, x1, y1]) => {
      const box = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
      return { text, confidence, ...box, words: estimateWords(text, box, confidence) };
    });
    out.push({ id, rows: document.rows, ocr: { engine: { id: "ppocr-v6-small", version: "fixture" }, languages: [], errors: [], unsupported: [], pages: [{ page: 1, width: document.page.width, height: document.page.height, rotation: 0, lines }] } });
  }
  const curved = fixture("curved-statements.json").documents as Record<string, { page: { width: number; height: number; uncertain: boolean; lines: Array<{ text: string; confidence: number; polygon: Array<[number, number]> }> }; rows: ReplayDocument["rows"] }>;
  for (const [id, document] of Object.entries(curved)) {
    const lines: OcrLine[] = document.page.lines.map((line) => {
      const xs = line.polygon.map(([x]) => x);
      const ys = line.polygon.map(([, y]) => y);
      const box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
      return { text: line.text, confidence: line.confidence, ...box, words: estimateWords(line.text, box, line.confidence), polygon: line.polygon.map(([x, y]) => ({ x, y })) };
    });
    out.push({ id, rows: document.rows, ocr: { engine: { id: "ppocr-v6-small", version: "fixture" }, languages: [], errors: [], unsupported: [], pages: [{ page: 1, width: document.page.width, height: document.page.height, rotation: 0, ...(document.page.uncertain ? { orientationUncertain: true } : {}), lines }] } });
  }
  return out;
}
