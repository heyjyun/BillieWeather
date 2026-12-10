// Receipt validation: per-field ok / needs_review / invalid from the receipt's own arithmetic and
// the currency's rules. Confidence is only a hint. Synthetic receipts only.
import validateCases from "../../fixtures/receipts/validate-cases.json";
import { parseReceiptText, receiptProven, validateReceipt, validateReceiptExtraction, type ReceiptValidationInput } from "../../src";

const base: ReceiptValidationInput = { merchant: "Blue Bottle", date: "2026-11-14", currency: "USD", total: "12.50" };
const today = "2026-11-20";

type Row = [string, Partial<ReceiptValidationInput>, Record<string, [string, string[]?]>, boolean | null];
// name, input overrides, expected { field: [status, reasons?] }, arithmetic balanced
const CASES: Row[] = [
  ["subtotal + tax = total", { subtotal: "11.50", tax: "1.00" }, { total: ["ok"], subtotal: ["ok"], tax: ["ok"] }, true],
  ["subtotal + tax − discount + tip = total", { total: "15.00", subtotal: "12.00", tax: "1.00", discount: "1.00", tip: "3.00" }, { total: ["ok"], discount: ["ok"], tip: ["ok"] }, true],
  ["one cent off is a mismatch", { total: "12.51", subtotal: "11.50", tax: "1.00" }, { total: ["needs_review", ["arithmetic_mismatch"]], subtotal: ["needs_review", ["arithmetic_mismatch"]] }, false],
  ["tip printed but not in the total", { total: "12.50", subtotal: "11.50", tax: "1.00", tip: "2.00" }, { total: ["needs_review", ["tip_not_in_total"]], tip: ["needs_review", ["tip_not_in_total"]] }, false],
  ["discount printed but not taken off", { total: "12.50", subtotal: "11.50", tax: "1.00", discount: "1.00" }, { discount: ["needs_review", ["discount_not_in_total"]] }, false],
  ["tax included in prices is not added", { total: "10.80", subtotal: "10.80", tax: "0.80", taxIncluded: true }, { total: ["ok"], tax: ["ok"] }, true],
  ["JPY has no minor unit", { currency: "JPY", total: "1200.50" }, { total: ["invalid", ["precision"]] }, null],
  ["KRW whole amounts are fine", { currency: "KRW", total: "15000", subtotal: "13636", tax: "1364" }, { total: ["ok"] }, true],
  ["three decimals are invalid in USD", { total: "12.505" }, { total: ["invalid", ["precision"]] }, null],
  ["missing total is invalid", { total: null }, { total: ["invalid", ["missing"]] }, null],
  ["zero total is invalid", { total: "0.00" }, { total: ["invalid", ["not_positive"]] }, null],
  ["negative tax is invalid", { tax: "-1.00" }, { tax: ["invalid", ["negative"]] }, null],
  ["31 November is invalid", { date: "2026-11-31" }, { date: ["invalid", ["date_invalid"]] }, null],
  ["a future date needs review", { date: "2026-12-25" }, { date: ["needs_review", ["date_future"]] }, null],
  ["an unknown currency is invalid", { currency: "XYZ" }, { currency: ["invalid", ["currency_unknown"]] }, null],
  ["no currency needs review", { currency: null }, { currency: ["needs_review", ["missing"]] }, null],
  ["no merchant needs review", { merchant: "" }, { merchant: ["needs_review", ["missing"]] }, null],
  ["tax larger than the total", { tax: "20.00" }, { tax: ["needs_review", ["exceeds_total"]] }, null],
  ["items that do not add up to the subtotal", { subtotal: "11.50", tax: "1.00", lineItems: [{ amount: "5.50" }, { amount: "5.00" }] }, { lineItems: ["needs_review", ["items_mismatch"]] }, true],
  ["items that add up", { subtotal: "11.50", tax: "1.00", lineItems: [{ amount: "5.50", quantityCheck: "ok" }, { amount: "6.00" }] }, { lineItems: ["ok"] }, true],
  ["quantity × unit price ≠ amount", { total: "5.00", lineItems: [{ amount: "5.00", quantityCheck: "mismatch" }] }, { lineItems: ["needs_review", ["quantity_mismatch"]] }, null],
];

describe("validateReceipt", () => {
  for (const [name, overrides, expected, balanced] of CASES) {
    it(name, () => {
      const result = validateReceipt({ ...base, ...overrides }, { today });
      for (const [field, [status, reasons]] of Object.entries(expected)) {
        expect(result.fields[field as keyof typeof result.fields].status, field).toBe(status);
        if (reasons) expect(result.fields[field as keyof typeof result.fields].reasons, field).toEqual(reasons);
      }
      expect(result.arithmetic.balanced).toBe(balanced);
    });
  }

  it("a different book currency is invalid: amounts are never converted", () => {
    expect(validateReceipt(base, { bookCurrency: "EUR" }).fields.currency).toEqual({ status: "invalid", reasons: ["currency_differs_from_book"] });
  });

  it("two currencies on one receipt need a decision, until the person sets one", () => {
    expect(validateReceipt(base, { currenciesSeen: ["USD", "CAD"] }).fields.currency.reasons).toEqual(["currency_conflict"]);
    expect(validateReceipt(base, { currenciesSeen: ["USD", "CAD"], edited: new Set(["currency"]) }).fields.currency.status).toBe("ok");
  });

  it("confidence only adds a hint, never clears a problem, and stops once the person edits", () => {
    const low = validateReceipt(base, { confidences: { total: 0.3 } });
    expect(low.fields.total).toEqual({ status: "needs_review", reasons: ["low_ocr_confidence"] });
    const edited = validateReceipt(base, { confidences: { total: 0.3 }, edited: new Set(["total"]) });
    expect(edited.fields.total.status).toBe("ok");
    const sure = validateReceipt({ ...base, subtotal: "11.50", tax: "2.00" }, { confidences: { total: 1, subtotal: 1, tax: 1 } });
    expect(sure.fields.total.status).toBe("needs_review");
  });
});

// The contract shared with Rails (Finance::ReceiptValidator, test/services/finance/receipt_validator_test.rb).
describe("validateReceipt (validate-cases.json, shared with Rails)", () => {
  type Shared = { name: string; input: ReceiptValidationInput; options: Record<string, unknown> & { edited?: string[] }; expect: { fields: Record<string, [string, string[]?]>; balanced: boolean | null } };
  for (const c of validateCases.cases as unknown as Shared[]) {
    it(c.name, () => {
      const { edited, ...options } = c.options;
      const result = validateReceipt(c.input, { ...options, ...(edited ? { edited: new Set(edited) as never } : {}) });
      for (const [field, [status, reasons]] of Object.entries(c.expect.fields)) {
        expect(result.fields[field as keyof typeof result.fields].status, field).toBe(status);
        if (reasons) expect(result.fields[field as keyof typeof result.fields].reasons, field).toEqual(reasons);
      }
      expect(result.arithmetic.balanced).toBe(c.expect.balanced);
    });
  }
});

describe("validateReceiptExtraction (parser output)", () => {
  it("a receipt that adds up is proven; the parser's own doubts are carried", () => {
    const good = parseReceiptText("CORNER CAFE\n2026-11-14\nLatte 5.50\nMuffin 6.00\nSubtotal 11.50\nTax 1.00\nTotal 12.50", { defaultCurrency: "USD", today, textConfidence: 0.98 });
    const validation = validateReceiptExtraction(good, { today, bookCurrency: "USD" });
    expect(validation.arithmetic.balanced).toBe(true);
    expect(validation.fields.lineItems.status).toBe("ok");
    expect(receiptProven(validation)).toBe(false); // the currency was assumed from the book: a person checks it
    expect(validation.fields.currency.reasons).toEqual(["currency_assumed"]);
    const inferred = parseReceiptText("SHOP\n2026-11-14\n4.00\n9.00", { defaultCurrency: "USD", today });
    expect(validateReceiptExtraction(inferred).fields.total.reasons).toContain("total_inferred");
  });

  it("scored lines, explicit currency, items and arithmetic make a receipt proven", () => {
    const good = parseReceiptText("CORNER CAFE\n2026-11-14\nLatte USD 5.50\nMuffin 6.00\nSubtotal 11.50\nTax 1.00\nTotal 12.50", { defaultCurrency: "USD", today, textConfidence: 0.98 });
    expect(receiptProven(validateReceiptExtraction(good, { today, bookCurrency: "USD" }))).toBe(true);
  });

  it("Japanese tax-inclusive receipt: 内税 is not added again", () => {
    const jp = parseReceiptText("ローソン\n2026年11月14日\nおにぎり ¥150\nお茶 ¥130\n小計 ¥280\n(内消費税 ¥20)\n合計 ¥280", { defaultCurrency: "JPY", today, textConfidence: 0.98 });
    expect(jp.taxIncluded).toBe(true);
    const validation = validateReceiptExtraction(jp, { today, bookCurrency: "JPY" });
    expect(validation.arithmetic.balanced).toBe(true);
    expect(validation.fields.total.status).toBe("ok");
  });

  it("items with a quantity line under the description", () => {
    const parsed = parseReceiptText("FARM MARKET\n2026-11-14\nBANANAS\n3 x 0.59   1.77\nBREAD 4.00\nSubtotal 5.77\nTotal 5.77", { defaultCurrency: "USD", today, textConfidence: 0.98 });
    expect(parsed.lineItems[0]).toMatchObject({ description: "BANANAS", quantity: "3", unitPrice: "0.59", amount: "1.77", quantityCheck: "ok" });
    expect(parsed.lineItems[1]).toMatchObject({ description: "BREAD", amount: "4.00", quantityCheck: null });
    expect(validateReceiptExtraction(parsed, { today }).fields.lineItems.status).toBe("ok");
  });

  it("a quantity × unit price that does not match the amount is reported", () => {
    const parsed = parseReceiptText("SHOP\n2026-11-14\nPENS 2 @ 1.50 3.50\nTotal 3.50", { defaultCurrency: "USD", today });
    expect(parsed.lineItems[0].quantityCheck).toBe("mismatch");
  });

  it("several currencies are reported", () => {
    const parsed = parseReceiptText("DUTY FREE\n2026-11-14\nTotal USD 20.00\nPaid EUR 18.40", { today });
    expect(parsed.currenciesSeen).toEqual(["EUR", "USD"]);
    expect(validateReceiptExtraction(parsed).fields.currency.reasons).toContain("currency_conflict");
  });
});
