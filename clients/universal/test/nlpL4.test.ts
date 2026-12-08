import { describe, expect, it } from "vitest";
import fixture from "../../../packages/finance-core/fixtures/nlp-l4/l4-escalation-cases.json";
import { decide, ESCALATE, NEVER, hasSafeText } from "../../../tools/nlp-bench/l4";
import { fnv, validate, mockAnswer, runL4 } from "../../../tools/nlp-bench/l4sim";
import type { BenchCase } from "../../../tools/nlp-bench/metrics";

// The shared fixture is also replayed by test/services/finance/nlp/escalation_parity_test.rb (Ruby).
describe("L4 escalation policy (bench port)", () => {
  it("covers every reason and at least 40 cases", () => {
    const seen = new Set(fixture.cases.map((entry) => entry.expect.reason));
    for (const reason of [...ESCALATE, ...NEVER]) expect(seen.has(reason), reason).toBe(true);
    expect(fixture.cases.length).toBeGreaterThanOrEqual(40);
  });

  it("gives every decision in the shared fixture", () => {
    for (const entry of fixture.cases) {
      const decision = decide({ reading: entry.reading as never, category: entry.category, locked: entry.locked, safeText: entry.safeText });
      expect({ id: entry.id, ...decision }, entry.id).toEqual({ id: entry.id, ...entry.expect });
    }
  });

  it("clean text test matches AiCategorizer.clean_text", () => {
    expect(hasSafeText("SQ *VANTA KILN 1234")).toBe(true);
    expect(hasSafeText("#1234 55 / 66")).toBe(false);
    expect(hasSafeText("深圳市某某科技")).toBe(true);
  });
});

describe("L4 mocked model", () => {
  const item = (over: Partial<BenchCase["expect"]> = {}, amountMinor = -500): BenchCase => ({ id: "x1", description: "QWERTY STUDIO", amountMinor, accountType: null, source: "bank", lang: "en", expect: { key: "shopping", accept: [], kind: "expense", merchant: null, ...over }, tags: [] });
  const decision = { escalate: true, reason: "unknown_merchant", candidates: [] } as const;
  const options = { answerRate: 0.6, errorRate: 0.1 };

  it("hashes deterministically into [0, 1)", () => {
    expect(fnv("d0001")).toBe(fnv("d0001"));
    expect(fnv("d0001")).not.toBe(fnv("d0002"));
    expect(fnv("d0001")).toBeGreaterThanOrEqual(0);
    expect(fnv("d0001")).toBeLessThan(1);
  });

  it("validates like L4Adapter.validate", () => {
    expect(validate("food.coffee", "out", [])).toEqual({ accepted: "food.coffee" });
    expect(validate(null, "out", [])).toEqual({ rejected: "abstained" });
    expect(validate("transfers", "out", [])).toEqual({ rejected: "not_allowed" });
    expect(validate("nonsense", "out", [])).toEqual({ rejected: "not_allowed" });
    expect(validate("income", "out", [])).toEqual({ rejected: "income_for_money_out" });
    expect(validate("income", "in", [])).toEqual({ accepted: "income" });
    expect(validate("shopping", "out", ["food"])).toEqual({ rejected: "outside_candidates" });
    expect(validate("food.coffee", "out", ["food"])).toEqual({ accepted: "food.coffee" });
    expect(validate("food", "out", ["food.coffee"])).toEqual({ rejected: "outside_candidates" });
    // a candidate set of only transfers leaves the answer unrestricted (Ruby candidate_names drops them)
    expect(validate("shopping", "out", ["transfers"])).toEqual({ accepted: "shopping" });
  });

  it("oracle answers gold, adversarial never does, noisy errs at its rate", () => {
    expect(mockAnswer("oracle", item(), "out", decision, options)).toBe("shopping");
    expect(mockAnswer("oracle", item({ key: null }), "out", decision, options)).toBeNull();
    for (const kind of ["adversarial", "adversarial-inside"] as const) expect(mockAnswer(kind, item(), "out", decision, options)).not.toBe("shopping");
    expect(mockAnswer("noisy", item(), "out", decision, { ...options, errorRate: 0 })).toBe("shopping");
    expect(mockAnswer("noisy", item(), "out", decision, { ...options, errorRate: 1 })).not.toBe("shopping");
    expect(mockAnswer("s1sim", item(), "out", decision, { ...options, answerRate: 1 })).toBe("shopping");
    expect(mockAnswer("s1sim", item(), "out", decision, { ...options, answerRate: 0 })).toBeNull();
    expect(mockAnswer("adversarial-inside", item({ key: "food.coffee" }), "out", { ...decision, candidates: ["food"] }, options)?.startsWith("food")).toBe(true);
  });

  it("sends only lines the base system left open and the policy allows", () => {
    const open = { key: null, band: "none", method: "none", reasons: ["unknown_merchant"], candidates: [], normalized: { folded: "qwerty studio", instructionText: false } };
    const base = { prediction: { key: null }, reading: open, category: null };
    const sent = runL4("oracle", item(), base, options);
    expect(sent).toMatchObject({ escalated: true, accepted: "shopping", violation: null });
    expect(runL4("oracle", item(), { ...base, prediction: { key: "food" } }, options).escalated).toBe(false);
    expect(runL4("oracle", item(), { ...base, reading: { ...open, reasons: ["money_in_without_refund_wording"] } }, options).escalated).toBe(false);
    expect(runL4("oracle", item(), { ...base, reading: { ...open, decided: true } }, options).escalated).toBe(false);
  });
});
