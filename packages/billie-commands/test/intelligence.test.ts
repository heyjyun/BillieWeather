import cases from "../fixtures/nl-intelligence-cases.json";
import {
  captureRows, describeAccounts, editField, fromMinor, operation, OPERATIONS, PlanInvalid, planAccounts, routeIntent, setSelected, toMinor, validatePlan,
  type ActionPlan,
} from "../src/intelligence";

const ctx = cases.context;
type Case = (typeof cases.cases)[number] & { ops?: Array<{ operation: string; entity: string; fields: Record<string, string | null>; states?: Record<string, string>; dependsOn?: string[] }>; unknown_includes?: Record<string, string[]> };

describe("shared NL intelligence fixtures (also run by Rails)", () => {
  for (const c of cases.cases as Case[]) {
    it(`${c.id}: ${c.kind}`, () => {
      const route = routeIntent(c.input, { entry: c.entry as never, ...ctx });
      expect(route.kind).toBe(c.kind);
      expect(route.operation).toBe(c.operation);
      if (!c.ops) return;
      const { operations } = describeAccounts(c.input, ctx);
      expect(operations.map((o) => o.operation)).toEqual(c.ops.map((o) => o.operation));
      c.ops.forEach((expected, i) => {
        const op = operations[i];
        expect(op.entity).toBe(expected.entity);
        for (const [name, value] of Object.entries(expected.fields)) expect([name, op.fields[name]?.value ?? null]).toEqual([name, value]);
        for (const [name, state] of Object.entries(expected.states ?? {})) expect([name, op.fields[name]?.state]).toEqual([name, state]);
        if (expected.dependsOn) expect(op.dependsOn).toEqual(expected.dependsOn);
      });
      for (const [ref, names] of Object.entries(c.unknown_includes ?? {})) expect(operations.find((o) => o.ref === ref)!.unknown).toEqual(expect.arrayContaining(names));
    });
  }
});

const REGRESSION = cases.cases[0].input;
const plan = () => planAccounts(REGRESSION, { entry: "accounts", ...ctx, idempotencyKey: "00000000-0000-4000-8000-000000000001" }) as ActionPlan;

describe("billie-actions/1 plan operations", () => {
  it("money is decimal-safe", () => {
    expect(toMinor("170,000")).toBe(17000000n);
    expect(toMinor("99251.3")).toBe(9925130n);
    expect(fromMinor(toMinor("0.1")! + toMinor("0.2")!)).toBe("0.30");
    expect(toMinor("12.345")).toBeNull();
  });

  it("the regression creates ONE liability for two cards and never invents values", () => {
    const p = plan();
    expect(p.intent).toMatchObject({ kind: "ACTION", operation: "account.create_batch" });
    const liabilities = p.operations.filter((o) => o.entity === "credit_facility");
    expect(liabilities).toHaveLength(1);
    const facility = liabilities[0];
    expect(facility.fields.outstanding_balance).toMatchObject({ value: null, state: "unknown" });
    expect(facility.fields.utilized_credit).toMatchObject({ value: "70748.70", state: "derived", note: "utilized_not_owed", editable: false });
    expect(JSON.stringify(p)).not.toMatch(/"interest_rate":\{"value":"/);
    expect(validatePlan(p)).toEqual([]);
  });

  it("edits change the plan without a model call and re-derive utilized credit", () => {
    const p = editField(plan(), "op2", "available_credit", "100000");
    expect(p.operations[1].fields.available_credit).toMatchObject({ value: "100000", state: "edited" });
    expect(p.operations[1].fields.utilized_credit.value).toBe("70000.00");
    const blank = editField(p, "op1", "balance", "  ");
    expect(blank.operations[0].fields.balance).toMatchObject({ value: null, state: "unknown" });
    expect(editField(p, "op2", "utilized_credit", "1").operations[1].fields.utilized_credit.value).toBe("70000.00"); // derived: not editable
  });

  it("deselecting the credit line deselects its cards; selecting a card selects its line", () => {
    const off = setSelected(plan(), "op2", false);
    expect(off.operations.map((o) => o.selected)).toEqual([true, false, false, false]);
    const back = setSelected(off, "op4", true);
    expect(back.operations.map((o) => o.selected)).toEqual([true, true, false, true]);
  });

  it("a card left without its line is refused by validation", () => {
    const p = plan();
    const broken: ActionPlan = { ...p, operations: p.operations.map((o) => (o.ref === "op2" ? { ...o, selected: false } : o)) };
    expect(validatePlan(broken)).toContainEqual({ ref: "op3", code: "dependency_not_selected" });
    expect(() => captureRows(broken, "en")).toThrow(PlanInvalid);
  });

  it("available credit above the limit is invalid", () => {
    expect(validatePlan(editField(plan(), "op2", "available_credit", "200000"))).toContainEqual({ ref: "op2", field: "available_credit", code: "available_exceeds_limit" });
  });

  it("capture rows: the savings account and one credit line carrying both cards", () => {
    const rows = captureRows(plan(), "en");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ type: "savings", currency: "CNY", amount: "338950.46", date: "2026-12-02", institution: "China Merchants Bank" });
    expect(rows[1]).toMatchObject({ type: "credit_card", currency: "CNY", amount: "", date: "", credit_limit: "170000.00", available_credit: "99251.30", shared_credit: "true", installments: "true" });
    expect(rows[1].cards).toEqual([{ currency: "CNY", label: "CNY Credit card" }, { currency: "USD", label: "USD Credit card", settles_into: "CNY", settlement_mode: "partial" }]);
    expect(rows[1].note).toContain("Amount owed: unknown");
    expect(rows[1].note).toContain("not the amount owed");
  });

  it("selective confirmation persists only the chosen rows, with edits", () => {
    const p = editField(setSelected(plan(), "op2", false), "op1", "currency", "USD");
    const rows = captureRows(p, "en");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "savings", currency: "USD", origins: {currency: "edited", name: "suggested", amount: "text"} });
  });

  it("the registry lists only operations with a handler as executable", () => {
    expect(operation("account.create_batch")?.handlers.web).toBeTruthy();
    expect(operation("installment.create")).toBeNull();
    for (const op of OPERATIONS) if (op.kind === "write") expect(op.confirmation).not.toBe("none");
  });
});
