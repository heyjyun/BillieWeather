// OCR Stage H1: the hand-off table is consumed by the existing pipeline unchanged, which proves the rows again.
import { Categorizer } from "../../src/categorizer";
import { detectHeaderRow, normalizeTable, parseAmount, proposeMapping, readPreamble, reconcile } from "../../src/universal";
import { analyzeFinancialDocument, bridgedReviewCells, statementToSourceTable, type FinancialDocument } from "../../src/docintel";
import { replayDocuments } from "./replay";

function throughPipeline(document: FinancialDocument) {
  const table = statementToSourceTable(document, "image")!;
  const texts = table.rows.map((row) => row.map((cell) => cell.text));
  const headerRow = detectHeaderRow(texts, 30, true)!;
  const headers = texts[headerRow];
  const preamble = readPreamble(texts.slice(0, headerRow));
  const normalized = normalizeTable({
    table, headerRow, headers, mapping: proposeMapping(headers, true).mapping, mappingOk: true, preamble, fallbackCurrency: document.currency.value,
    conventions: { dateOrder: null, decimal: null, amountSign: null, currency: document.currency.value, accountKind: "unknown" },
    context: { fileSha256: "0".repeat(64), filename: "statement.png", categorizer: new Categorizer([]), customCategories: [], today: "2026-12-08", edits: {} },
  });
  const balance = (text: string | null, kind: "statement_opening" | "statement_closing") => {
    const parsed = text ? parseAmount(text, ".", document.exponent) : null;
    return parsed?.ok ? { amountMinor: parsed.value.minor, on: null, kind } : null;
  };
  const reconciliation = reconcile(normalized.rows, { opening: balance(preamble.openingBalance, "statement_opening"), closing: balance(preamble.closingBalance, "statement_closing") });
  return { table, normalized, reconciliation };
}

describe("hand-off to the import pipeline", () => {
  const documents = replayDocuments();

  it("a proven statement arrives as rows the pipeline's own balance check verifies", () => {
    const document = analyzeFinancialDocument(documents.find((item) => item.id === "fr-statement")!.ocr, { today: "2026-12-08", deviceCurrency: "EUR" });
    const { table, normalized, reconciliation } = throughPipeline(document);
    expect(normalized.needs).toEqual([]);
    expect(normalized.rows).toHaveLength(16);
    expect(normalized.rows.map((row) => row.amountMinor)).toEqual(document.statement!.transactions.map((record) => record.amount.value));
    expect(normalized.rows.map((row) => row.transactionDate)).toEqual(document.statement!.transactions.map((record) => record.date.value));
    expect(reconciliation[0]).toMatchObject({ differenceMinor: 0, runningBalanceBreaks: [] });
    expect(reconciliation[0].balanceVerified).toHaveLength(16);
    expect(normalized.rows.every((row) => row.status === "valid")).toBe(true);
    expect(bridgedReviewCells(table)).toBe(0);
    expect(normalized.rows[0].source.box).toMatchObject({ x: expect.any(Number), width: expect.any(Number) });
  });

  it("a value the engine garbled reaches the pipeline marked for review, with the recognized text beside it", () => {
    const source = documents.find((item) => item.id === "de-statement")!;
    const ocr = structuredClone(source.ocr);
    const line = ocr.pages[0].lines.find((item) => item.text === "358,77")!;
    line.text = "3S8,77";
    line.words = [{ ...line.words[0], text: "3S8,77" }];
    const document = analyzeFinancialDocument(ocr, { today: "2026-12-08", deviceCurrency: "EUR" });
    const record = document.statement!.transactions[1];
    expect(record.amount).toMatchObject({ value: -35877, status: "repaired", edits: ["S->5"] });
    expect(record.accept).toBe(false);
    const { table, normalized } = throughPipeline(document);
    expect(bridgedReviewCells(table)).toBe(1);
    expect(normalized.rows[1].status).toBe("needs_review");
    expect(normalized.rows[1].raw.Recognized).toContain("3S8,77");
    expect(normalized.rows.filter((row) => row.status === "valid")).toHaveLength(15);
  });

  it("is null for a document that is not a statement", () => {
    const document = analyzeFinancialDocument({ engine: { id: "test", version: "1" }, languages: [], errors: [], unsupported: [], pages: [] }, { today: "2026-12-08" });
    expect(document.docType).toBe("unknown");
    expect(statementToSourceTable(document, "image")).toBeNull();
    expect(document.accept).toBe(false);
  });
});
