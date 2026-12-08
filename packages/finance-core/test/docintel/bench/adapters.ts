// Adapters: the shipped pipeline ("baseline") and Stage H1 run on the same case and return one normalized Outcome.
import { Categorizer } from "../../../src/categorizer";
import { analyzeFinancialDocument, type AnalyzeOptions, type FinancialDocument, type Field } from "../../../src/docintel";
import { validateReceiptExtraction, receiptProven } from "../../../src/financial/receiptValidation";
import { parseReceiptText, type ReceiptLine } from "../../../src/receipt/parse";
import { createOcrDraft, type ImportContext } from "../../../src/universal/pipeline";
import type { OcrEngine, OcrLine, OcrPage, OcrResult } from "../../../src/universal/ocr";
import type { H1Case } from "../corpus/types";

/** A corpus case, or a replayed real-engine document scored on transactions only. */
export type BenchCase = H1Case & {
  /** Replay documents: only transaction date, amount and balance are scored (no currency, docType, description, opening/closing). */
  transactionsOnly?: boolean;
};

export interface OutcomeTransaction { date: string | null; amountMinor: number | null; balanceMinor: number | null; description: string | null; accepted: boolean }
export interface OutcomeReceipt {
  merchant: string | null; date: string | null; total: number | null; subtotal: number | null; tax: number | null; tip: number | null; discount: number | null;
  totalAccepted: boolean;
}
export interface Outcome {
  docType: string | null;
  currency: string | null;
  transactions: OutcomeTransaction[];
  opening: number | null;
  closing: number | null;
  receipt: OutcomeReceipt | null;
  documentAccepted: boolean;
  claimsReconciled: boolean;
  error: string | null;
}

export const emptyOutcome = (error: string | null): Outcome => ({
  docType: null, currency: null, transactions: [], opening: null, closing: null, receipt: null, documentAccepted: false, claimsReconciled: false, error,
});

const errorCode = (error: unknown): string => {
  const e = error as { code?: unknown; name?: unknown; message?: unknown } | null;
  if (e && typeof e.code === "string") return e.code;
  if (e && typeof e.name === "string" && e.name !== "Error") return e.name;
  return typeof e?.message === "string" ? `Error:${e.message.slice(0, 60)}` : "Error";
};

const STORABLE = ["USD", "CAD", "EUR", "GBP", "AUD", "NZD", "SGD", "HKD", "CNY", "JPY", "KRW"];

/** Copied from clients/universal/src/services/ocr/readLocalDocument.ts (receiptLinesFromPages): that module is not imported here to keep the bench Node-only. */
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

const STATEMENT_TYPES = new Set(["bank_statement", "card_statement", "transaction_screenshot"]);
let counter = 0;

function context(ocr: OcrEngine, c: BenchCase): ImportContext {
  return { categorizer: new Categorizer([]), customCategories: [], templates: [], existing: [], existingFileHashes: new Set(), deviceCurrency: c.deviceCurrency, storableCurrencies: STORABLE, today: c.today, ocr };
}

const minorOf = (decimal: string | null, exponent: number): number | null => {
  if (decimal === null) return null;
  const n = Number(decimal);
  return Number.isFinite(n) ? Math.round(n * 10 ** exponent) : null;
};

/** What ships today. Routed by truth.docType (the baseline has no document-type detection). */
export async function runBaseline(c: BenchCase): Promise<Outcome> {
  try {
    if (STATEMENT_TYPES.has(c.truth.docType)) return await baselineStatement(c);
    return baselineReceipt(c);
  } catch (error) {
    return emptyOutcome(errorCode(error));
  }
}

async function baselineStatement(c: BenchCase): Promise<Outcome> {
  const engine: OcrEngine = { info: { id: c.ocr.engine.id, location: "device", languages: ["en"] }, recognize: async () => c.ocr };
  // A distinct byte string per call: the pipeline refuses a file hash it has seen (existingFileHashes is empty, but keep bytes unique anyway).
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, (counter++) & 255]);
  const draft = await createOcrDraft({ bytes, filename: "bench.png", format: "image", images: [{ page: 1, bytes, kind: "png" }] }, context(engine, c));
  // Rows the pipeline rejected are not extracted rows (a closing-balance line, a header); they are dropped here.
  const rows = draft.rows.filter((row) => row.status !== "rejected");
  const transactions = rows.map((row) => ({
    date: row.transactionDate, amountMinor: row.amountMinor, balanceMinor: row.balanceMinor, description: row.originalDescription,
    accepted: row.status === "valid" && draft.needs.length === 0,
  }));
  const first = draft.reconciliation[0] ?? null;
  const ids = new Set(rows.map((row) => row.id));
  const verified = new Set(draft.reconciliation.flatMap((item) => item.balanceVerified));
  const claims = draft.reconciliation.some((item) => item.differenceMinor === 0) || (rows.length > 0 && [...ids].every((id) => verified.has(id)));
  return {
    docType: null, currency: draft.effective.currency, transactions, opening: first?.opening?.amountMinor ?? null, closing: first?.closing?.amountMinor ?? null,
    receipt: null,
    documentAccepted: draft.needs.length === 0 && rows.length > 0 && transactions.every((t) => t.accepted),
    claimsReconciled: claims, error: null,
  };
}

function baselineReceipt(c: BenchCase): Outcome {
  const lines = receiptLinesFromPages(c.ocr.pages);
  const extraction = parseReceiptText(lines, { defaultCurrency: c.deviceCurrency, today: c.today, dateOrder: null });
  const validation = validateReceiptExtraction(extraction, { today: c.today, bookCurrency: c.deviceCurrency });
  const e = c.truth.exponent;
  // The baseline's amounts are decimal strings at scale 2 even for zero-decimal currencies ("1200.00" yen).
  const amount = (field: { value: string | null }) => minorOf(field.value, e);
  const proven = receiptProven(validation);
  return {
    docType: null, currency: extraction.currency.value, transactions: [], opening: null, closing: null,
    receipt: { merchant: extraction.merchant.value, date: extraction.date.value, total: amount(extraction.total), subtotal: amount(extraction.subtotal), tax: amount(extraction.tax), tip: amount(extraction.tip), discount: amount(extraction.discount), totalAccepted: proven },
    documentAccepted: proven, claimsReconciled: validation.arithmetic.balanced === true, error: null,
  };
}

const valueOf = <T>(field: Field<T> | undefined | null): T | null => (field && field.value !== undefined ? field.value : null);
const settled = <T>(field: Field<T> | undefined | null): T | null => (field && (field.status === "ambiguous" || field.status === "missing" || field.status === "conflict") ? null : valueOf(field));

export interface H1Options { acceptRepairs?: boolean }

export function runH1(c: BenchCase, options: H1Options = {}): Outcome {
  try {
    const opts: AnalyzeOptions = { today: c.today, deviceCurrency: c.deviceCurrency, ...(options.acceptRepairs ? { acceptRepairs: true } : {}) };
    return fromDocument(analyzeFinancialDocument(c.ocr as OcrResult, opts));
  } catch (error) {
    return emptyOutcome(errorCode(error));
  }
}

function fromDocument(doc: FinancialDocument): Outcome {
  const s = doc.statement;
  const r = doc.receipt;
  return {
    docType: doc.docType,
    currency: settled(doc.currency),
    transactions: (s?.transactions ?? []).map((t) => ({ date: valueOf(t.date), amountMinor: valueOf(t.amount), balanceMinor: valueOf(t.balance), description: valueOf(t.description), accepted: t.accept })),
    opening: valueOf(s?.opening), closing: valueOf(s?.closing),
    receipt: r ? {
      merchant: valueOf(r.merchant), date: valueOf(r.date), total: valueOf(r.total), subtotal: valueOf(r.subtotal), tax: valueOf(r.tax), tip: valueOf(r.tip), discount: valueOf(r.discount),
      totalAccepted: r.total.status === "proven",
    } : null,
    documentAccepted: doc.accept,
    // H1 lists each identity with how many instances were tested and held; a chain that holds on 7 of 10 rows while the
    // other 3 wait for a person is not a claim about the document. The claim is the document-level one: accepted, with
    // every identity holding.
    claimsReconciled: doc.accept && doc.constraints.length > 0 && doc.constraints.every((x) => x.holds),
    error: null,
  };
}
