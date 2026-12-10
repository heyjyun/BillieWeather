import { formatMoney, formatMoneyWhole } from "../src/money";

const plain = (s: string) => s.replace(/[  ]/g, " ");

describe("formatMoney", () => {
  it("keeps USD in en unchanged", () => {
    expect(formatMoney(123456, "USD")).toBe("$1,234.56");
    expect(formatMoney(-1234, "USD")).toBe("-$12.34");
    expect(formatMoney(5, "USD")).toBe("$0.05");
    expect(formatMoney(100000, "EUR")).toBe("€1,000.00");
    expect(formatMoney(100000, "GBP")).toBe("£1,000.00");
  });
  it("shows no fraction digits for JPY and KRW (scale-2 storage)", () => {
    expect(formatMoney(100000, "JPY")).toBe("¥1,000");
    expect(formatMoney(-100000, "JPY")).toBe("-¥1,000");
    expect(formatMoney(100000, "KRW")).not.toMatch(/\.\d/);
  });
  it("distinguishes CNY from JPY", () => {
    expect(formatMoney(100000, "CNY")).not.toBe(formatMoney(100000, "JPY"));
  });
  it("uses the locale separators", () => {
    expect(plain(formatMoney(123456, "EUR", "es"))).toBe("1234,56 €");
    expect(plain(formatMoney(123456789, "EUR", "de"))).toBe("1.234.567,89 €");
  });
  it("falls back for invalid currency or locale", () => {
    expect(formatMoney(123456, "ZZZZ")).toBe("ZZZZ 1,234.56");
    expect(formatMoney(123456, "USD", "not a locale!!")).toBe("$1,234.56");
  });
  it("formatMoneyWhole rounds to whole units without .00", () => {
    expect(formatMoneyWhole(123456, "USD")).toBe("$1,235");
    expect(plain(formatMoneyWhole(123456, "EUR", "es"))).toBe("1235 €");
    expect(formatMoneyWhole(0, "USD")).toBe("$0");
  });
});

it("omits the minus sign when the displayed amount is zero", () => {
  expect(formatMoney(-0, "USD")).toBe(formatMoney(0, "USD"));
  expect(formatMoney(-40, "JPY", "ja")).toBe(formatMoney(0, "JPY", "ja"));
  expect(formatMoney(-50, "JPY")).toBe("-¥1");
  expect(formatMoneyWhole(-40, "USD")).toBe("$0");
});
