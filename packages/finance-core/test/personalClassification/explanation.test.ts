import { Categorizer } from "../../src";

const rules = [{ merchantKey: "zorblax atelier", income: false, category: "Health" as never }];

describe("personal explanations (ADR-010 PCI-2)", () => {
  it("are absent unless asked for, and never change the category", () => {
    const off = new Categorizer(rules, { nlp: false });
    const on = new Categorizer(rules, { nlp: false, personalExplanations: true });
    const a = off.explain("Zorblax Atelier", -500);
    expect("layer" in a).toBe(false);
    const b = on.explain("Zorblax Atelier", -500);
    expect(b.category).toBe(a.category);
    expect(b.layer).toBe(2);
    expect(b.sourceId).toBe("merchant_rule:out:zorblax atelier");
  });

  it("reports the lexicon layer for a built-in merchant and none for an unknown line", () => {
    const on = new Categorizer([], { nlp: false, personalExplanations: true });
    const known = on.explain("STARBUCKS STORE 1234", -450);
    expect(known.layer).toBe(5);
    expect(known.sourceId).toBeNull();
    expect(on.explain("Qwxz Nonesuch", -450).layer).toBeNull();
  });

  it("matches the flag-off result over a sample of lines", () => {
    const off = new Categorizer(rules, { nlp: false });
    const on = new Categorizer(rules, { nlp: false, personalExplanations: true });
    for (const [d, a] of [["PAYROLL ACME", 300000], ["ZELLE TO SAM", -5000], ["STARBUCKS", -450], ["Zorblax Atelier", -500], ["CARD PAYMENT THANK YOU", 10000]] as const) {
      expect(on.explain(d, a).category).toBe(off.explain(d, a).category);
      expect(on.explain(d, a).reason).toBe(off.explain(d, a).reason);
    }
  });
});
