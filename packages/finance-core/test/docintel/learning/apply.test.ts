import { analyzeFinancialDocument } from "../../../src/docintel";
import { analyzeWithLearning } from "../../../src/docintel/learning/apply";
import { layoutSignature } from "../../../src/docintel/learning/signature";
import { emptyState, record } from "../../../src/docintel/learning/store";
import { assessFinancialDocument, STRICT_POLICY } from "../../../src/docintel/safety";
import { buildKnown } from "../safety/known";
import { ev } from "./helpers";

const cases = [...buildKnown("dev"), ...buildKnown("heldout")];
const scope = { userId: "alice", accountId: "acc1" };

function stateWith(signature: string, kind: Parameters<typeof ev>[2], value: string) {
  return [ev("alice", signature, kind, value), ev("alice", signature, kind, value)].reduce(record, emptyState("alice"));
}

describe("analyzeWithLearning", () => {
  it("with no state it equals the plain analysis", () => {
    const c = cases[5];
    const base = { today: c.today, deviceCurrency: c.deviceCurrency };
    const out = analyzeWithLearning(c.ocr, base, emptyState("alice"), scope);
    expect(out.document).toEqual(analyzeFinancialDocument(c.ocr, base));
    expect(out.hintsApplied).toEqual([]);
  });

  it("applies a date_order hint only where the document is ambiguous", () => {
    const ambiguous = cases.find((c) => analyzeFinancialDocument(c.ocr, { today: c.today, deviceCurrency: c.deviceCurrency }).issues.some((i) => i.code === "date_order_ambiguous"))!;
    const plain = { today: ambiguous.today, deviceCurrency: ambiguous.deviceCurrency };
    const signature = layoutSignature(analyzeFinancialDocument(ambiguous.ocr, plain));
    const state = stateWith(signature, "date_order", "dmy");
    const out = analyzeWithLearning(ambiguous.ocr, plain, state, scope);
    expect(out.hintsApplied).toHaveLength(1);
    expect(out.document.issues.some((i) => i.code === "date_order_ambiguous")).toBe(false);
    // The person's own choice is never overridden.
    const chosen = analyzeWithLearning(ambiguous.ocr, { ...plain, dateOrder: "mdy" }, state, scope);
    expect(chosen.hintsApplied).toEqual([]);
    expect(chosen.hintsIgnored[0].reason).toBe("person_chose");
    // A document that is not ambiguous ignores it.
    const clear = cases.find((c) => c.family === "stmt-signed-balance" && !analyzeFinancialDocument(c.ocr, { today: c.today, deviceCurrency: c.deviceCurrency }).issues.some((i) => i.code === "date_order_ambiguous"))!;
    const clearPlain = { today: clear.today, deviceCurrency: clear.deviceCurrency };
    const clearState = stateWith(layoutSignature(analyzeFinancialDocument(clear.ocr, clearPlain)), "date_order", "mdy");
    const ignored = analyzeWithLearning(clear.ocr, clearPlain, clearState, scope);
    expect(ignored.hintsApplied).toEqual([]);
    expect(ignored.hintsIgnored[0].reason).toBe("document_not_ambiguous");
    expect(ignored.document).toEqual(analyzeFinancialDocument(clear.ocr, clearPlain));
  });

  it("never overrides a currency the document states", () => {
    const c = cases.find((item) => item.family === "stmt-signed-balance" && analyzeFinancialDocument(item.ocr, { today: item.today, deviceCurrency: item.deviceCurrency }).currency.evidence.every((e) => e.code !== "book_currency_default") && item.truth.currency)!;
    const plain = { today: c.today, deviceCurrency: c.deviceCurrency };
    const state = stateWith(layoutSignature(analyzeFinancialDocument(c.ocr, plain)), "book_currency", "ZZZ");
    const out = analyzeWithLearning(c.ocr, plain, state, scope);
    expect(out.hintsApplied).toEqual([]);
    expect(out.hintsIgnored[0].reason).toBe("document_states_currency");
    expect(out.document.currency.value).toBe(analyzeFinancialDocument(c.ocr, plain).currency.value);
  });

  it("passes a book_currency hint through the weak channel and does not raise the H2 decision", () => {
    const withDefault = cases.filter((c) => {
      const d = analyzeFinancialDocument(c.ocr, { today: c.today, deviceCurrency: "QQQ" });
      return d.statement !== null && d.statement.transactions.length > 0 && d.currency.evidence.some((e) => e.code === "book_currency_default");
    });
    expect(withDefault.length).toBeGreaterThan(3);
    for (const c of withDefault.slice(0, 12)) {
      const plain = { today: c.today, deviceCurrency: "QQQ" };
      const hintValue = c.truth.currency ?? "EUR";
      const state = stateWith(layoutSignature(analyzeFinancialDocument(c.ocr, plain)), "book_currency", hintValue);
      const out = analyzeWithLearning(c.ocr, plain, state, scope);
      expect(out.hintsApplied).toHaveLength(1);
      expect(out.document.currency.value).toBe(hintValue);
      expect(out.document.currency.evidence.map((e) => e.code)).toContain("book_currency_default");
      expect(out.document.currency.evidence.map((e) => e.code)).not.toContain("chosen_by_person");
      const assessment = assessFinancialDocument(out.document, { today: c.today, policy: STRICT_POLICY });
      expect(assessment.ledgerWriteAuthorized).toBe(false);
      for (const tx of assessment.transactions) {
        expect(tx.decision).not.toBe("verified_candidate");
        const dimension = tx.fields.find((f) => f.field === "currency")?.dimensions.find((d) => d.dimension === "currency");
        expect(["weak", "absent"]).toContain(dimension?.grade);
      }
    }
  });
});
