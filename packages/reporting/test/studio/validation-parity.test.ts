// The shared validation fixtures (also run by test/services/finance/reports/definition_validator_test.rb):
// validate.ts must still produce exactly the checked-in ok flag and issues for every case.
import fixture from "../../fixtures/validation/cases.json";
import { validateDefinition } from "../../src/studio/validate";

type Case = { name: string; definition: unknown; expected: { ok: boolean; issues: unknown[] } };

describe("validation parity fixtures", () => {
  const cases = (fixture as { cases: Case[] }).cases;
  it("cover every issue code validate.ts can emit", () => {
    const codes = new Set(cases.flatMap((c) => c.expected.issues.map((i) => (i as { code: string }).code)));
    for (const code of ["not_an_object", "too_large", "unsupported_schema", "invalid_title", "invalid_period", "invalid_custom_range", "range_too_long", "invalid_comparison",
      "invalid_currency", "too_many_filters", "invalid_filters", "unknown_dimension", "invalid_operator", "invalid_filter_values", "invalid_blocks", "too_many_blocks",
      "invalid_block", "invalid_block_id", "duplicate_block_id", "unknown_block_type", "invalid_width", "invalid_heading", "invalid_text", "invalid_metrics", "unknown_metric",
      "unknown_visualization", "dimension_count", "metric_count", "needs_ordered_dimension", "needs_daily_granularity", "mixed_units_need_normalization",
      "composition_needs_nonnegative_parts", "composition_overlapping_dimension", "composition_over_time", "stack_needs_additive_metric", "stack_overlapping_dimension",
      "waterfall_needs_flow_metric", "sankey_needs_category_or_account", "too_many_dimensions", "invalid_granularity", "invalid_level", "invalid_top", "invalid_sort",
      "invalid_query", "pivot_needs_two_dimensions_one_metric", "invalid_limit", "unknown_section", "invalid_commentary", "invalid_template_ref"]) {
      expect(codes.has(code), code).toBe(true);
    }
  });
  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(validateDefinition(c.definition)).toEqual(c.expected);
  });
});
