// Layout primitives: a tiny typesetter that turns cells into OCR line boxes, the two engine shapes, and the
// `Draft` (an H1Case before materialisation) that families produce and corruptions edit.
import type { OcrElement, OcrResult } from "../../../src/universal/ocr";
import type { Prng } from "./prng";
import type { H1Case, H1Corruption, H1Split, H1Truth } from "./types";
import { currencyEvidence, type NumFmt } from "./locale";

export type Role =
  | "date" | "pdate" | "desc" | "amount" | "debit" | "credit" | "balance" | "opening" | "closing" | "summary"
  | "item" | "qty" | "unit" | "subtotal" | "tax" | "tip" | "discount" | "total"
  | "label" | "header" | "furniture" | "merchant" | "meta";

export interface Tag {
  role: Role;
  /** Equation id of a value-bearing numeric cell (see `Draft.eqs`). */
  key?: string;
  row?: number;
  /** Cell belongs to the transaction/item table (rows can be duplicated). */
  table?: boolean;
  num?: boolean;
}

export interface DLine { text: string; x: number; y: number; width: number; height: number; confidence: number; tags: Tag[] }
export interface DPage { width: number; height: number; lines: DLine[] }
export type EngineId = "ppocr-v6-small" | "apple-vision";

/** What a corruption did to the information in the document (see corrupt.ts `judge`). */
export interface Damage {
  cls: "num" | "date" | "text" | "cur" | "struct" | "dup";
  /** Equation id of the damaged value cell (`num`), or of the duplicated row's amount (`dup`). */
  key?: string;
  /** The damaged cell visibly stands out (malformed token or missing), so redundancy can fix it without searching. */
  selfId: boolean;
  /** The text now reads as a different plausible value (or is gone): without redundancy nothing says it is wrong. */
  lost: boolean;
}

export interface Draft {
  id: string;
  split: H1Split;
  family: string;
  language: string;
  corruptions: H1Corruption[];
  truth: H1Truth;
  deviceCurrency: string;
  today: string;
  /** Number format the document prints amounts in (corruptions need it to tell a malformed amount from a plausible one). */
  nf: NumFmt;
  engine: EngineId;
  pages: DPage[];
  /** Arithmetic relations between value cells printed in the document; each is a list of equation ids that must hold together. */
  eqs: string[][];
  damage: Damage[];
  /** Strength of the clean document's own evidence for `truth.currency` (see currencyEvidence). */
  cur0: number;
}

export const TODAY = "2026-12-08";
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u;
export const charWidth = (ch: string, font: number) => (WIDE.test(ch) ? font : 0.55 * font);
export const textWidth = (text: string, font: number) => Array.from(text).reduce((sum, ch) => sum + charWidth(ch, font), 0);

export interface Cell { text: string; x?: number; right?: number; cx?: number; y: number; font?: number; tag: Tag }

/** Places one text segment: width ~0.55 em per Latin char, 1 em per CJK char, +-2 px jitter; right edges jitter +-1 px. */
export function put(prng: Prng, page: DPage, cell: Cell): DLine {
  const font = cell.font ?? 34;
  const width = Math.max(6, Math.round(textWidth(cell.text, font)) + prng.int(-2, 2));
  const x = cell.right !== undefined ? cell.right - width + prng.int(-1, 1) : cell.cx !== undefined ? Math.round(cell.cx - width / 2) + prng.int(-2, 2) : (cell.x ?? 0) + prng.int(-1, 1);
  const line: DLine = { text: cell.text, x: Math.round(x), y: cell.y + prng.int(-1, 1), width, height: Math.round(font * 1.06), confidence: 1, tags: [cell.tag] };
  page.lines.push(line);
  return line;
}

/** Imitates estimateWords of the shipped ONNX engine: split at spaces, proportional share of the line box. */
export function estimateWords(text: string, box: { x: number; y: number; width: number; height: number }, confidence: number): OcrElement[] {
  const advance = (ch: string) => (WIDE.test(ch) ? 2 : 1);
  const chars = Array.from(text);
  const total = chars.reduce((sum, ch) => sum + advance(ch), 0);
  const words: OcrElement[] = [];
  let position = 0;
  let start = -1;
  let current = "";
  const flush = (end: number) => {
    if (current !== "") words.push({ text: current, confidence, x: round2(box.x + (start / total) * box.width), y: box.y, width: round2(((end - start) / total) * box.width), height: box.height });
    current = "";
    start = -1;
  };
  for (const ch of chars) {
    if (/\s/u.test(ch)) flush(position);
    else {
      if (start < 0) start = position;
      current += ch;
    }
    position += advance(ch);
  }
  flush(position);
  return words;
}
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Gives the page its engine shape: apple-vision merges cells closer than ~1.5 characters and reports coarse confidences. */
export function shapeEngine(prng: Prng, draft: Draft): void {
  for (const page of draft.pages) {
    if (draft.engine === "apple-vision") {
      const sorted = [...page.lines].sort((a, b) => a.y - b.y || a.x - b.x);
      const out: DLine[] = [];
      for (const line of sorted) {
        const prev = out[out.length - 1];
        const em = line.height / 1.06;
        if (prev && Math.abs(prev.y - line.y) < line.height * 0.4 && line.x - (prev.x + prev.width) < 1.5 * 0.55 * em && line.x >= prev.x) {
          const right = Math.max(prev.x + prev.width, line.x + line.width);
          const top = Math.min(prev.y, line.y);
          out[out.length - 1] = { ...prev, text: `${prev.text} ${line.text}`, width: right - prev.x, y: top, height: Math.max(prev.y + prev.height, line.y + line.height) - top, tags: [...prev.tags, ...line.tags] };
        } else out.push({ ...line });
      }
      page.lines = out;
      for (const line of page.lines) line.confidence = prng.chance(0.93) ? 1 : prng.chance(0.75) ? 0.5 : 0.3;
    } else {
      for (const line of page.lines) line.confidence = prng.chance(0.96) ? Math.round((0.975 + prng.next() * 0.025) * 1000) / 1000 : Math.round((0.9 + prng.next() * 0.07) * 1000) / 1000;
    }
  }
}

export function pickEngine(prng: Prng): EngineId {
  return prng.chance(0.4) ? "apple-vision" : "ppocr-v6-small";
}

export function newDraft(prng: Prng, init: { family: string; language: string; truth: H1Truth; deviceCurrency: string; nf: NumFmt; pages: DPage[]; eqs: string[][]; engine: EngineId }): Draft {
  const draft: Draft = { id: "", split: "dev", corruptions: [], today: TODAY, damage: [], cur0: 0, ...init };
  shapeEngine(prng, draft);
  draft.cur0 = evidenceOf(draft);
  return draft;
}

export function evidenceOf(draft: Draft): number {
  let best = 0;
  for (const page of draft.pages) for (const line of page.lines) best = Math.max(best, currencyEvidence(draft.truth.currency, line.text));
  return best;
}

/** Materialises the OcrResult: integer boxes, words estimated from the line text. */
export function finish(draft: Draft): H1Case {
  const ocr: OcrResult = {
    engine: { id: draft.engine, version: "synthetic-1" },
    languages: [draft.language],
    pages: draft.pages.map((page, index) => ({
      page: index + 1, width: page.width, height: page.height, rotation: 0 as const,
      lines: page.lines.map((line) => {
        const box = { x: Math.round(line.x), y: Math.round(line.y), width: Math.round(line.width), height: Math.round(line.height) };
        return { text: line.text, confidence: line.confidence, ...box, words: estimateWords(line.text, box, line.confidence) };
      }),
    })),
    errors: [],
    unsupported: [],
  };
  return { id: draft.id, split: draft.split, family: draft.family, language: draft.language, corruptions: draft.corruptions, ocr, truth: draft.truth, deviceCurrency: draft.deviceCurrency, today: draft.today };
}
