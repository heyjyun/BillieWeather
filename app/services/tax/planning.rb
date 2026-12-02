module Tax
  # Tax Planning: legal opportunities derived from the profile and records, and what-if scenarios computed by
  # the same deterministic engine (Tax::Assessment overrides). Every opportunity is "potential": it names its
  # basis and whether it is calculated or only explained, and none is presented as a guaranteed saving.
  module Planning
    SCENARIO_TYPES = {
      # type => how it changes the inputs, and what it does to cash this year
      "extra_self_employment_income" => {input: "se_net", sign: 1, cash: 1},
      "business_expense" => {input: "se_net", sign: -1, cash: -1},
      "extra_wages" => {input: "wages", sign: 1, cash: 1},
      "pretax_deferral" => {input: "wages", sign: -1, cash: -1},
      "defer_income" => {input: "se_net", sign: -1, cash: -1},
      "asset_sale" => {input: nil, sign: 0, cash: 1}
    }.freeze
    SCENARIO_ASSUMPTIONS = {
      "business_expense" => %w[fully_deductible_this_year depreciation_not_modeled],
      "pretax_deferral" => %w[contribution_limits_not_checked payroll_taxes_unchanged],
      "defer_income" => %w[next_year_not_modeled],
      "asset_sale" => %w[capital_gains_not_calculated]
    }.freeze

    module_function

    def compare(profile, summary, scenario, today: Date.current)
      base = Assessment.new(profile, summary: summary, today: today).call
      spec = SCENARIO_TYPES.fetch(scenario["type"])
      amount = Money.parse(scenario["amount"]) || Money.zero
      result = {"scenario" => scenario, "base_status" => base["status"], "assumptions" => SCENARIO_ASSUMPTIONS.fetch(scenario["type"], []),
                "cash_effect" => Money.to_s(amount * spec[:cash])}
      return result.merge("status" => "not_calculated") if spec[:input].nil? || !%w[estimate conditional].include?(base["status"])
      current = Money.parse(base.dig("inputs", spec[:input], "value").to_s) || Money.zero
      changed = [current + amount * spec[:sign], Money.zero].max
      other = (spec[:input] == "se_net") ? "wages" : "se_net"
      overrides = {spec[:input] => Money.to_s(changed), other => base.dig("inputs", other, "value"), "filing_status" => base["filing_status"]}
      alt = Assessment.new(profile, summary: summary, today: today, overrides: overrides).call
      before = BigDecimal(base.dig("results", "total_tax"))
      after = BigDecimal(alt.dig("results", "total_tax"))
      tax_delta = after - before
      result.merge("status" => alt["status"], "tax_before" => Money.to_s(before), "tax_after" => Money.to_s(after), "tax_delta" => Money.to_s(tax_delta),
        "after_tax_effect" => Money.to_s(amount * spec[:cash] - tax_delta), "marginal_rate" => alt.dig("results", "marginal_rate"))
    end

    def opportunities(profile, summary, assessment)
      list = []
      se = Money.parse(assessment.dig("inputs", "se_net", "value").to_s)
      if se&.positive?
        list << {"code" => "half_se_tax_deduction", "kind" => "calculated"} if assessment["status"].in?(%w[estimate conditional])
        list << {"code" => "business_expenses_review", "kind" => "action", "count" => summary.counts.fetch("confirmed_business_expense", 0)}
        list << {"code" => "qbi_deduction", "kind" => "explained", "source_url" => assessment.dig("rule_pack") && Knowledge.rule_pack_for(profile.jurisdiction, profile.tax_year)&.source_for("qbi")&.fetch("url")}
        list << {"code" => "retirement_plans_self_employed", "kind" => "explained"}
      end
      mixed = summary.rows.count { |_, mapping| mapping["tax_class"] == "mixed_use" && mapping["review_status"] == "confirmed" && mapping["business_pct"].to_i.zero? }
      list << {"code" => "mixed_use_business_share", "kind" => "action", "count" => mixed} if mixed.positive? && (se&.positive? || profile.true?("business.owner"))
      itemized = %w[charitable medical mortgage state_local_tax].sum(Money.zero) { |key| summary.total(key) }
      if itemized.positive? && (standard = BigDecimal(assessment.dig("results", "standard_deduction") || "0")).positive?
        list << {"code" => "itemize_compare", "kind" => "explained", "itemized_records" => Money.to_s(itemized), "standard_deduction" => Money.to_s(standard)}
      end
      list << {"code" => "estimated_payments_safe_harbor", "kind" => "calculated"} if assessment.dig("position", "estimated_payments", "required")
      list << {"code" => "employer_retirement_deferral", "kind" => "explained"} if profile.true?("income.employment")
      list << {"code" => "credits_for_dependents", "kind" => "explained"} if profile.value("household.dependents").to_i.positive?
      list << {"code" => "professional_review", "kind" => "action", "reasons" => assessment["review_reasons"]} if assessment["review_reasons"].any?
      list
    end
  end
end
