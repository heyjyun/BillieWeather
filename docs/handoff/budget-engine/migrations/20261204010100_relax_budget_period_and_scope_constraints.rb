# Follow-up to 20261204010000, NOT strictly additive, so it needs the Director's review before it lands:
# it relaxes two existing constraints (no data is read, written or removed; every existing row satisfies both
# the old and the new rules):
# - finance_budgets_period: widened from month/year to every Budget spec §7 period kind (a strict superset);
# - index_finance_budgets_on_scope: replaced by index_finance_budgets_on_legacy_scope, the same uniqueness
#   restricted to LIVE (scheduled/active/paused) legacy-shaped budgets (no name, no dates, no compound scope):
#   drafts, completed and archived budgets (§12: not monitored) and named, dated or compound budgets (§13
#   "multiple budgets simultaneously") may share a period and scope (Agent C's request folded in).
# Reversible (`change`); rollback restores both original definitions. Requires the columns of 20261204010000.
# After it lands, widen "budget_periods" in packages/finance-core/schema/financial-schema.json to the
# budget_period_kinds list, so Finance::Budget accepts the new periods.
class RelaxBudgetPeriodAndScopeConstraints < ActiveRecord::Migration[8.1]
  OLD_PERIODS = "period::text = ANY (ARRAY['month'::character varying::text, 'year'::character varying::text])"
  NEW_PERIODS = "period::text = ANY (ARRAY['daily', 'weekly', 'biweekly', 'month', 'quarter', 'year', 'custom_range', 'one_time', 'until_goal_reached'])"
  LEGACY_SCOPE = "user_id, period, COALESCE(category, ''::character varying), COALESCE(project_id, (0)::bigint)"

  def change
    remove_check_constraint :finance_budgets, OLD_PERIODS, name: "finance_budgets_period"
    add_check_constraint :finance_budgets, NEW_PERIODS, name: "finance_budgets_period"

    remove_index :finance_budgets, LEGACY_SCOPE, name: "index_finance_budgets_on_scope", unique: true, if_exists: true
    add_index :finance_budgets, LEGACY_SCOPE, name: "index_finance_budgets_on_legacy_scope", unique: true,
      where: "status::text = ANY (ARRAY['scheduled', 'active', 'paused']) AND starts_on IS NULL AND ends_on IS NULL AND scope_rules = '{}'::jsonb AND name IS NULL"
  end
end
