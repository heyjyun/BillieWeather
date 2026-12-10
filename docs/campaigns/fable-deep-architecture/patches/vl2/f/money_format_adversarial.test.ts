// VL2-f adversarial checks for 7aa3b8f2 (PWA-144). Copy into packages/finance-core/test/ to run.
import { formatMoney, formatMoneyWhole } from "../src/money";

const plain = (s: string) => s.replace(/[  ]/g, " ");

function legacy(cents: number, currency: string): string {
  const symbols: Record<string, string> = { USD: "$", CAD: "CA$", AUD: "A$", NZD: "NZ$", HKD: "HK$", EUR: "€", GBP: "£" };
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${cents < 0 ? "-" : ""}${symbols[currency]}${whole}.${String(abs % 100).padStart(2, "0")}`;
}

describe("formatMoney adversarial", () => {
  it("matches the legacy en output for USD/EUR/GBP/CAD/AUD/NZD/HKD across magnitudes up to the money limit", () => {
    const values = [0, 1, 5, 99, 100, 101, 12345, -1, -99, -100, -12345, 10 ** 12 + 1, 999_999_999_999_999, -999_999_999_999_999, 123_456_789_012_345];
    let seed = 7;
    for (let i = 0; i < 2000; i++) {
      seed = (seed * 48271) % 2147483647;
      values.push((seed % 2 ? 1 : -1) * (seed * 4093 % 10 ** 15));
    }
    for (const currency of ["USD", "EUR", "GBP", "CAD", "AUD", "NZD", "HKD"]) {
      for (const cents of values) expect(formatMoney(cents, currency), `${cents} ${currency}`).toBe(legacy(cents, currency));
    }
  });

  it("zero is never shown with a minus sign", () => {
    expect(formatMoney(-0, "USD")).toBe("$0.00");
    expect(formatMoneyWhole(-0, "USD")).toBe("$0");
    expect(formatMoneyWhole(-40, "USD")).toBe("$0"); // -0.40 rounds to zero on a chart axis
    expect(formatMoney(-40, "JPY")).toBe("¥0"); // -0.40 JPY rounds to zero
  });

  it("zero-exponent currencies round half away from zero symmetrically", () => {
    expect(formatMoney(150, "JPY")).toBe("¥2");
    expect(formatMoney(-150, "JPY")).toBe("-¥2");
  });

  it("3-decimal currencies show at most two digits (scale-2 storage)", () => {
    expect(plain(formatMoney(123456, "KWD"))).toMatch(/1,234\.56$/);
    expect(plain(formatMoney(123456, "BHD"))).not.toMatch(/\.\d{3}/);
  });

  it("each supported UI locale renders without throwing and keeps digits", () => {
    for (const locale of ["en", "es", "ja", "ko", "zh-CN", "zh-TW"]) {
      for (const currency of ["USD", "EUR", "JPY", "KRW", "CNY", "TWD"]) {
        expect(plain(formatMoney(-123456789, currency, locale)).replace(/\D/g, "").startsWith("123456")).toBe(true);
      }
    }
  });
});
