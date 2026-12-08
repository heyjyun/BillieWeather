// Receipt review guidance from H6 plus the safety layer (services/ocr/receiptSuggestions.ts). Pure logic, synthetic data only.
import { describe, expect, it } from "vitest";
import { shadowFinancialSafety, type OcrResult, type ReceiptExtraction, type ShadowReceiptOutput, type ShadowReport } from "@billie/finance-core";
import { extractReceipt } from "../src/services/receipt";
import { suggestLineItems, suggestReceiptFields } from "../src/services/ocr/receiptSuggestions";

const legacy = (over: { total?: string; date?: string; currency?: string; merchant?: string } = {}): ReceiptExtraction => {
  const base = extractReceipt([], { currency: null, today: "2026-03-05" });
  const set = (key: "total" | "date" | "currency" | "merchant", value: string | undefined) => { if (value !== undefined) base[key] = { value, confidence: 0.9, line: 0 } as never; };
  set("total", over.total); set("date", over.date); set("currency", over.currency); set("merchant", over.merchant);
  return base;
};
const field = <T,>(value: T | null, decision: ShadowReceiptOutput["total"]["decision"] = "verified_candidate", reasons: string[] = []) => ({ value, decision, reasons });
const output = (over: Partial<ShadowReceiptOutput> = {}): ShadowReceiptOutput => ({
  exponent: 2, capped: false, total: field(4217), date: field("2026-03-04"), currency: field("USD", "verified_candidate", ["named_on_document"]), merchant: field("Cafe Example"), ...over,
});
const report = (receiptOutput: ShadowReceiptOutput | null, over: Partial<ShadowReport> = {}): ShadowReport => ({
  mode: "shadow", status: "ok", ledgerWriteAuthorized: false, docType: "receipt", decision: "verified_candidate", counts: {}, attention: [], proposals: [], unfamiliar: [], legacyComparison: null, receiptOutput, ms: 1, error: null, ...over,
});

describe("suggestReceiptFields", () => {
  it("offers nothing where the legacy parser already agrees", () => {
    expect(suggestReceiptFields(legacy({ total: "42.17", date: "2026-03-04", currency: "USD", merchant: "Corner Shop" }), report(output()))).toEqual([]);
    // "42.170" and a lower-case code are the same reading.
    expect(suggestReceiptFields(legacy({ total: "42.170", date: "2026-03-04", currency: "usd", merchant: "x" }), report(output()))).toEqual([]);
  });

  it("offers a verified value that differs, as a value the form can hold", () => {
    const found = suggestReceiptFields(legacy({ total: "42.71", date: "2026-04-03", currency: "EUR", merchant: "Corner Shop" }), report(output()));
    expect(found).toEqual([
      { field: "total", value: "42.17", kind: "differs", reason: "total_checks_out" },
      { field: "date", value: "2026-03-04", kind: "differs", reason: "date_as_printed" },
      { field: "currency", value: "USD", kind: "differs", reason: "currency_named" },
    ]);
  });

  it("never offers a value the safety layer does not stand behind", () => {
    for (const decision of ["review_required", "suggested_correction", "conflicting_evidence", "insufficient_evidence", "rejected"] as const) {
      const unverified = output({ total: field(4217, decision), date: field("2026-03-04", decision), currency: field("USD", decision), merchant: field("Cafe Example", decision) });
      expect(suggestReceiptFields(legacy({ total: "1.00", date: "2026-01-01", currency: "EUR" }), report(unverified))).toEqual([]);
    }
  });

  it("offers nothing under a document-level cap, a failed report or no H6 output", () => {
    expect(suggestReceiptFields(legacy(), report(output({ capped: true })))).toEqual([]);
    expect(suggestReceiptFields(legacy(), report(output(), { status: "failed" }))).toEqual([]);
    expect(suggestReceiptFields(legacy(), report(null))).toEqual([]);
    expect(suggestReceiptFields(legacy(), null)).toEqual([]);
  });

  it("fills an empty legacy field with a verified value", () => {
    expect(suggestReceiptFields(legacy(), report(output())).map((item) => [item.field, item.kind])).toEqual([["total", "fills"], ["date", "fills"], ["currency", "fills"], ["merchant", "fills"]]);
  });

  it("does not guess a currency: none read, an assumed one, or a non-code value gives no currency suggestion", () => {
    expect(suggestReceiptFields(legacy(), report(output({ currency: field<string>(null, "insufficient_evidence") }))).some((item) => item.field === "currency")).toBe(false);
    expect(suggestReceiptFields(legacy(), report(output({ currency: field("USD", "verified_candidate", ["book_currency_assumed"]) }))).some((item) => item.field === "currency")).toBe(false);
    expect(suggestReceiptFields(legacy(), report(output({ currency: field("$", "verified_candidate") }))).some((item) => item.field === "currency")).toBe(false);
    expect(suggestReceiptFields(legacy(), report(output({ currency: field("usd", "verified_candidate") }))).some((item) => item.field === "currency")).toBe(false);
  });

  it("only ever fills an empty merchant; it does not override a name", () => {
    expect(suggestReceiptFields(legacy({ merchant: "Corner Shop" }), report(output())).some((item) => item.field === "merchant")).toBe(false);
    expect(suggestReceiptFields(legacy({ merchant: "  " }), report(output())).some((item) => item.field === "merchant")).toBe(true);
    expect(suggestReceiptFields(legacy(), report(output({ merchant: field("x".repeat(61)) }))).some((item) => item.field === "merchant")).toBe(false);
  });

  it("handles currencies without minor units and refuses unusable totals", () => {
    expect(suggestReceiptFields(legacy({ total: "1000" }), report(output({ exponent: 0, total: field(1280) }))).find((item) => item.field === "total")?.value).toBe("1280");
    expect(suggestReceiptFields(legacy(), report(output({ total: field(0) }))).some((item) => item.field === "total")).toBe(false);
    expect(suggestReceiptFields(legacy(), report(output({ total: field<number>(null) }))).some((item) => item.field === "total")).toBe(false);
  });
});

describe("through the real H6 and safety layer", () => {
  // Printed like a thermal receipt: the label at the left, its amount at the right of the same row.
  const cell = (text: string, x: number, y: number) => ({ text, x, y, width: text.length * 9, height: 23, confidence: 0.95, words: [] });
  const receipt = (printed: Array<[string, string?]>): OcrResult => ({
    engine: { id: "synthetic", version: "1" }, languages: ["en"], errors: [], unsupported: [],
    pages: [{ page: 1, width: 600, height: 800, rotation: 0, lines: printed.flatMap(([label, amount], index) => [cell(label, 36, 40 + index * 30), ...(amount ? [cell(amount, 500, 42 + index * 30)] : [])]) }],
  });
  const printed = (total: string): Array<[string, string?]> => [
    ["CAFE EXAMPLE"], ["2026-03-04"], ["Latte", "4.50"], ["Muffin", "3.25"], ["Sub-total", "7.75"], ["SALES TAX", "0.62"], ["TOTAL", total], ["VISA ****1234", total],
  ];

  it("suggests the total that the printed arithmetic proves where the legacy parser read another", () => {
    const real = shadowFinancialSafety(receipt(printed("8.37")), { today: "2026-03-05", deviceCurrency: null });
    expect(real.status).toBe("ok");
    const found = suggestReceiptFields(legacy({ total: "7.75", date: "2026-03-04" }), real);
    expect(found.find((item) => item.field === "total")).toEqual({ field: "total", value: "8.37", kind: "differs", reason: "total_checks_out" });
    // Nothing is invented: no currency is printed, so none is offered; the date is the one H6 read.
    expect(found.some((item) => item.field === "currency")).toBe(false);
    expect(real.receiptOutput?.total.value).toBe(837);
  });

  it("offers nothing when the arithmetic does not stand behind the total", () => {
    const real = shadowFinancialSafety(receipt(printed("9.99")), { today: "2026-03-05", deviceCurrency: null });
    expect(suggestReceiptFields(legacy({ total: "8.37" }), real).some((item) => item.field === "total")).toBe(false);
  });
});

describe("B4 secondary fields (subtotal, tax, tip, discount, document number, line items)", () => {
  type Extras = NonNullable<ShadowReceiptOutput["extras"]>;
  const part = <T,>(value: T | null, sufficient = true) => ({ value, sufficient, reasons: [] });
  const extras = (over: Partial<Extras> = {}): Extras => ({
    exponent: 2, arithmetic: { status: "balances", expectedMinor: 4217, differenceMinor: 0, toleranceMinor: 1, reasons: [] },
    subtotal: part(3900), tax: part(317), tip: part<number>(null, false), discount: part<number>(null, false), number: part("INV-2026-0042"),
    lineItems: { sufficient: true, reasons: [], items: [{ description: "Latte", amountMinor: 3900, row: 3 }] }, ...over,
  });
  const withExtras = (over: Partial<Extras> = {}) => report(output({ extras: extras(over) }));
  const base = (): ReceiptExtraction => legacy();

  it("fills subtotal, tax and the document number when the evidence is sufficient", () => {
    const found = suggestReceiptFields(base(), withExtras());
    expect(found.filter((item) => ["subtotal", "tax", "receiptNumber"].includes(item.field))).toEqual([
      { field: "subtotal", value: "39.00", kind: "fills", reason: "parts_add_up" },
      { field: "tax", value: "3.17", kind: "fills", reason: "parts_add_up" },
      { field: "receiptNumber", value: "INV-2026-0042", kind: "fills", reason: "document_number_read" },
    ]);
  });
  it("offers no amount unless the arithmetic balances, and none that is flagged insufficient", () => {
    expect(suggestReceiptFields(base(), withExtras({ arithmetic: { status: "mismatch", expectedMinor: 1, differenceMinor: 5, toleranceMinor: 1, reasons: [] } })).some((item) => item.field === "subtotal" || item.field === "tax")).toBe(false);
    expect(suggestReceiptFields(base(), withExtras({ tax: part(317, false) })).some((item) => item.field === "tax")).toBe(false);
    expect(suggestReceiptFields(base(), withExtras({ number: part("INV-1", false) })).some((item) => item.field === "receiptNumber")).toBe(false);
  });
  it("is silent when the legacy value already agrees, offers a differing one as a choice, never as an edit", () => {
    const l = base();
    (l.tax as { value: string | null }).value = "3.17";
    (l.subtotal as { value: string | null }).value = "38.00";
    const found = suggestReceiptFields(l, withExtras());
    expect(found.some((item) => item.field === "tax")).toBe(false);
    expect(found.find((item) => item.field === "subtotal")).toMatchObject({ kind: "differs", value: "39.00" });
  });
  it("uses the minor units of a zero-decimal currency", () => {
    const found = suggestReceiptFields(base(), withExtras({ exponent: 0, subtotal: part(1000), tax: part(100) }));
    expect(found.find((item) => item.field === "tax")?.value).toBe("100");
  });
  it("shows line items only when sufficient and the legacy parser found none", () => {
    expect(suggestLineItems(base(), withExtras())).toEqual([{ description: "Latte", amount: "39.00" }]);
    expect(suggestLineItems(base(), withExtras({ lineItems: { sufficient: false, reasons: [], items: [{ description: "x", amountMinor: 1, row: 1 }] } }))).toEqual([]);
    const l = base();
    l.lineItems.push({ line: 1, description: "Latte", amount: "39.00" } as never);
    expect(suggestLineItems(l, withExtras())).toEqual([]);
  });
  it("through the real H6 layer: parts that add up are offered, a broken identity offers none", () => {
    const cell = (text: string, x: number, y: number) => ({ text, x, y, width: text.length * 9, height: 23, confidence: 0.95, words: [] });
    const doc = (total: string): OcrResult => ({
      engine: { id: "synthetic", version: "1" }, languages: ["en"], errors: [], unsupported: [],
      pages: [{ page: 1, width: 600, height: 800, rotation: 0, lines: [["CAFE EXAMPLE"], ["2026-03-04"], ["Latte", "4.50"], ["Muffin", "3.25"], ["Sub-total", "7.75"], ["SALES TAX", "0.62"], ["TOTAL", total]]
        .flatMap(([label, amount], index) => [cell(label, 36, 40 + index * 30), ...(amount ? [cell(amount, 500, 42 + index * 30)] : [])]) }],
    });
    const good = suggestReceiptFields(base(), shadowFinancialSafety(doc("8.37"), { today: "2026-03-05", deviceCurrency: null }));
    expect(good.find((item) => item.field === "tax")).toMatchObject({ value: "0.62", reason: "parts_add_up" });
    const bad = suggestReceiptFields(base(), shadowFinancialSafety(doc("9.99"), { today: "2026-03-05", deviceCurrency: null }));
    expect(bad.some((item) => item.field === "tax" || item.field === "subtotal")).toBe(false);
  });
});
