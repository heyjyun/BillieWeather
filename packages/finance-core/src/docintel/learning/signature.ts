// A fingerprint of a document's LAYOUT only: document type, the roles and quantised positions of the table's columns,
// the normalised header words, and the script class. No amount, date, description, name or number goes in, so the
// signature of two statements from the same template is equal and reveals nothing about either.
import type { FinancialDocument, VisualRow } from "../ir";

/** FNV-1a, 32 bit, over UTF-16 code units; deterministic and dependency-free. Not cryptographic and not meant to be. */
export function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

const BINS = 20;

function scriptClass(document: FinancialDocument): string {
  const counts = { latin: 0, cjk: 0, kana: 0, hangul: 0, other: 0 };
  for (const page of document.pages) for (const row of page.rows) for (const char of row.text) {
    if (/\p{Script=Latin}/u.test(char)) counts.latin++;
    else if (/\p{Script=Han}/u.test(char)) counts.cjk++;
    else if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(char)) counts.kana++;
    else if (/\p{Script=Hangul}/u.test(char)) counts.hangul++;
    else if (/\p{L}/u.test(char)) counts.other++;
  }
  const total = counts.latin + counts.cjk + counts.kana + counts.hangul + counts.other;
  if (total === 0) return "none";
  const present = (Object.entries(counts) as Array<[string, number]>).filter(([, n]) => n / total >= 0.1).map(([name]) => name).sort();
  return present.join("+") || "mixed";
}

/** Header words: purely alphabetic segments of the (at most two) rows above the first record. Digits disqualify a row. */
function headerWords(document: FinancialDocument): string[] {
  const statement = document.statement;
  const first = statement?.transactions[0];
  if (!statement || !first) return [];
  const page = document.pages.find((item) => item.page === first.page);
  if (!page) return [];
  const anchor = page.rows.findIndex((row) => row.id === first.rows[0]);
  const above: VisualRow[] = page.rows.slice(Math.max(0, anchor - 2), Math.max(0, anchor));
  const words: string[] = [];
  for (const row of above) {
    if (row.segments.length < 2 || /\d/.test(row.text)) continue;
    for (const segment of row.segments) {
      const word = segment.text.normalize("NFKC").toLowerCase().replace(/[^\p{L}]+/gu, "");
      if (word.length > 0 && word.length <= 24) words.push(word);
    }
  }
  return words;
}

/** The canonical, human-readable layout string (what gets hashed). Contains no value from the document body. */
export function layoutDescriptor(document: FinancialDocument): string {
  const page = document.pages[0];
  const width = page && page.width > 0 ? page.width : 1;
  const columns = (document.statement?.columns ?? []).map((column) => {
    const left = Math.max(0, Math.min(BINS, Math.round((column.left / width) * BINS)));
    const right = Math.max(0, Math.min(BINS, Math.round((column.right / width) * BINS)));
    return `${column.role}:${left}-${right}:${column.align}`;
  });
  const shape = page ? (page.height / width >= 1.7 ? "tall" : "page") : "none";
  return [
    `t=${document.docType}`,
    `c=${columns.join(",")}`,
    `h=${headerWords(document).join(",")}`,
    `s=${scriptClass(document)}`,
    `f=${document.statement?.header ?? "-"}`,
    `p=${shape}`,
  ].join("|");
}

export function layoutSignature(document: FinancialDocument): string {
  return `L1-${fnv1a(layoutDescriptor(document))}`;
}
