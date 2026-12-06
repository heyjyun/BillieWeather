module Tax
  # One explainable tax assessment for a subject and tax year: which inputs were used and where each came
  # from, which rule pack (version and sources), what was calculated and what was not, what is missing, the
  # status, the steps, and the payment position. Used by Tax Overview, Planning (forecast and scenarios),
  # Preparation (validation) and Filing (preview). A snapshot of it is what Tax::Workspace stores.
  #
  # Status (never a number shown as more certain than it is):
  #   unsupported  no verified rule pack calculates this jurisdiction/year (knowledge only, sourced links)
  #   incomplete   required facts are missing (listed); no total is shown
  #   conditional  calculated, but at least one input is inferred and not yet confirmed
  #   estimate     calculated from confirmed facts and confirmed records; still an estimate, not a return
  # `review_reasons` lists situations the engine does not cover (professional review recommended).
  class Assessment
    REVIEW_FACTS = {"income.foreign" => "foreign_income", "residency.changed_this_year" => "residency_change",
                    "income.investment" => "investment_income", "income.rental" => "rental_income", "income.retirement" => "retirement_income"}.freeze
    PASS_THROUGH_ENTITIES = %w[partnership s_corporation c_corporation].freeze

    attr_reader :profile, :summary, :today, :overrides

    def initialize(profile, summary: nil, today: Date.current, overrides: {})
      @profile = profile
      @summary = summary
      @today = today
      @overrides = overrides.stringify_keys
    end

    def call
      @result ||= build
    end

    private

    def build
      jurisdiction = profile.jurisdiction
      base = {"subject_id" => profile.subject_id, "tax_year" => profile.tax_year, "jurisdiction" => jurisdiction, "computed_at" => Time.current.utc.iso8601,
              "inputs" => {}, "missing" => [], "assumptions" => [], "not_calculated" => [], "review_reasons" => review_reasons, "steps" => [], "results" => {}}
      return base.merge("status" => "incomplete", "missing" => ["residency.country"]) if jurisdiction.nil?
      pack = Knowledge.rule_pack_for(jurisdiction, profile.tax_year)
      unless pack
        authority = Knowledge.jurisdiction(jurisdiction)
        return base.merge("status" => "unsupported", "authority" => authority&.slice("name", "authority", "authority_url"),
          "supported_years" => Knowledge.supported_years(jurisdiction))
      end
      base.merge!("rule_pack" => pack.reference, "currency" => pack.currency, "sources" => pack.sources, "verification_status" => pack.verification_status,
        "review_status" => pack.review_status, "not_calculated" => pack.coverage.fetch("explained_not_calculated") + pack.coverage.fetch("unsupported"))
      filing_status = input_fact("filing_status", "filing.status")
      wages = income_input("wages", "income.employment", "income.employment.annual_amount", records: nil)
      se_net = self_employment_input
      missing = @inputs.select { |_, input| input["value"].nil? }.map { |_, input| input["fact"] }.compact.uniq
      base["inputs"] = @inputs
      base["assumptions"] = assumptions(pack)
      return base.merge("status" => "incomplete", "missing" => missing) if missing.any?
      if filing_status == "qualifying_surviving_spouse" || !pack.parameters.dig("brackets", filing_status)
        return base.merge("status" => "unsupported", "unsupported_reason" => "filing_status")
      end
      calculator = Calculator.new(pack)
      aged_or_blind = [profile.true?("taxpayer.age_65_or_older"), profile.true?("taxpayer.blind")].count(true)
      results = calculator.compute(filing_status: filing_status, wages: Money.parse(wages), se_net: Money.parse(se_net), aged_or_blind_count: aged_or_blind)
      position = payment_position(pack, results.fetch("total_tax"), filing_status)
      status = (@inputs.values.any? { |input| %w[inferred ai_inference].include?(input["status"]) || input["status"] == "projected" }) ? "conditional" : "estimate"
      base.merge("status" => status, "results" => serialize(results), "steps" => calculator.steps.map { |step| step.to_h.merge(amount: Money.to_s(step.amount)).stringify_keys },
        "position" => position, "filing_status" => filing_status)
    end

    def inputs = (@inputs ||= {})

    def input_fact(name, key)
      if overrides.key?(name)
        inputs[name] = {"value" => overrides[name], "source" => "scenario", "status" => "scenario", "fact" => key}
        return overrides[name]
      end
      value = profile.value(key)
      inputs[name] = {"value" => value, "source" => profile.fact(key)&.dig("provenance", "source"), "status" => profile.status(key), "fact" => key}
      value
    end

    # An income amount: 0 when the person said they have no such income; the stated amount when known;
    # missing otherwise (never assumed).
    def income_input(name, flag_key, amount_key, records:)
      if overrides.key?(name)
        inputs[name] = {"value" => Money.to_s(Money.parse(overrides[name])), "source" => "scenario", "status" => "scenario", "fact" => amount_key}
        return inputs[name]["value"]
      end
      flag = profile.value(flag_key)
      if flag == false
        inputs[name] = {"value" => "0.00", "source" => profile.fact(flag_key)&.dig("provenance", "source"), "status" => profile.status(flag_key), "fact" => flag_key}
      elsif flag.nil?
        inputs[name] = {"value" => nil, "source" => nil, "status" => "unknown", "fact" => flag_key}
      else
        amount = profile.value(amount_key)
        inputs[name] = {"value" => amount, "source" => profile.fact(amount_key)&.dig("provenance", "source"), "status" => profile.status(amount_key), "fact" => amount_key}
      end
      inputs[name]["value"]
    end

    # Self-employment net: confirmed records for the year when there are any (annualized for the current
    # year), else the stated amount; business owners of pass-through entities are flagged for review.
    def self_employment_input
      if overrides.key?("se_net")
        inputs["se_net"] = {"value" => Money.to_s(Money.parse(overrides["se_net"])), "source" => "scenario", "status" => "scenario", "fact" => "income.self_employment.annual_net"}
        return inputs["se_net"]["value"]
      end
      if summary && (summary.confirmed?("self_employment_income") || summary.confirmed?("business_income")) && profile.value("income.self_employment") != false
        net = summary.total("self_employment_income") + summary.total("business_income") - summary.total("business_expense") - summary.total("mixed_use")
        net = [net, Money.zero].max
        projected = projection_factor
        value = projected ? Money.cents(net * projected) : net
        inputs["se_net"] = {"value" => Money.to_s(value), "source" => "financial_records", "status" => projected ? "projected" : "confirmed",
                            "fact" => "income.self_employment.annual_net", "year_to_date" => Money.to_s(net), "factor" => projected&.round(4)&.to_s("F")}
        return inputs["se_net"]["value"]
      end
      flag = profile.value("income.self_employment")
      flag = true if flag.nil? && profile.true?("business.owner") && !PASS_THROUGH_ENTITIES.include?(profile.value("business.entity_type"))
      flag = false if flag.nil? && profile.value("business.owner") == false
      income_input_with_flag("se_net", flag, "income.self_employment", "income.self_employment.annual_net")
    end

    def income_input_with_flag(name, flag, flag_key, amount_key)
      inputs[name] = if flag == false
        {"value" => "0.00", "source" => profile.fact(flag_key)&.dig("provenance", "source"), "status" => profile.status(flag_key), "fact" => flag_key}
      elsif flag.nil?
        {"value" => nil, "status" => "unknown", "fact" => flag_key}
      else
        {"value" => profile.value(amount_key), "source" => profile.fact(amount_key)&.dig("provenance", "source"), "status" => profile.status(amount_key), "fact" => amount_key}
      end
      inputs[name]["value"]
    end

    # Year-to-date records are projected to a full year only during the tax year itself.
    def projection_factor
      return nil unless profile.tax_year == today.year && today < Date.new(today.year, 12, 31)
      elapsed = (today - Date.new(today.year, 1, 1)).to_i + 1
      return nil if elapsed < 28
      BigDecimal(Date.new(today.year, 12, 31).yday) / elapsed
    end

    def review_reasons
      reasons = REVIEW_FACTS.select { |key, _| profile.true?(key) }.values
      reasons << "pass_through_entity" if PASS_THROUGH_ENTITIES.include?(profile.value("business.entity_type"))
      reasons << "contradictions" if profile.contradictions.any?
      reasons
    end

    def assumptions(pack)
      list = %w[standard_deduction_used bracket_formula_not_tax_tables wages_equal_social_security_wages federal_only]
      list << "taxpayer_only_aged_or_blind" if profile.true?("taxpayer.age_65_or_older") || profile.true?("taxpayer.blind")
      list << "annualized_year_to_date" if inputs.dig("se_net", "status") == "projected"
      list << "qbi_not_applied" if pack.explains_only?("qualified_business_income_deduction") && inputs.dig("se_net", "value").to_s.then { |value| Money.parse(value).to_i.positive? }
      list
    end

    def payment_position(pack, total, filing_status)
      paid = Money.zero
      excluded = 0
      payments = summary ? summary.payments : profile.workspace.payments.select { |row| row["subject_id"] == profile.subject_id && row["tax_year"].to_i == profile.tax_year }
      payments.each do |row|
        if row["currency"].present? && row["currency"] != pack.currency
          excluded += 1
          next
        end
        paid += Money.parse(row["amount"]) || Money.zero
      end
      withholding = Money.parse(profile.value("income.employment.withholding_ytd").to_s) || Money.zero
      remaining = total - paid - withholding
      est = pack.parameters.fetch("estimated_payments")
      prior = Money.parse(profile.value("prior_year.total_tax").to_s)
      prior_agi = Money.parse(profile.value("prior_year.agi").to_s)
      high = prior_agi && prior_agi > BigDecimal((filing_status == "married_filing_separately") ? est["high_agi_threshold_mfs"] : est["high_agi_threshold"])
      current_target = Money.cents(total * BigDecimal(est["safe_harbor_current_year"]))
      prior_target = prior && Money.cents(prior * BigDecimal(high ? est["safe_harbor_prior_year_high_agi"] : est["safe_harbor_prior_year"]))
      safe_harbor = prior_target ? [current_target, prior_target].min : current_target
      due_dates = est.fetch("due_dates").map { |date| Date.iso8601(date) }
      upcoming = due_dates.select { |date| date >= today }
      required = (total - withholding) >= BigDecimal(est["required_if_owed_at_least"])
      still_needed = [safe_harbor - paid - withholding, Money.zero].max
      per_installment = upcoming.any? ? Money.cents(still_needed / upcoming.length) : nil
      months_left = if profile.tax_year == today.year
        12 - today.month + 1
      else
        ((profile.tax_year > today.year) ? 12 : 0)
      end
      {
        "paid" => Money.to_s(paid), "withholding" => Money.to_s(withholding), "remaining" => Money.to_s(remaining),
        "payments_excluded_currency" => excluded,
        "estimated_payments" => {"required" => required, "threshold" => est["required_if_owed_at_least"], "safe_harbor" => Money.to_s(safe_harbor),
                                 "safe_harbor_basis" => if prior_target && prior_target < current_target
                                                          high ? "prior_year_110" : "prior_year_100"
                                                        else
                                                          "current_year_90"
                                                        end,
                                 "due_dates" => due_dates.map(&:iso8601), "upcoming" => upcoming.map(&:iso8601),
                                 "per_installment" => per_installment && Money.to_s(per_installment), "source_url" => pack.source_for("estimated_payments")&.fetch("url")},
        "monthly_reserve" => (months_left.positive? && remaining.positive?) ? Money.to_s(Money.cents(remaining / months_left)) : nil
      }
    end

    def serialize(results)
      results.transform_values { |value| value.is_a?(BigDecimal) ? Money.to_s(value) : value }
    end
  end
end
