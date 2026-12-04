# Cash Flow Forecast 2.0, Data Loop D (owner spec; see 3a421bc2 and
# app/services/finance/forecast_patterns.rb): reuses Finance::Knowledge / Finance::KnowledgeRevision /
# Finance::LearningScope (the same versioned/auditable/reversible, tenant-scoped engine the merchant
# categorization "Knowledge Center" and InsightPatterns already use) instead of a second learning
# engine. Finance::KnowledgeRevision's own check constraint hardcodes which pattern keys a
# category_id-less row may carry; this migration only widens that allow-list with four new forecast
# keys (two directions x baseline/scenario scope — see Finance::ForecastPatterns::KEYS). Nothing about
# an existing row, the two existing InsightPatterns keys, or the category_id branch of the constraint
# changes — additive and reversible.
class ExpandForecastPatternKnowledgeCapability < ActiveRecord::Migration[8.1]
  OLD_CONSTRAINT = "category_id IS NOT NULL AND match_key::text ~ '^[a-z][a-z &''-]{2,78}[a-z]$'::text OR category_id IS NULL AND " \
    "(match_key::text = ANY (ARRAY['pattern/net_outflow'::character varying::text, 'pattern/spending_growth'::character varying::text]))"

  NEW_CONSTRAINT = "category_id IS NOT NULL AND match_key::text ~ '^[a-z][a-z &''-]{2,78}[a-z]$'::text OR category_id IS NULL AND " \
    "match_key::text IN ('pattern/net_outflow', 'pattern/spending_growth', " \
    "'pattern/net_cash_flow_underestimate', 'pattern/net_cash_flow_overestimate', " \
    "'pattern/scenario_net_underestimate', 'pattern/scenario_net_overestimate')"

  def up
    remove_check_constraint :finance_knowledge_revisions, name: "finance_knowledge_capability"
    add_check_constraint :finance_knowledge_revisions, NEW_CONSTRAINT, name: "finance_knowledge_capability"
  end

  def down
    remove_check_constraint :finance_knowledge_revisions, name: "finance_knowledge_capability"
    add_check_constraint :finance_knowledge_revisions, OLD_CONSTRAINT, name: "finance_knowledge_capability"
  end
end
