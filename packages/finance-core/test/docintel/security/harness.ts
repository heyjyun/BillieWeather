// OCR Stage H10 security harness: synthetic hostile OcrResult builders and a guarded runner.
// Everything here is synthetic. No file is read, nothing is sent anywhere.
import type { OcrLine, OcrPage, OcrResult } from "../../../src/universal/ocr";
import type { FinDocType } from "../../../src/docintel";
import { analyzeFinancialDocument } from "../../../src/docintel";
import { analyzeAndAssess, assessFinancialDocument, shadowFinancialSafety } from "../../../src/docintel/safety";

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const TODAY = "2026-12-08";

export function line(text: string, x = 10, y = 10, width = 100, height = 12, confidence: number | null = 0.9): OcrLine {
  return { text, x, y, width, height, confidence, words: text.split(/\s+/).filter(Boolean).map((word, index) => ({ text: word, x: x + index * 10, y, width: 9, height, confidence })) };
}

export function page(lines: OcrLine[], number = 1, extra: Partial<OcrPage> = {}): OcrPage {
  return { page: number, width: 600, height: 800, rotation: 0, lines, ...extra };
}

export function result(pages: OcrPage[], extra: Partial<OcrResult> = {}): OcrResult {
  return { engine: { id: "synthetic", version: "0" }, languages: ["en-US"], pages, errors: [], unsupported: [], ...extra };
}

export interface RunReport {
  label: string;
  ms: number;
  threw: string | null;
  authorized: boolean[];
  shadowStatus: string | null;
}

/** Runs every public entry point on one input; never throws itself. */
export function runAll(label: string, input: OcrResult, docTypeHint: FinDocType | null = null): RunReport {
  const started = performance.now();
  let threw: string | null = null;
  const authorized: boolean[] = [];
  let shadowStatus: string | null = null;
  const options = { today: TODAY, docTypeHint } as const;
  try {
    const document = analyzeFinancialDocument(input, options);
    const assessment = assessFinancialDocument(document, { today: TODAY });
    authorized.push(assessment.ledgerWriteAuthorized as boolean);
    authorized.push(analyzeAndAssess(input, options).assessment.ledgerWriteAuthorized as boolean);
  } catch (error) {
    threw = error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 160) : String(error).slice(0, 160);
  }
  try {
    const shadow = shadowFinancialSafety(input, options);
    authorized.push(shadow.ledgerWriteAuthorized as boolean);
    shadowStatus = shadow.status;
  } catch (error) {
    threw = `${threw ?? ""} shadow:${error instanceof Error ? error.name : "?"}`.trim();
  }
  return { label, ms: performance.now() - started, threw, authorized, shadowStatus };
}

export function time<T>(fn: () => T): { ms: number; value: T } {
  const started = performance.now();
  const value = fn();
  return { ms: performance.now() - started, value };
}
