import cases from "../../fixtures/precedence-guard-cases.json";
import { explainDecision, resolvePrecedence, type PrecedenceCandidate, type PrecedenceInvariants } from "../../src/personalClassification";

type Raw = { layer: number; source?: string; source_id?: string; category_key: string; kind_class?: string | null; hidden?: boolean };
const toCandidate = (r: Raw): PrecedenceCandidate => ({ layer: r.layer, source: r.source, sourceId: r.source_id ?? null, categoryKey: r.category_key, kindClass: (r.kind_class ?? null) as never, hidden: r.hidden === true });
const toFixed = (v: { category_key: string; kind_class?: string; invariant?: string } | undefined) => v && { categoryKey: v.category_key, kindClass: (v.kind_class ?? null) as never, invariant: v.invariant };

describe("personal precedence (shared fixture with Rails)", () => {
  for (const c of cases.cases as unknown as Array<{ name: string; direction: "in" | "out"; invariants: Record<string, never>; candidates: Raw[]; expect: Record<string, any> }>) {
    it(c.name, () => {
      const inv: PrecedenceInvariants = { fixed: toFixed(c.invariants.fixed), locked: toFixed(c.invariants.locked), fixedKindClass: c.invariants.fixed_kind_class };
      const d = resolvePrecedence(c.candidates.map(toCandidate), inv, c.direction);
      expect(d.categoryKey).toBe(c.expect.category_key);
      expect(d.layer).toBe(c.expect.layer);
      expect(d.sourceId).toBe(c.expect.source_id);
      expect(d.invariant).toBe(c.expect.invariant);
      expect(d.skipped).toEqual(c.expect.skipped);
      expect(d.proposals).toEqual(c.expect.proposals);
      if (c.expect.kind_class) expect(d.kindClass).toBe(c.expect.kind_class);
      expect(explainDecision(d).length).toBeGreaterThan(0);
    });
  }
});
