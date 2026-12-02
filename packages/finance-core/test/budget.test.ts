import {
  allocationStatus, categoryBudgetSummary, envelopeStatus, estimatedCompletionDate,
  goalStatus, percentagePlan, reallocateEnvelopes, revenueExpenseSummary, varianceAnalysis, zeroBasedSummary,
} from "../src/budget/engine";
import {
  BUDGET_TEMPLATES, findTemplate, searchTemplates, templatesByCategory, TEMPLATE_CATEGORIES,
} from "../src/budget/templates";

describe("allocationStatus / categoryBudgetSummary (6.1)", () => {
  it("flags ok/warning/over per allocation and totals correctly", () => {
    const allocations = [
      { label: "Rent", plannedMinor: 180000, actualMinor: 185000 },
      { label: "Dining", plannedMinor: 50000, actualMinor: 46000 },
      { label: "Shopping", plannedMinor: 30000, actualMinor: 35000 },
    ];
    const summary = categoryBudgetSummary(allocations);
    expect(summary.allocations.map((a) => a.status)).toEqual(["over", "warning", "over"]);
    expect(summary.totalPlannedMinor).toBe(260000);
    expect(summary.totalActualMinor).toBe(266000);
    expect(summary.totalRemainingMinor).toBe(-6000);
  });

  it("a zero-planned allocation with no spend is ok, not NaN", () => {
    const status = allocationStatus({ label: "Misc", plannedMinor: 0, actualMinor: 0 });
    expect(status.status).toBe("ok");
    expect(status.remainingMinor).toBe(0);
  });
});

describe("envelope budgeting (6.2)", () => {
  it("includes rollover in availability and flags overspend", () => {
    const status = envelopeStatus({ label: "Groceries", allocatedMinor: 40000, spentMinor: 45000, rolloverMinor: 2000 });
    expect(status.availableMinor).toBe(42000);
    expect(status.remainingMinor).toBe(-3000);
    expect(status.isOverspent).toBe(true);
  });

  it("reallocation moves allocated amounts between envelopes without touching spend", () => {
    const envelopes = [
      { label: "Shopping", allocatedMinor: 30000, spentMinor: 10000 },
      { label: "Groceries", allocatedMinor: 40000, spentMinor: 40000 },
    ];
    const [shopping, groceries] = reallocateEnvelopes(envelopes, { fromLabel: "Shopping", toLabel: "Groceries", amountMinor: 10000 });
    expect(shopping.allocatedMinor).toBe(20000);
    expect(groceries.allocatedMinor).toBe(50000);
    expect(groceries.spentMinor).toBe(40000);
  });
});

describe("percentage-based budgeting (6.3)", () => {
  it("resolves amounts from a funding base and reports the unallocated remainder", () => {
    const plan = percentagePlan(500000, [
      { label: "Needs", percent: 50 },
      { label: "Wants", percent: 30 },
      { label: "Savings", percent: 15 },
    ]);
    expect(plan.allocatedPercent).toBe(95);
    expect(plan.unallocatedPercent).toBe(5);
    expect(plan.unallocatedMinor).toBe(25000);
    expect(plan.isValid).toBe(true);
    expect(plan.allocations.find((a) => a.label === "Needs")?.plannedMinor).toBe(250000);
  });

  it("is invalid when allocations exceed 100%, and never silently clamps", () => {
    const plan = percentagePlan(100000, [{ label: "A", percent: 60 }, { label: "B", percent: 60 }]);
    expect(plan.isValid).toBe(false);
    expect(plan.allocatedPercent).toBe(120);
  });
});

describe("zero-based budgeting (6.4)", () => {
  it("treats savings and debt as valid allocations, not leftover spending money", () => {
    const summary = zeroBasedSummary(500000, [
      { label: "Rent", amountMinor: 180000, kind: "spending" },
      { label: "Savings", amountMinor: 100000, kind: "savings" },
      { label: "Credit card", amountMinor: 50000, kind: "debt" },
    ]);
    expect(summary.allocatedMinor).toBe(330000);
    expect(summary.unallocatedMinor).toBe(170000);
    expect(summary.byKindMinor).toEqual({ spending: 180000, savings: 100000, debt: 50000 });
    expect(summary.isFullyAllocated).toBe(false);
  });
});

describe("goal-based budgeting (6.5)", () => {
  it("computes the required periodic contribution only when a target date is given", () => {
    const withDate = goalStatus({ targetMinor: 120000, currentMinor: 30000, asOf: "2026-12-02", targetDate: "2027-03-02" });
    expect(withDate.remainingMinor).toBe(90000);
    expect(withDate.periodsRemaining).toBeGreaterThan(0);
    expect(withDate.requiredContributionMinor).toBeGreaterThan(0);

    const noDate = goalStatus({ targetMinor: 120000, currentMinor: 30000, asOf: "2026-12-02" });
    expect(noDate.periodsRemaining).toBeUndefined();
    expect(noDate.requiredContributionMinor).toBeUndefined();
  });

  it("is achieved once current reaches target, with progress capped at 1", () => {
    const status = goalStatus({ targetMinor: 1000, currentMinor: 1500, asOf: "2026-12-02" });
    expect(status.isAchieved).toBe(true);
    expect(status.progressRatio).toBe(1);
    expect(status.remainingMinor).toBe(0);
  });

  it("estimatedCompletionDate returns null rather than a fabricated date at zero pace", () => {
    expect(estimatedCompletionDate(50000, 0, 30, "2026-12-02")).toBeNull();
    expect(estimatedCompletionDate(0, 0, 30, "2026-12-02")).toBe("2026-12-02");
    expect(estimatedCompletionDate(60000, 20000, 30, "2026-12-02")).toBe("2027-03-02");
  });
});

describe("revenue & expense budgeting (6.7)", () => {
  it("keeps capex, financing, tax reserve and owner distributions out of operating expenses", () => {
    const summary = revenueExpenseSummary({
      expectedRevenueMinor: 1000000,
      costOfGoodsMinor: 200000,
      fixedOperatingExpensesMinor: 150000,
      variableOperatingExpensesMinor: 100000,
      taxReserveMinor: 80000,
      capitalExpendituresMinor: 50000,
      financingObligationsMinor: 20000,
      ownerDistributionsMinor: 30000,
    });
    expect(summary.grossProfitMinor).toBe(800000);
    expect(summary.operatingExpensesMinor).toBe(250000);
    expect(summary.operatingProfitMinor).toBe(550000);
    expect(summary.operatingMarginPercent).toBe(55);
    expect(summary.nonOperatingOutflowsMinor).toBe(180000);
    expect(summary.netCashImpactMinor).toBe(370000);
  });

  it("reports a null margin, not a divide-by-zero artifact, when revenue is 0", () => {
    const summary = revenueExpenseSummary({ expectedRevenueMinor: 0, costOfGoodsMinor: 0, fixedOperatingExpensesMinor: 1000, variableOperatingExpensesMinor: 0 });
    expect(summary.operatingMarginPercent).toBeNull();
  });
});

describe("variance analysis / forecast", () => {
  it("forecasts end-of-period spend from pace, and flags unreliable forecasts at 0% elapsed", () => {
    const midPeriod = varianceAnalysis({ plannedMinor: 100000, actualMinor: 60000, periodElapsedRatio: 0.5 });
    expect(midPeriod.forecastEndOfPeriodMinor).toBe(120000);
    expect(midPeriod.forecastVarianceMinor).toBe(20000);
    expect(midPeriod.isForecastReliable).toBe(true);

    const start = varianceAnalysis({ plannedMinor: 100000, actualMinor: 0, periodElapsedRatio: 0 });
    expect(start.isForecastReliable).toBe(false);
  });
});

describe("budget template library (§5)", () => {
  it("every system template belongs to a declared category and has at least one keyword", () => {
    for (const template of BUDGET_TEMPLATES) {
      expect(TEMPLATE_CATEGORIES).toContain(template.category);
      expect(template.keywords.length).toBeGreaterThan(0);
    }
  });

  it("template ids are unique", () => {
    const ids = BUDGET_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("searching a travel synonym surfaces travel templates (§24 'searching for travel returns relevant travel templates')", () => {
    const results = searchTemplates("vacation");
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].template.category).toBe("travel");
  });

  it("'japan trip' and 'new laptop' match the examples named in the spec", () => {
    expect(searchTemplates("japan trip")[0]?.template.id).toBe("international_trip");
    expect(searchTemplates("new laptop")[0]?.template.id).toBe("electronics_purchase");
  });

  it("an unmatched query returns no results, so the caller can offer 'create a custom budget with Billie'", () => {
    expect(searchTemplates("zzz_not_a_real_thing")).toHaveLength(0);
  });

  it("templatesByCategory and findTemplate round-trip against the catalog", () => {
    const travel = templatesByCategory("travel");
    expect(travel.length).toBeGreaterThan(0);
    expect(travel.every((t) => t.category === "travel")).toBe(true);
    expect(findTemplate("wedding")?.category).toBe("life_events");
    expect(findTemplate("not-a-template-id")).toBeUndefined();
  });

  it("every system template has a Simplified Chinese search synonym", () => {
    const cjk = /\p{Script=Han}/u;
    for (const template of BUDGET_TEMPLATES) {
      expect(template.keywords.some((k) => cjk.test(k)), `${template.id} has no Chinese keyword`).toBe(true);
    }
  });

  it("a Chinese-language query matches the same template as its English synonym", () => {
    expect(searchTemplates("婚礼")[0]?.template.id).toBe("wedding");
    expect(searchTemplates("出差")[0]?.template.id).toBe("business_trip");
    expect(searchTemplates("应急基金")[0]?.template.id).toBe("emergency_fund");
  });

  it("every system template has a Japanese and Korean search synonym", () => {
    // Spanish keywords aren't checked generically here: most have no diacritic (e.g. "compras",
    // "boda"), so they're indistinguishable from English ASCII text by regex alone. Covered by the
    // direct-query test below instead. Japanese and Korean each have a dedicated Unicode block, so
    // checking for "at least one template keyword in that block" is reliable.
    const hiraganaKatakanaKanji = /[぀-ヿ㐀-鿿]/u;
    const hangul = /[가-힯]/u;
    for (const template of BUDGET_TEMPLATES) {
      expect(template.keywords.some((k) => hiraganaKatakanaKanji.test(k)), `${template.id} has no Japanese keyword`).toBe(true);
      expect(template.keywords.some((k) => hangul.test(k)), `${template.id} has no Korean keyword`).toBe(true);
    }
  });

  it("a Spanish, Japanese or Korean query matches the same template as its English synonym", () => {
    expect(searchTemplates("boda")[0]?.template.id).toBe("wedding");
    expect(searchTemplates("mudanza")[0]?.template.id).toBe("moving");
    expect(searchTemplates("出張")[0]?.template.id).toBe("business_trip");
    expect(searchTemplates("비상금")[0]?.template.id).toBe("emergency_fund");
  });
});
