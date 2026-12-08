// B4: secondary receipt fields are offered only with evidence (field read well + arithmetic closes). Synthetic documents.
import { describe, expect, it } from "vitest";
import { emptyField, type Field, type FinancialDocument, type ReceiptUnderstanding } from "../src/docintel/ir";
import { currencyExponent, receiptExtras } from "../src/docintel/safety/receiptExtras";

const f = <T,>(value: T | null, status: Field<T>["status"] = "read", confidence: number | null = 0.95): Field<T> => ({ ...emptyField<T>(), value, status, confidence });
const doc = (receipt: Partial<ReceiptUnderstanding>, currency: string | null = "USD", exponent = 2): FinancialDocument => ({
  currency: f(currency), exponent,
  receipt: { merchant: f("Cafe"), date: f("2026-03-04"), dueDate: f(null), number: f(null), total: f(1100), subtotal: f(1000), tax: f(100), tip: f(null), discount: f(null), taxIncluded: false, lineItems: [], ...receipt },
}) as unknown as FinancialDocument;

describe("receiptExtras", () => {
  it("offers subtotal, tax, tip and discount when subtotal + tax + tip - discount = total", () => {
    const out = receiptExtras(doc({ total: f(1200), tip: f(250), discount: f(150) }))!;
    expect(out.arithmetic).toMatchObject({ status: "balances", expectedMinor: 1200 });
    expect([out.subtotal, out.tax, out.tip, out.discount].map((x) => x.sufficient)).toEqual([true, true, true, true]);
  });
  it("offers no amount when the identity fails (even when each is read well)", () => {
    const out = receiptExtras(doc({ total: f(1150) }))!;
    expect(out.arithmetic.status).toBe("mismatch");
    expect(out.subtotal.sufficient).toBe(false);
    expect(out.tax.sufficient).toBe(false);
    expect(out.tax.reasons).toContain("arithmetic_mismatch");
  });
  it("tolerates one minor unit of rounding, but none for a zero-decimal currency", () => {
    expect(receiptExtras(doc({ total: f(1101) }))!.arithmetic.status).toBe("balances");
    expect(receiptExtras(doc({ total: f(1102) }))!.arithmetic.status).toBe("mismatch");
    const yen = receiptExtras(doc({ total: f(1101), subtotal: f(1000), tax: f(100) }, "JPY", 0))!;
    expect(yen.arithmetic).toMatchObject({ status: "mismatch", toleranceMinor: 0 });
    expect(receiptExtras(doc({ total: f(1100), subtotal: f(1000), tax: f(100) }, "JPY", 0))!.tax.sufficient).toBe(true);
  });
  it("is not checkable without a printed subtotal or with a low-confidence total", () => {
    expect(receiptExtras(doc({ subtotal: f<number>(null) }))!.arithmetic.status).toBe("not_checkable");
    expect(receiptExtras(doc({ subtotal: f<number>(null) }))!.tax.sufficient).toBe(false);
    expect(receiptExtras(doc({ total: f(1100, "read", 0.5) }))!.arithmetic.status).toBe("not_checkable");
  });
  it("does not add a tax that is already inside the subtotal, and wants proof of it", () => {
    const inc = receiptExtras(doc({ taxIncluded: true, subtotal: f(1100), total: f(1100) }))!;
    expect(inc.arithmetic.status).toBe("balances");
    expect(inc.tax.sufficient).toBe(false);
    expect(receiptExtras(doc({ taxIncluded: true, subtotal: f(1100), total: f(1100), tax: f(100, "proven") }))!.tax.sufficient).toBe(true);
  });
  it("disagreement between the named currency's minor unit and the reading blocks the check", () => {
    expect(receiptExtras(doc({}, "JPY", 2))!.arithmetic.reasons).toContain("minor_unit_disagrees_with_currency");
    expect(currencyExponent("jpy")).toBe(0);
    expect(currencyExponent("XXX9")).toBeNull();
  });
  it("document number needs an identifier shape and a good read", () => {
    expect(receiptExtras(doc({ number: f("INV-2026-0042") }))!.number).toMatchObject({ value: "INV-2026-0042", sufficient: true });
    expect(receiptExtras(doc({ number: f("AB") }))!.number.sufficient).toBe(false);
    expect(receiptExtras(doc({ number: f("INV-2026-0042", "read", 0.4) }))!.number.sufficient).toBe(false);
  });
  it("line items are sufficient only when they add up to the subtotal", () => {
    const item = (description: string, amount: number, row: number) => ({ description, amount: f(amount), row });
    expect(receiptExtras(doc({ lineItems: [item("Coffee", 400, 1), item("Bagel", 600, 2)] }))!.lineItems.sufficient).toBe(true);
    const off = receiptExtras(doc({ lineItems: [item("Coffee", 400, 1), item("Bagel", 500, 2)] }))!.lineItems;
    expect(off.sufficient).toBe(false);
    expect(off.reasons).toContain("lines_do_not_add_up");
  });
  it("no receipt, no extras", () => { expect(receiptExtras({ receipt: null, currency: f("USD"), exponent: 2 } as unknown as FinancialDocument)).toBeNull(); });
});
