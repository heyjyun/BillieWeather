import { fold, foldIncludes } from "../src/services/searchFold";

describe("searchFold", () => {
  it("matches full-width Latin and digits against plain text", () => {
    expect(foldIncludes("STARBUCKS 123", "ＳＴＡＲＢＵＣＫＳ")).toBe(true);
    expect(foldIncludes("Invoice 123", "１２３")).toBe(true);
  });
  it("matches half-width katakana against full-width", () => {
    expect(foldIncludes("スターバックス", "ｽﾀｰﾊﾞｯｸｽ")).toBe(true);
  });
  it("folds case for accented letters", () => {
    expect(foldIncludes("Café", "CAFÉ")).toBe(true);
    expect(foldIncludes("CAFÉ", "café")).toBe(true);
  });
  it("tolerates null and undefined", () => {
    expect(fold(null)).toBe("");
    expect(foldIncludes(undefined, "x")).toBe(false);
    expect(foldIncludes(undefined, "")).toBe(true);
  });
});
