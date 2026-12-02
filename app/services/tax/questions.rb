module Tax
  # Dynamic follow-up questions: only facts that matter for this subject's actual situation, most important
  # first. A fact the person already answered, or explicitly said they don't know, is never asked again.
  # Questions are fact keys; their wording is translated (billie.tax.facts.<key>.question).
  module Questions
    # Order of importance. Earlier facts unlock or change which later facts matter.
    PRIORITY = %w[
      residency.country income.employment income.self_employment business.owner filing.status
      residency.changed_this_year income.foreign income.investment income.rental income.retirement
      household.dependents business.entity_type business.employee_count
      income.employment.annual_amount income.self_employment.annual_net income.employment.withholding_ytd
      prior_year.total_tax prior_year.agi rental.property_count business.accounting_method residency.previous_country
    ].freeze
    # Facts a verified rule pack needs before it can calculate (Tax::Calculator).
    CALCULATION_NEEDS = {"US" => %w[filing.status income.employment income.self_employment]}.freeze

    Question = Data.define(:key, :reason)

    module_function

    def next_for(profile, limit: 3)
      asked = profile.workspace.facts_for(profile.subject_id, profile.tax_year).map { |row| row["key"] } +
        profile.workspace.facts_for(profile.subject_id, nil).map { |row| row["key"] }
      relevant = profile.relevant_keys
      needs = CALCULATION_NEEDS.fetch(profile.jurisdiction.to_s, [])
      candidates = PRIORITY.select { |key| relevant.include?(key) && !asked.include?(key) }
      candidates = candidates.reject { |key| key == "filing.status" && profile.jurisdiction && profile.jurisdiction != "US" }
      candidates.first(limit).map do |key|
        reason = if key == "residency.country" then "jurisdiction"
        elsif needs.include?(key) then "calculation"
        elsif key.end_with?("annual_amount", "annual_net", "withholding_ytd") then "estimate"
        else "profile"
        end
        Question.new(key: key, reason: reason)
      end
    end

    # Facts still missing for a calculation in this jurisdiction (empty when it cannot calculate anyway).
    def missing_for_calculation(profile)
      CALCULATION_NEEDS.fetch(profile.jurisdiction.to_s, []).reject { |key| profile.known?(key) }
    end
  end
end
