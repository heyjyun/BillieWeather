// Shared parity cases with Finance::RecurringMatcher (test/services/finance/recurring_matcher_fixtures_test.rb):
// both sides replay packages/finance-core/fixtures/recurring-matching-cases.json and must agree.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES } from "../helpers";
import { evaluate, type EvaluationOutcome, type MatchCandidateInput, type MatchTemplate } from "../../src/recurring/matching";

interface Case {
  name: string;
  template: MatchTemplate;
  date: string;
  pool: MatchCandidateInput[];
  expectedOutcome: EvaluationOutcome;
  expectedTransactionId?: number;
  expectedPartialWith?: number[];
}

const cases: Case[] = JSON.parse(readFileSync(join(FIXTURES, "recurring-matching-cases.json"), "utf8")).cases;

describe("Finance::RecurringMatcher parity (recurring-matching-cases.json)", () => {
  for (const c of cases) {
    it(c.name, () => {
      const result = evaluate(c.template, c.date, c.pool);
      expect(result.outcome).toBe(c.expectedOutcome);
      if (c.expectedTransactionId !== undefined) expect(result.linkTransaction?.id).toBe(c.expectedTransactionId);
      if (c.expectedPartialWith) {
        const best = [...result.candidates].sort((a, b) => b.confidence - a.confidence)[0];
        expect([best.transaction.id, ...(best.partialWith ?? [])].sort()).toEqual([...c.expectedPartialWith].sort());
      }
    });
  }
});
