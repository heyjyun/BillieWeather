import { SEMANTICS_V3_FLAGS, isLoanProceedsText, semanticsV3Enabled, type SemanticsV3Flag } from "../src";

describe("semantics V3 flags (ADR-009 SEM-0)", () => {
  it("every flag defaults to off", () => {
    expect(Object.keys(SEMANTICS_V3_FLAGS).length).toBeGreaterThan(5);
    for (const [name, value] of Object.entries(SEMANTICS_V3_FLAGS)) {
      expect(value, name).toBe(false);
      expect(semanticsV3Enabled(name as SemanticsV3Flag)).toBe(false);
    }
  });
  it("an explicit override wins and an unknown flag is refused", () => {
    expect(semanticsV3Enabled("semv3_loan_labels", { semv3_loan_labels: true })).toBe(true);
    expect(semanticsV3Enabled("semv3_loan_labels", { semv3_review_queue: true })).toBe(false);
    expect(() => semanticsV3Enabled("nope" as SemanticsV3Flag)).toThrow();
  });
  it("recognizes loan proceeds wording as whole words or CJK substrings", () => {
    expect(isLoanProceedsText("personal loan disbursement")).toBe(true);
    expect(isLoanProceedsText("贷款发放 工商银行")).toBe(true);
    expect(isLoanProceedsText("loan disbursements")).toBe(false);
    expect(isLoanProceedsText("")).toBe(false);
  });
});
