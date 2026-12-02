// Cross-platform smart-match scoring core (src/recurring/matching.ts), ported from
// test/services/finance/recurring_matcher_test.rb's scoring-relevant cases. Deterministic fixtures only.
import { candidatesFor, evaluate, type MatchCandidateInput, type MatchTemplate } from "../../src/recurring/matching";

const fixedTemplate: MatchTemplate = { kind: "expense", accountId: 1, amountCents: 6000, amountKind: "fixed" };

function tx(id: number, amountCents: number, occurredOn: string, overrides: Partial<MatchCandidateInput> = {}): MatchCandidateInput {
  return { id, accountId: 1, kind: "expense", amountCents, occurredOn, ...overrides };
}

it("a fixed-amount exact match links a confident, unambiguous candidate", () => {
  const pool = [tx(1, -6000, "2027-03-01")];
  const result = evaluate(fixedTemplate, "2027-03-01", pool);
  expect(result.outcome).toBe("linked");
  expect(result.linkTransaction?.id).toBe(1);
});

it("a variable-amount rule matches a transaction outside the fixed tolerance but inside its estimated range", () => {
  const template: MatchTemplate = { kind: "expense", accountId: 1, amountCents: 6000, amountKind: "variable", estimatedMinCents: 7000, estimatedMaxCents: 11000 };
  const pool = [tx(1, -9500, "2027-03-01")];
  const result = evaluate(template, "2027-03-01", pool);
  expect(result.outcome).toBe("linked");
});

it("two similarly plausible candidates are left pending, not auto-linked", () => {
  const pool = [tx(1, -6000, "2027-03-01"), tx(2, -6050, "2027-03-02")];
  const result = evaluate(fixedTemplate, "2027-03-01", pool);
  expect(result.outcome).toBe("pending");
  expect(result.candidates).toHaveLength(2);
});

it("a lone candidate below the confidence floor is pending, not linked", () => {
  // Within the 2% tolerance on amount alone (diff 120 <= max(6000*0.02, 100) = 120) but 4 days out.
  const pool = [tx(1, -6120, "2027-03-05")];
  const result = evaluate(fixedTemplate, "2027-03-01", pool);
  expect(result.outcome).toBe("pending");
});

it("no candidate at all is none", () => {
  const result = evaluate(fixedTemplate, "2027-03-01", []);
  expect(result.outcome).toBe("none");
});

it("an unknown-amount template never gates on amount", () => {
  const template: MatchTemplate = { kind: "expense", accountId: 1, amountKind: "unknown" };
  const pool = [tx(1, -123456, "2027-03-01")];
  const result = evaluate(template, "2027-03-01", pool);
  expect(result.outcome).toBe("linked");
});

it("a sum of two unlinked transactions matching the expected amount surfaces as a partial-payment candidate, never auto-linked", () => {
  const template: MatchTemplate = { kind: "expense", accountId: 1, amountCents: 10000, amountKind: "fixed" };
  const pool = [tx(1, -6000, "2027-03-01"), tx(2, -4000, "2027-03-01")];
  const result = evaluate(template, "2027-03-01", pool);
  expect(result.outcome).toBe("pending");
  const candidate = result.candidates[0];
  expect([candidate.transaction.id, ...(candidate.partialWith ?? [])].sort()).toEqual([1, 2]);
});

it("a transfer template matches its FROM leg by account and kind, regardless of the TO account's currency", () => {
  const template: MatchTemplate = { kind: "transfer", accountId: 1, amountCents: 20000, amountKind: "fixed" };
  const fromLeg = tx(1, -20000, "2027-03-01", { kind: "transfer" });
  const unrelated = tx(2, -20000, "2027-03-01", { kind: "transfer", accountId: 2 }); // the TO leg, a different account
  const result = evaluate(template, "2027-03-01", [fromLeg, unrelated]);
  expect(result.outcome).toBe("linked");
  expect(result.linkTransaction?.id).toBe(1);
});

it("candidates from a different account or kind are excluded from the pool", () => {
  const pool = [tx(1, -6000, "2027-03-01", { accountId: 2 }), tx(2, -6000, "2027-03-01", { kind: "income" })];
  const result = candidatesFor(fixedTemplate, "2027-03-01", pool);
  expect(result).toHaveLength(0);
});
