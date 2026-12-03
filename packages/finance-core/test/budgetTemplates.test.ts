import draftFixture from "../fixtures/budget-template-drafts.json";
import library from "../schema/budget-templates.json";
import { BUDGET_METHODS } from "../src/ledger/domain";
import { BUDGET_PERIOD_KINDS, periodProblems } from "../src/budget/periods";
import { scopeProblems } from "../src/budget/scopes";
import {
  BUDGET_TEMPLATES, BUDGET_VIEWS, TEMPLATE_CATEGORIES, featuredTemplates, personalTemplateEntry, personalTemplateProblems, reuseDraftFor, searchTemplates, templateDraft,
} from "../src/budget/templates";

const ctx = { today: "2026-12-03", currency: "USD", monthStartDay: 1 };

describe("template library data (§5.1)", () => {
  it("has every category with templates, and every field the library needs", () => {
    expect(BUDGET_TEMPLATES.length).toBe(library.templates.length);
    expect(BUDGET_TEMPLATES.length).toBeGreaterThanOrEqual(37);
    for (const category of TEMPLATE_CATEGORIES) expect(BUDGET_TEMPLATES.some((t) => t.category === category), category).toBe(true);
    for (const t of BUDGET_TEMPLATES) {
      expect(t.name && t.description && t.icon, t.id).toBeTruthy();
      expect(BUDGET_METHODS, t.id).toContain(t.recommendedMethod);
      expect(BUDGET_PERIOD_KINDS, t.id).toContain(t.recommendedPeriod);
      expect(BUDGET_VIEWS, t.id).toContain(t.recommendedView);
      expect(t.purpose, t.id).toBe(t.category);
      expect(typeof t.popular).toBe("boolean");
      expect(t.blueprint, t.id).toBeTruthy();
    }
  });

  it("includes every example template the spec names", () => {
    const names = BUDGET_TEMPLATES.map((t) => t.id);
    for (const id of ["monthly_living", "household_expenses", "groceries", "dining_out", "rent", "utilities", "subscriptions", "international_trip", "domestic_trip", "weekend_getaway", "vacation", "business_trip", "road_trip",
      "general_shopping", "clothing", "electronics_purchase", "furniture", "holiday_shopping", "major_purchase", "wedding", "moving", "home_renovation", "new_baby", "birthday_celebration",
      "emergency_fund", "savings_goal", "debt_repayment", "home_down_payment", "tuition", "study_abroad", "professional_training", "books_supplies", "exam_fees",
      "medical_expenses", "dental_care", "fitness", "health_insurance", "pet_healthcare", "vehicle_purchase", "vehicle_maintenance", "commuting", "transportation_expenses",
      "business_operations", "freelance_income_expenses", "marketing", "business_equipment", "startup_expenses", "personal_project", "business_project", "event_planning", "research_development", "custom_blank"]) {
      expect(names, id).toContain(id);
    }
  });

  it("every built-in method has at least one template", () => {
    for (const method of BUDGET_METHODS) expect(BUDGET_TEMPLATES.some((t) => t.recommendedMethod === method), method).toBe(true);
  });
});

describe("template → draft (§5.4): a real, method-specific draft for every template", () => {
  for (const template of BUDGET_TEMPLATES) {
    it(template.id, () => {
      const draft = templateDraft(template, ctx);
      expect(draft.templateId).toBe(template.id);
      expect(draft.method).toBe(template.recommendedMethod);
      expect(draft.period.kind).toBe(template.recommendedPeriod);
      expect(periodProblems(draft.period).filter((p) => p !== "ends_on_required")).toEqual([]);
      expect(scopeProblems(draft.scope)).toEqual([]);
      expect(draft.amountMinor).toBeNull(); // never invented
      expect(draft.required.length).toBeGreaterThan(0);
      expect(draft.currency).toBe("USD");
      switch (draft.method) {
        case "category":
        case "envelope":
        case "zero_based":
          expect(draft.allocations.length).toBeGreaterThanOrEqual(2);
          expect(draft.allocations.every((a) => a.plannedMinor === null)).toBe(true);
          expect(draft.required).toContain("allocations.plannedMinor");
          break;
        case "percentage":
          expect(draft.percentages.reduce((t, p) => t + p.percent, 0)).toBe(100);
          expect(draft.fundingBase).toBe("income");
          break;
        case "goal":
          expect(draft.goal).toMatchObject({ targetMinor: null, frequency: "monthly" });
          expect(draft.required).toContain("goal.targetMinor");
          break;
        case "revenue_expense":
          expect(draft.forecast).not.toBeNull();
          expect(Object.values(draft.forecast!).every((v) => v === null)).toBe(true);
          expect(draft.scope.include?.activity).toEqual(["business"]);
          break;
        case "hybrid":
          expect(draft.methods.length).toBeGreaterThanOrEqual(2);
          break;
        case "simple":
          expect(draft.allocations).toEqual([]);
          expect(draft.required).toContain("amountMinor");
          break;
      }
      if (draft.period.kind === "custom_range") expect(draft.required).toContain("period.endsOn");
      expect(draft.notifications.enabled).toBe(true);
      expect(draft.automation.autoRenew).toBe(false);
    });
  }

  it("is pure: the same template and context give the same draft, and drafts don't share state", () => {
    const template = BUDGET_TEMPLATES.find((t) => t.id === "wedding")!;
    const a = templateDraft(template, ctx);
    const b = templateDraft(template, ctx);
    expect(a).toEqual(b);
    a.allocations[0].label = "changed";
    expect(templateDraft(template, ctx).allocations[0].label).not.toBe("changed");
  });

  it("maps unambiguous categories into the scope, and hints when lines need mapping", () => {
    expect(templateDraft(BUDGET_TEMPLATES.find((t) => t.id === "monthly_living")!, ctx).scope.include?.categories).toEqual(["Housing", "Food & dining", "Transport", "Utilities", "Shopping", "Health"]);
    expect(templateDraft(BUDGET_TEMPLATES.find((t) => t.id === "groceries")!, ctx).scope.include).toEqual({ categories: ["Food & dining"], includeDescendants: true });
    const wedding = templateDraft(BUDGET_TEMPLATES.find((t) => t.id === "wedding")!, ctx);
    expect(wedding.scope.include).toEqual({});
    expect(wedding.hints).toContain("map_line_categories");
    expect(templateDraft(BUDGET_TEMPLATES.find((t) => t.id === "international_trip")!, ctx).hints).toContain("choose_local_currency");
  });

  it("reuses a dated draft for a future period, keeping its length", () => {
    const draft = { ...templateDraft(BUDGET_TEMPLATES.find((t) => t.id === "wedding")!, ctx), period: { kind: "custom_range" as const, startsOn: "2026-12-20", endsOn: "2027-01-04" } };
    expect(reuseDraftFor(draft, "2027-12-20").period).toEqual({ kind: "custom_range", startsOn: "2027-12-20", endsOn: "2028-01-04" });
  });
});

describe("template search (§5.2)", () => {
  it("names, synonyms, categories, localized terms and natural language", () => {
    expect(searchTemplates("vacation")[0].template.category).toBe("travel");
    expect(searchTemplates("japan trip")[0].template.id).toBe("international_trip");
    expect(searchTemplates("new laptop")[0].template.id).toBe("electronics_purchase");
    expect(searchTemplates("travel").every((r) => r.score > 0)).toBe(true);
    expect(searchTemplates("I'm planning a road trip with friends")[0].template.id).toBe("road_trip");
    expect(searchTemplates("saving for a new sofa")[0].template.id).toBe("furniture");
    expect(searchTemplates("家賃")[0].template.id).toBe("rent");
    expect(searchTemplates("치과")[0].template.id).toBe("dental_care");
    expect(searchTemplates("vacaciones")[0].template.id).toBe("vacation");
    expect(searchTemplates("ＢＯＤＡ")[0].template.id).toBe("wedding"); // full-width input normalizes
    expect(searchTemplates("zzz_not_a_real_thing")).toEqual([]);
  });

  it("includes personal templates and ranks them first on ties", () => {
    const base = templateDraft(BUDGET_TEMPLATES.find((t) => t.id === "groceries")!, ctx);
    const mine = personalTemplateEntry({ id: "p1", name: "Groceries (family of four)", keywords: ["costco"], draft: base });
    const results = searchTemplates("groceries", [...BUDGET_TEMPLATES, mine]);
    expect(results[0].template.id).toBe("p1");
    expect(searchTemplates("costco", [...BUDGET_TEMPLATES, mine]).map((r) => r.template.id)).toEqual(["p1"]);
  });

  it("featured grid starts with popular templates", () => {
    const featured = featuredTemplates(8);
    expect(featured).toHaveLength(8);
    expect(featured.every((t) => t.popular)).toBe(true);
  });

  it("validates personal templates", () => {
    const draft = templateDraft(BUDGET_TEMPLATES[0], ctx);
    expect(personalTemplateProblems({ name: "Mine", draft }, BUDGET_METHODS)).toEqual([]);
    expect(personalTemplateProblems({ name: " ", draft }, BUDGET_METHODS)).toEqual(["name_required"]);
    expect(personalTemplateProblems({ name: "x".repeat(101), description: "y".repeat(501), draft: { ...draft, view: "radar" as never }, category: "nope" }, BUDGET_METHODS))
      .toEqual(["name_too_long", "description_too_long", "category_invalid", "view_invalid"]);
  });
});

describe("template draft parity fixture (shared with Rails)", () => {
  it("matches templateDraft for every system template", () => {
    const drafts = Object.fromEntries(BUDGET_TEMPLATES.map((t) => [t.id, templateDraft(t, draftFixture.context)]));
    expect(JSON.parse(JSON.stringify(drafts))).toEqual(draftFixture.drafts);
  });
});
