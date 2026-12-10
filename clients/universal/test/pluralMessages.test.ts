// PWA-148: counted messages use ICU-style plural selection so one reads "1 account", not "1 accounts".
import { interpolate, LOCALES, MESSAGES } from "../src/i18n";

const T = "{count, plural, one {# account} other {# accounts}}";

describe("interpolate plurals", () => {
  it("selects the singular and plural form by CLDR rules for English and Spanish", () => {
    expect(interpolate(T, { count: 1 }, "en")).toBe("1 account");
    expect(interpolate(T, { count: 0 }, "en")).toBe("0 accounts");
    expect(interpolate(T, { count: 2 }, "en")).toBe("2 accounts");
    expect(interpolate("{count, plural, one {# cuenta} other {# cuentas}}", { count: 1 }, "es")).toBe("1 cuenta");
  });
  it("uses the other form for languages without plurals and supports exact matches", () => {
    expect(interpolate("{count, plural, other {# 个账户}}", { count: 1 }, "zh-CN")).toBe("1 个账户");
    expect(interpolate("{count, plural, =0 {none} one {# item} other {# items}}", { count: 0 }, "en")).toBe("none");
  });
  it("keeps other placeholders and leaves plain strings alone", () => {
    expect(interpolate("{file}: {count, plural, one {# row} other {# rows}} read", { file: "a.csv", count: 1 }, "en")).toBe("a.csv: 1 row read");
    expect(interpolate("{count} things", { count: 3 })).toBe("3 things");
  });
  it("is used by the counted UI messages in every locale", () => {
    for (const locale of LOCALES) {
      const m = MESSAGES[locale];
      expect(interpolate(m.import.success, { file: "f", count: 1 }, locale), locale).not.toMatch(/[{}#]/);
    }
    expect(interpolate(MESSAGES.en.import.success, { file: "f", count: 1 }, "en")).toBe("f: 1 transaction imported.");
    expect(interpolate(MESSAGES.es.import.success, { file: "f", count: 1 }, "es")).toBe("f: 1 movimiento importado.");
    expect(interpolate(MESSAGES.en.settings.classification.accountsCount, { count: 1 }, "en")).toBe("1 account");
    expect(interpolate(MESSAGES.es.settings.classification.accountsCount, { count: 1 }, "es")).toBe("1 cuenta");
    expect(interpolate(MESSAGES.en.import.historyItem, { count: 1, date: "d" }, "en")).toBe("1 transaction · d");
  });
});
