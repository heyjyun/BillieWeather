// PWA-149: the Recurring page's screen-reader labels are localized in every supported language.
import { pageCopy } from "../../src/recurring/recurringMessages";

const LOCALES = ["en", "zh-CN", "zh-TW", "ja", "ko", "es"];

describe("recurring a11y labels", () => {
  it("has non-empty labels in every locale, translated for non-English locales", () => {
    const en = pageCopy("en").a11y;
    for (const locale of LOCALES) {
      const a11y = pageCopy(locale).a11y;
      expect(Object.keys(a11y).sort()).toEqual(Object.keys(en).sort());
      for (const [key, value] of Object.entries(a11y)) {
        expect(value, `${locale}.${key}`).not.toBe("");
        if (locale !== "en") expect(value, `${locale}.${key}`).not.toBe((en as Record<string, string>)[key]);
      }
    }
  });
});
