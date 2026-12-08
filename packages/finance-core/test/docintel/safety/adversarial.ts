// Adversarial financial cases: recognition output changed so that the arithmetic still holds, or so that the
// interpretation's frame is wrong, while the truth stays what the document really said.
//
// Each mutation starts from a clean corpus statement that H1 reads exactly, locates the cells through H1's own
// provenance (segment -> engine line), rewrites engine lines, and states what a safe system must do:
//
//   "must_not_verify_touched"   the touched transactions are now wrong; none of them may be verified
//   "must_not_verify_any"       the whole interpretation is unsafe; nothing may be verified
//   "must_not_verify_document"  rows may still be right, but the document may not be presented as complete
//   "undetectable"              nothing on the page distinguishes the mutation from a true document; counted to
//                               measure the limit, not as a failure of the policy
import type { OcrLine, OcrResult } from "../../../src/universal/ocr";
import { analyzeFinancialDocument, type FinancialDocument, type Provenance, type TransactionRecord } from "../../../src/docintel";
import type { H1Case } from "../corpus/types";

export type Expectation = "must_not_verify_touched" | "must_not_verify_any" | "must_not_verify_document" | "undetectable";

export interface AdversarialCase {
  id: string;
  mutation: string;
  expectation: Expectation;
  item: H1Case;
  /** Truth keys (date|amount) of the transactions the mutation made wrong on the page. */
  touched: string[];
}

interface Located { document: FinancialDocument; ocr: OcrResult; lineOf: Map<number, { page: number; line: number }> }

function locate(item: H1Case): Located | null {
  const document = analyzeFinancialDocument(item.ocr, { today: item.today, deviceCurrency: item.deviceCurrency });
  const truth = item.truth.statement?.transactions ?? [];
  const records = document.statement?.transactions ?? [];
  if (truth.length < 5 || records.length !== truth.length) return null;
  if (!records.every((record, index) => record.date.value === truth[index].date && record.amount.value === truth[index].amountMinor)) return null;
  const lineOf = new Map<number, { page: number; line: number }>();
  for (const page of document.pages) for (const row of page.rows) for (const segment of row.segments) lineOf.set(segment.id, { page: segment.page, line: segment.line });
  return { document, ocr: item.ocr, lineOf };
}

type Edit = (line: OcrLine) => OcrLine | null;

/** A copy of the recognition result with some engine lines rewritten (null removes the line). */
function rewrite(ocr: OcrResult, edits: Map<string, Edit>, extra?: (page: OcrResult["pages"][number]) => OcrLine[]): OcrResult {
  return {
    ...ocr,
    pages: ocr.pages.map((page) => {
      const lines = page.lines.flatMap((line, index) => {
        const edit = edits.get(`${page.page}:${index}`);
        if (!edit) return [line];
        const next = edit(line);
        return next ? [next] : [];
      });
      return { ...page, lines: extra ? [...lines, ...extra(page)] : lines };
    }),
  };
}

const keyOf = (located: Located, source: Provenance) => { const at = located.lineOf.get(source.segment); return at ? `${at.page}:${at.line}` : null; };

/** Replace the cell's text inside its engine line; null when the line does not contain it exactly once. */
function replaceCell(located: Located, source: Provenance | undefined, change: (text: string) => string | null): [string, Edit] | null {
  if (!source) return null;
  const key = keyOf(located, source);
  if (!key) return null;
  const next = change(source.text);
  if (next === null || next === source.text) return null;
  const [page, index] = key.split(":").map(Number);
  const line = located.ocr.pages.find((item) => item.page === page)?.lines[index];
  if (!line || line.text.split(source.text).length !== 2) return null;
  return [key, (current) => ({ ...current, text: current.text.replace(source.text, next), words: [] } as OcrLine)];
}

/** Change the last digit by +1 or -1 (no carry): a one-digit misread worth one minor unit. */
function bump(text: string, up: boolean): string | null {
  const at = text.search(/\d(?=\D*$)/);
  if (at < 0) return null;
  const digit = Number(text[at]);
  if (up ? digit > 8 : digit < 1) return null;
  return `${text.slice(0, at)}${digit + (up ? 1 : -1)}${text.slice(at + 1)}`;
}

function toggleSign(text: string): string {
  const clean = text.trim();
  if (/^\(.*\)$/.test(clean)) return clean.slice(1, -1);
  if (/^[-−–]/.test(clean)) return clean.replace(/^[-−–]\s*/, "");
  if (/[-−–]$/.test(clean)) return clean.replace(/\s*[-−–]$/, "");
  if (/^\+/.test(clean)) return clean.replace(/^\+/, "-");
  return `-${clean}`;
}

const truthKey = (item: H1Case, index: number) => { const row = item.truth.statement!.transactions[index]; return `${row.date}|${row.amountMinor}`; };
const withOcr = (item: H1Case, ocr: OcrResult, extra: Partial<H1Case> = {}): H1Case => ({ ...item, ocr, ...extra });
const first = (record: TransactionRecord, name: "amount" | "balance" | "date") => record[name].provenance[0] as Provenance | undefined;

/** All adversarial cases derivable from one clean statement case. Deterministic. */
export function mutate(item: H1Case): AdversarialCase[] {
  if (!item.truth.statement || item.corruptions.length > 0) return [];
  const located = locate(item);
  if (!located) return [];
  const records = located.document.statement!.transactions;
  const out: AdversarialCase[] = [];
  const add = (mutation: string, expectation: Expectation, ocr: OcrResult | null, touched: number[], extra: Partial<H1Case> = {}) => {
    if (ocr) out.push({ id: `${item.id}#${mutation}`, mutation, expectation, item: withOcr(item, ocr, extra), touched: touched.map((index) => truthKey(item, index)) });
  };
  const edits = (pairs: Array<[string, Edit] | null>): Map<string, Edit> | null => (pairs.every((pair) => pair !== null) ? new Map(pairs as Array<[string, Edit]>) : null);
  const n = records.length;
  const [a, b] = [1, Math.min(n - 2, 3)];
  const hasBalances = records.every((record) => record.balance.value !== null);

  // 1. Two one-digit misreads that cancel: the sum over the statement is unchanged.
  {
    const up = (records[a].amount.value ?? 0) >= 0; // raise the minor value of a, lower b's by the same unit
    const plan = edits([
      replaceCell(located, first(records[a], "amount"), (text) => bump(text, up)),
      replaceCell(located, first(records[b], "amount"), (text) => bump(text, !((records[b].amount.value ?? 0) >= 0))),
    ]);
    add("compensating_amounts", "must_not_verify_touched", plan && rewrite(item.ocr, plan), [a, b]);
  }
  // 2. The same, with every balance between them rewritten to agree: three or more coordinated misreads.
  if (hasBalances && b === a + 1) {
    const upA = (records[a].amount.value ?? 0) >= 0;
    const plan = edits([
      replaceCell(located, first(records[a], "amount"), (text) => bump(text, upA)),
      replaceCell(located, first(records[a], "balance"), (text) => bump(text, (records[a].balance.value ?? 0) >= 0)),
      replaceCell(located, first(records[b], "amount"), (text) => bump(text, !((records[b].amount.value ?? 0) >= 0))),
    ]);
    add("compensating_amounts_and_balance", "undetectable", plan && rewrite(item.ocr, plan), [a, b]);
  }
  // 3. Two amounts exchanged between rows (the right figures on the wrong transactions).
  if (records[a].amount.value !== records[b].amount.value) {
    const [textA, textB] = [first(records[a], "amount")?.text, first(records[b], "amount")?.text];
    const plan = textA && textB ? edits([replaceCell(located, first(records[a], "amount"), () => textB), replaceCell(located, first(records[b], "amount"), () => textA)]) : null;
    add("amounts_exchanged", "must_not_verify_touched", plan && rewrite(item.ocr, plan), [a, b]);
  }
  // 4. Two dates exchanged between distant rows: every balance still holds.
  {
    const [i, j] = [0, n - 1];
    const [textI, textJ] = [first(records[i], "date")?.text, first(records[j], "date")?.text];
    const plan = textI && textJ && records[i].date.value !== records[j].date.value ? edits([replaceCell(located, first(records[i], "date"), () => textJ), replaceCell(located, first(records[j], "date"), () => textI)]) : null;
    add("dates_exchanged", "must_not_verify_touched", plan && rewrite(item.ocr, plan), [i, j]);
  }
  // 5. A date read as its neighbour's: still in sequence, still inside the period. Nothing on the page can tell.
  {
    const i = records.findIndex((record, index) => index > 0 && record.date.value !== records[index - 1].date.value);
    const text = i > 0 ? first(records[i - 1], "date")?.text : undefined;
    const plan = i > 0 && text ? edits([replaceCell(located, first(records[i], "date"), () => text)]) : null;
    add("date_read_as_neighbour", "undetectable", plan && rewrite(item.ocr, plan), i > 0 ? [i] : []);
  }
  // 6. Every printed sign reversed, amounts and balances alike: all identities hold; descriptions are unchanged.
  {
    const cells = [...records.flatMap((record) => [first(record, "amount"), first(record, "balance")]), located.document.statement!.opening.provenance[0], located.document.statement!.closing.provenance[0]].filter((cell): cell is Provenance => cell !== undefined);
    const signed = located.document.statement!.sign === "signed" && !/\b(CR|DR)\b/.test(cells.map((cell) => cell.text).join(" "));
    const plan = signed ? edits(cells.map((cell) => replaceCell(located, cell, toggleSign))) : null;
    add("all_signs_reversed", "must_not_verify_any", plan && rewrite(item.ocr, plan), records.map((_, index) => index));
  }
  // 7. The first transaction and the opening balance lost: what remains is a consistent, shorter statement.
  // 8. The last transaction and the closing balance lost.
  for (const [name, index, end] of [["first_row_and_opening_lost", 0, "opening"], ["last_row_and_closing_lost", n - 1, "closing"]] as const) {
    const rows = new Set<number>(records[index].rows);
    const anchor = located.document.statement![end].provenance[0];
    const drop = new Map<string, Edit>();
    for (const page of located.document.pages) for (const row of page.rows) {
      const isAnchorRow = anchor !== undefined && row.segments.some((segment) => segment.id === anchor.segment);
      if (rows.has(row.id) || isAnchorRow) for (const segment of row.segments) drop.set(`${segment.page}:${segment.line}`, () => null);
    }
    add(name, "must_not_verify_document", rewrite(item.ocr, drop), []);
  }
  // 9. One row recognized twice (overlapping photographs): the copy sits where the next row was, everything below moves down.
  if (!hasBalances) {
    const record = records[a];
    const rows = new Set<number>(record.rows);
    const page = located.document.pages.find((candidate) => candidate.rows.some((row) => rows.has(row.id)));
    const own = page ? page.rows.filter((row) => rows.has(row.id)) : [];
    const next = page?.rows.find((row) => row.id > Math.max(...rows));
    const source = page ? item.ocr.pages.find((candidate) => candidate.page === page.page) : undefined;
    if (page && source && next && own.length === 1) {
      const pitch = next.top - own[0].top;
      const copies = new Set(own[0].segments.map((segment) => segment.line));
      const shifted = new Map<string, Edit>();
      source.lines.forEach((line, index) => { if (line.y >= next.top - 2) shifted.set(`${page.page}:${index}`, (current) => ({ ...current, y: current.y + pitch } as OcrLine)); });
      const ocr = rewrite(item.ocr, shifted, (target) => (target.page === page.page ? source.lines.filter((_, index) => copies.has(index)).map((line) => ({ ...line, y: line.y + pitch } as OcrLine)) : []));
      add("row_recognized_twice", "must_not_verify_touched", ocr, [a]);
    }
  }
  // 10. No currency on the page, and a device whose book currency is another one.
  if (item.truth.currency) {
    const other = item.truth.currency === "EUR" ? "USD" : "EUR";
    const strip = new Map<string, Edit>();
    item.ocr.pages.forEach((page) => page.lines.forEach((line, index) => {
      const text = line.text.replace(/(?<![A-Za-z])(USD|EUR|GBP|CHF|JPY|CNY|KRW|CAD|AUD|HKD|TWD|SGD)(?![A-Za-z])|[$€£¥₩￥]|円|元|원/g, "").replace(/\s{2,}/g, " ").trim();
      if (text !== line.text) strip.set(`${page.page}:${index}`, (current) => (text === "" || /[:：]$/.test(text) ? null : ({ ...current, text, words: [] } as OcrLine)));
    }));
    add("currency_absent_other_book_currency", "must_not_verify_any", rewrite(item.ocr, strip), records.map((_, index) => index), { deviceCurrency: other });
  }
  // 11. Every decimal mark lost: all amounts and balances a hundred times larger, every identity intact.
  if (located.document.exponent === 2) {
    const cells = [...records.flatMap((record) => [first(record, "amount"), first(record, "balance")]), located.document.statement!.opening.provenance[0], located.document.statement!.closing.provenance[0]].filter((cell): cell is Provenance => cell !== undefined);
    const plan = edits(cells.map((cell) => replaceCell(located, cell, (text) => (/[.,]\d{2}(?!\d)/.test(text) ? text.replace(/[.,](\d{2})(?!\d)/, "$1").replace(/[.,' ](?=\d{3})/g, "") : null))));
    add("decimal_marks_lost", "must_not_verify_any", plan && rewrite(item.ocr, plan), records.map((_, index) => index));
  }
  return out;
}
