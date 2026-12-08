// Flag cases shared with Rails (fixtures/semantics-v3-cases.json) and the flag-off equivalence guarantee: with every V3 flag
// off, the categorizer answers exactly as it did before (ADR-009: byte-identical).
import cases from "../fixtures/semantics-v3-cases.json";
import categorizeCases from "../fixtures/categorize-cases.json";
import precedence from "../fixtures/classification-precedence-cases.json";
import nlpCases from "../fixtures/nlp/engine-cases.json";
import { Categorizer, SEMANTICS_V3_FLAGS, buildAccountContext, emptyAccountContext, recategorizeUncategorized, type AccountContext, type SemanticsV3Flag, type SemanticsV3Overrides } from "../src";

const allOff: SemanticsV3Overrides = Object.fromEntries(Object.keys(SEMANTICS_V3_FLAGS).map((name) => [name, false]));
const cents = (amount: string) => Math.round(Number(amount) * 100);

describe("semantics V3 categorizer cases (shared fixture)", () => {
  for (const c of cases.cases as Array<{ name: string; description: string; amount: string; account_type: string; context?: { account_type?: string; account_subtype?: string }; flags: string[]; key: string | null; observations: string[] }>) {
    it(c.name, () => {
      const semanticsV3 = { ...allOff, ...Object.fromEntries(c.flags.map((flag) => [flag as SemanticsV3Flag, true])) };
      const context: AccountContext | null = c.context ? { ...emptyAccountContext, accountType: c.context.account_type ?? null, accountSubtype: c.context.account_subtype ?? null } : null;
      const result = new Categorizer([], { semanticsV3 }).explain(c.description, cents(c.amount), c.account_type as never, context);
      expect(result.key).toBe(c.key);
      expect((result.observations ?? []).map((o) => o.reason)).toEqual(c.observations);
    });
  }
});

describe("flag-off equivalence", () => {
  const plain = new Categorizer([]);
  const off = new Categorizer([], { semanticsV3: allOff });
  type Line = [string, number, string | null];
  const lines: Line[] = [
    ...(categorizeCases as Array<{ description: string; amount: string }>).map((c): Line => [c.description, cents(c.amount), null]),
    ...precedence.cases.map((c): Line => [c.description, cents(String(c.amount)), null]),
    ...(nlpCases.cases as Array<{ in: { description: string; amountMinor: number; accountType: string | null } }>).map((c): Line => [c.in.description, c.in.amountMinor, c.in.accountType]),
  ];
  it("explain is identical with every flag off, with or without an account context", () => {
    expect(lines.length).toBeGreaterThan(1400);
    const loan = { name: "Home loan", accountType: "loan", accountSubtype: "mortgage" };
    const context = buildAccountContext([loan], loan);
    for (const [description, amount, accountType] of lines) {
      const expected = plain.explain(description, amount, accountType as never);
      expect(off.explain(description, amount, accountType as never), `${description} ${amount}`).toEqual(expected);
      expect(expected).not.toHaveProperty("observations");
      // a context alone changes nothing either (only its account type fills in a missing one)
      if (accountType !== null) expect(off.explain(description, amount, accountType as never, context), `${description} ${amount}`).toEqual(expected);
    }
  });
  it("the sweep skips a p2p payment received only with the flag on", () => {
    const tx = [{ id: 1, description: "ZELLE PAYMENT FROM JOHN SMITH", amountCents: 5000, category: "Uncategorized" }] as never;
    expect(recategorizeUncategorized(tx, [], null, { semanticsV3: allOff })).toEqual([{ id: 1, category: "Income" }]);
    expect(recategorizeUncategorized(tx, [], null, { semanticsV3: { ...allOff, semv3_p2p_inflow_review: true } })).toEqual([]);
  });
});
