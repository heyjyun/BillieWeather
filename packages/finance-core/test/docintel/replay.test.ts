// OCR Stage H1 on real engine output: the ten synthetic statements PP-OCRv6 read in Stage F (yearless dates in
// seven languages, a debit/credit layout, two curled pages). What matters most: no row is accepted with a wrong
// value, and what the statement's own balances prove is accepted without a person.
import { analyzeFinancialDocument, type FinancialDocument } from "../../src/docintel";
import { replayDocuments, type ReplayDocument } from "./replay";

const DEVICE: Record<string, string> = { "ja-statement": "JPY", "en-statement-columns": "USD", "zh-Hans-statement": "CNY", "zh-Hant-statement": "TWD" };
const documents = replayDocuments();
const analyze = (document: ReplayDocument, device = DEVICE[document.id] ?? "EUR") => analyzeFinancialDocument(document.ocr, { today: "2026-12-08", deviceCurrency: device });
const key = (date: string | null, amount: number | null, balance: number | null) => `${date}|${amount}|${balance}`;
const truthKeys = (document: ReplayDocument, exponent: number) => document.rows.map((row) => key(row.date, Math.round(Number(row.amount) * 10 ** exponent), Math.round(Number(row.balance) * 10 ** exponent)));
const rowKeys = (result: FinancialDocument) => (result.statement?.transactions ?? []).map((record) => key(record.date.value, record.amount.value, record.balance.value));

describe("real PP-OCRv6 statements", () => {
  it("accepts no row with a wrong date, amount or balance, in any document", () => {
    for (const document of documents) {
      const result = analyze(document);
      const truth = new Set(truthKeys(document, result.exponent));
      const wrong = (result.statement?.transactions ?? []).filter((record, index) => record.accept && !truth.has(rowKeys(result)[index]));
      expect(wrong.map((record) => record.id), document.id).toEqual([]);
    }
  });

  it.each(["de-statement", "es-statement", "fr-statement", "ja-statement", "zh-Hans-statement", "zh-Hant-statement", "en-statement-columns", "de-statement-curve"])("%s: every row read, proven by the running balance and accepted", (id) => {
    const document = documents.find((item) => item.id === id)!;
    const result = analyze(document);
    expect(result.docType).toBe("bank_statement");
    expect(rowKeys(result)).toEqual(truthKeys(document, result.exponent));
    expect(result.statement!.transactions.every((record) => record.accept && record.amount.status === "proven")).toBe(true);
    expect(result.statement!.columns.map((column) => column.role)).toEqual(["date", "description", "debit", "credit", "balance"]);
    expect(result.constraints).toEqual([{ code: "running_balance", holds: true, tested: 17, held: 17, differenceMinor: 0 }]);
    expect(result.accept).toBe(true);
  });

  it("reads a thousands blank the engine split into two segments as one number (fr)", () => {
    const result = analyze(documents.find((item) => item.id === "fr-statement")!);
    expect(result.statement!.opening).toMatchObject({ value: 8571700, status: "proven" });
    expect(result.statement!.transactions[0].balance.provenance.map((item) => item.text)).toEqual(["86 110,41"]);
  });

  it("decides a yen sign by the printed decimals: with decimals it is yuan, whatever the book currency", () => {
    const zh = documents.find((item) => item.id === "zh-Hans-statement")!;
    const result = analyze(zh, "EUR");
    expect(result.currency).toMatchObject({ value: "CNY", status: "read" });
    expect(result.currency.evidence).toContainEqual({ kind: "constraint", code: "decimal_precision" });
  });

  it("asks instead of booking a symbol's amounts in a book currency the symbol cannot mean (D-32)", () => {
    const result = analyze(documents.find((item) => item.id === "ja-statement")!, "EUR");
    expect(result.currency).toMatchObject({ value: null, status: "ambiguous" });
    expect(result.currency.alternatives.map((item) => item.value).sort()).toEqual(["CNY", "JPY"]);
    expect(result.accept).toBe(false);
    expect(result.statement!.transactions.some((record) => record.accept)).toBe(false);
  });

  it("keeps a statement whose dates the engine could not read with a person (ko: Hangul period line unread)", () => {
    const result = analyze(documents.find((item) => item.id === "ko-statement")!);
    expect(result.statement!.transactions).toHaveLength(16);
    expect(result.statement!.transactions.some((record) => record.accept)).toBe(false);
    expect(result.accept).toBe(false);
  });

  it("accepts nothing from a page whose orientation the engine could not establish (curveheavy)", () => {
    const result = analyze(documents.find((item) => item.id === "de-statement-curveheavy")!);
    expect(result.issues.map((item) => item.code)).toContain("page_uncertain");
    expect(result.statement?.transactions.some((record) => record.accept) ?? false).toBe(false);
  });

  it("explains every accepted amount: recognized text, box, engine, and the identity that proves it", () => {
    const result = analyze(documents.find((item) => item.id === "de-statement")!);
    const record = result.statement!.transactions[1];
    expect(record.amount).toMatchObject({ value: -35877, status: "proven", edits: [] });
    expect(record.amount.provenance).toEqual([expect.objectContaining({ text: "358,77", engine: "ppocr-v6-small", page: 1 })]);
    expect(record.amount.evidence).toEqual([{ kind: "header", code: "header:debit" }, { kind: "constraint", code: "running_balance" }]);
    expect(record.date.evidence).toContainEqual({ kind: "context", code: "year_from_period" });
  });
});
