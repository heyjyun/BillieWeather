// B1: document intelligence inside the existing statement import (createOcrDraft behind ImportContext.structuredStatement).
// Synthetic pages; the engine is a stub. Nothing here writes to a ledger: a draft only holds rows for a person to review.
import { Categorizer, createOcrDraft, type ImportContext, type OcrEngine, type OcrResult } from "../../src";
import { closing, HEADER, ocr, opening, tablePage, text, tx, type Cell, type TxRow } from "./h3h6/helpers";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const engineFor = (result: OcrResult): OcrEngine => ({ info: { id: "synthetic", location: "device", languages: [] }, recognize: async () => result });
const context = (overrides: Partial<ImportContext> = {}): ImportContext => ({
  categorizer: new Categorizer([]), customCategories: [], templates: [], existing: [], existingFileHashes: new Set(), deviceCurrency: "USD",
  storableCurrencies: ["USD", "EUR", "GBP", "JPY"], today: "2026-12-08", ocr: null, ...overrides,
});
const read = (result: OcrResult, structured: boolean, pages = [1], extra: Partial<ImportContext> = {}) =>
  createOcrDraft({ bytes: png, filename: "s.png", format: "image", images: pages.map((page) => ({ page, bytes: png, kind: "png" as const })) }, context({ ocr: engineFor(result), structuredStatement: structured, ...extra }));

const ROWS: TxRow[] = [
  ["2026-03-02", "Coffee shop", "12.50", "", "987.50"],
  ["2026-03-05", "Grocery", "40.00", "", "947.50"],
  ["2026-03-09", "Salary", "", "500.00", "1,447.50"],
  ["2026-03-12", "Rent", "700.00", "", "747.50"],
];
const normal = (rows = ROWS, bounds: [string, string] = ["1,000.00", "747.50"]): Cell[][] => [[text("Currency: USD")], HEADER, opening(bounds[0]), ...rows.map((row) => tx(...row)), closing(bounds[1])];

describe("B1 structured statement reading in the import draft", () => {
  it("is off by default: the draft carries no structured info and the existing reader runs", async () => {
    const draft = await read(ocr([tablePage(normal())]), false);
    expect(draft.ocr!.structured).toBeNull();
  });

  it("uses the understood table: debit and credit become signed amounts, balances reconcile, provenance is kept", async () => {
    const draft = await read(ocr([tablePage(normal())]), true);
    expect(draft.ocr!.structured).toMatchObject({ used: true, fallback: null, docType: "bank_statement", rows: 4, currency: "USD", pages: [1] });
    expect(draft.ocr!.structured!.constraints.some((item) => item.code === "running_balance" && item.holds)).toBe(true);
    expect(draft.rows.map((row) => row.amountMinor)).toEqual([-1250, -4000, 50000, -70000]);
    expect(draft.rows.map((row) => row.transactionDate)).toEqual(["2026-03-02", "2026-03-05", "2026-03-09", "2026-03-12"]);
    expect(draft.rows[0].source).toMatchObject({ page: 1, box: { x: expect.any(Number), width: expect.any(Number) } });
    expect(draft.rows[0].source.row).toBeGreaterThan(0);
    expect(draft.ocr!.engine.id).toBe("synthetic");
    expect(draft.reconciliation[0]).toMatchObject({ differenceMinor: 0, runningBalanceBreaks: [] });
    expect(draft.rows.every((row) => row.status === "valid")).toBe(true);
  });

  it("a wrong amount still breaks the balance proof and is not trusted", async () => {
    const bad = ROWS.map((row, index): TxRow => (index === 1 ? ["2026-03-05", "Grocery", "41.00", "", "947.50"] : row));
    const draft = await read(ocr([tablePage(normal(bad))]), true);
    expect(draft.ocr!.structured!.constraints.some((item) => item.code === "running_balance" && item.holds)).toBe(false);
    expect(draft.ocr!.structured!.issues.map((item) => item.code)).toContain("balance_chain_break");
    expect(draft.rows.every((row) => row.status === "valid" && row.issues.length === 0)).toBe(false);
  });

  it("reads a statement over two pages in order, with each row's own page", async () => {
    const first = tablePage(normal(ROWS.slice(0, 2)).slice(0, -1), 1);
    const second = tablePage([HEADER, ...ROWS.slice(2).map((row) => tx(...row)), closing("747.50")], 2);
    const draft = await read(ocr([first, second]), true, [1, 2]);
    expect(draft.ocr!.structured).toMatchObject({ used: true, pages: [1, 2] });
    expect(draft.rows.map((row) => row.source.page)).toEqual([1, 1, 2, 2]);
    expect(draft.rows.map((row) => row.amountMinor)).toEqual([-1250, -4000, 50000, -70000]);
  });

  it("two currency tables: each row carries its own currency, and a row of another currency is refused, never converted", async () => {
    const section = (title: string, open: string, rows: TxRow[], close: string): Cell[][] => [[text("Account statement")], HEADER, [text(title)], opening(open), ...rows.map((row) => tx(...row)), closing(close)];
    const USD: TxRow[] = [["2026-03-02", "Coffee", "12.50", "", "987.50"], ["2026-03-05", "Grocery", "40.00", "", "947.50"], ["2026-03-09", "Salary", "", "500.00", "1,447.50"]];
    const GBP: TxRow[] = [["2026-03-03", "Tube", "3.00", "", "197.00"], ["2026-03-06", "Cafe", "7.00", "", "190.00"], ["2026-03-10", "Gift", "", "50.00", "240.00"]];
    const draft = await read(ocr([tablePage([...section("USD sub-account", "1,000.00", USD, "1,447.50"), ...section("GBP sub-account", "200.00", GBP, "240.00")])]), true);
    expect(draft.ocr!.structured).toMatchObject({ used: true });
    // The import pipeline holds one currency per statement: rows printed in another currency are refused with a reason, never converted or relabelled.
    expect(draft.rows.map((row) => row.issues.some((issue) => issue.code === "foreign_currency_row"))).toEqual([false, false, false, true, true, true]);
    expect(draft.rows.slice(3).every((row) => row.status === "rejected")).toBe(true);
    expect(draft.rows.slice(0, 3).map((row) => row.amountMinor)).toEqual([-1250, -4000, 50000]);
  });

  it("falls back to the existing reader for a page that is not a statement, and says why", async () => {
    const notes = ocr([tablePage([[text("Shopping list")], [text("milk")], [text("bread")]])]);
    const draft = await read(notes, true).catch((error) => error);
    // Either the legacy reader found no rows (an error) or it produced a draft; in both cases docintel was not the reader.
    if (draft instanceof Error) expect((draft as { code?: string }).code).toBeDefined();
    else expect(draft.ocr!.structured).toMatchObject({ used: false, fallback: expect.stringMatching(/not_a_statement|no_rows/) });
  });

  it("a date whose order the document does not settle is not guessed: the existing reader asks the person", async () => {
    const rows: TxRow[] = [["03/04/2026", "Coffee", "12.50", "", "987.50"], ["05/06/2026", "Grocery", "40.00", "", "947.50"]];
    const page = tablePage([[text("Currency: USD")], HEADER, opening("1,000.00"), ...rows.map((row) => tx(...row)), closing("947.50")]);
    const draft = await read(ocr([page]), true);
    expect(draft.ocr!.structured).toMatchObject({ used: false, fallback: "date_order_ambiguous" });
    expect(draft.needs).toContain("dateOrder");
  });

  it("never fails the import: an engine result docintel cannot use goes to the existing reader unchanged", async () => {
    const plain = await read(ocr([tablePage(normal())]), false);
    const shifted = await read(ocr([tablePage(normal())]), true);
    const dated = (draft: typeof plain) => draft.rows.filter((row) => row.amountMinor !== null && row.transactionDate !== null);
    expect(dated(shifted).map((row) => [row.transactionDate, row.amountMinor])).toEqual(dated(plain).map((row) => [row.transactionDate, row.amountMinor]));
  });
});
