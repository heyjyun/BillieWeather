module Tax
  # Expected tax documents and the preparation / filing readiness checklist. Both are derived on read from the
  # profile, the workspace and the ledger summary, so they always reflect the current state.
  module Readiness
    # Document types by classification. US names are the official IRS form names; elsewhere the generic type is
    # shown (the person's tax authority decides the actual forms).
    DOCUMENTS = {
      "employee" => [%w[wage_statement W-2]],
      "self_employed" => [%w[contractor_income 1099-NEC], %w[payment_platform_income 1099-K], ["business_expense_records", nil]],
      "business_owner" => [["business_books", nil], ["business_expense_records", nil]],
      "employer" => [["payroll_records", nil]],
      "investor" => [%w[brokerage_statement 1099-B], %w[dividend_statement 1099-DIV], %w[interest_statement 1099-INT]],
      "landlord" => [["rental_income_records", nil], ["rental_expense_records", nil]],
      "retiree" => [%w[retirement_distribution 1099-R], %w[social_security_statement SSA-1099]],
      "cross_border" => [["foreign_income_records", nil], ["residency_dates", nil]],
      "household_with_dependents" => [["dependent_records", nil]]
    }.freeze
    LIFE_EVENT_DOCUMENTS = {"life_event.home_purchase" => [%w[mortgage_interest 1098]], "life_event.new_child" => [["dependent_records", nil]]}.freeze

    module_function

    def expected_documents(profile)
      us = profile.jurisdiction == "US"
      types = profile.classifications.flat_map { |label| DOCUMENTS.fetch(label, []) }
      LIFE_EVENT_DOCUMENTS.each { |key, list| types += list if profile.true?(key) }
      types.uniq { |type, _| type }.map do |type, form|
        stored = profile.workspace.documents.find { |row| row["doc_type"] == type && row["subject_id"] == profile.subject_id && row["tax_year"].to_i == profile.tax_year }
        {"doc_type" => type, "form" => (us ? form : nil), "status" => stored ? stored["status"] : "expected", "record" => stored}
      end
    end

    # [{"code", "status" (ok | missing | attention | not_applicable), "count"}] and a 0-100 score.
    def checklist(profile, summary, assessment)
      items = []
      items << item("jurisdiction", profile.jurisdiction ? "ok" : "missing")
      items << item("income_sources", profile.classifications.any? ? "ok" : "missing")
      filing_status = if profile.jurisdiction != "US"
        "not_applicable"
      elsif profile.known?("filing.status")
        "ok"
      else
        "missing"
      end
      items << item("filing_status", filing_status)
      contradictions = profile.contradictions.length
      items << item("contradictions", contradictions.zero? ? "ok" : "attention", contradictions)
      suggested = summary.counts.fetch("suggested", 0)
      relevant_suggested = summary.rows.count { |_, mapping| mapping["review_status"] == "suggested" && TransactionMapping.treatment(mapping["tax_class"]) != "excluded" }
      items << item("transactions_reviewed", relevant_suggested.zero? ? "ok" : "attention", relevant_suggested)
      stale = summary.counts.fetch("needs_review", 0)
      items << item("changed_transactions", stale.zero? ? "ok" : "attention", stale)
      documents = expected_documents(profile)
      outstanding = documents.count { |doc| doc["status"] == "expected" }
      items << item("documents", if documents.empty?
                                   "not_applicable"
                                 elsif outstanding.zero?
                                   "ok"
                                 else
                                   "missing"
                                 end, outstanding)
      calculation_status = case assessment["status"]
      when "estimate" then "ok"
      when "conditional" then "attention"
      when "unsupported" then "not_applicable"
      else "missing"
      end
      items << item("calculation", calculation_status)
      items << item("currency", summary.excluded_currency.zero? ? "ok" : "attention", summary.excluded_currency)
      items << item("professional_review", assessment["review_reasons"].empty? ? "ok" : "attention", assessment["review_reasons"].length)
      counted = items.reject { |entry| entry["status"] == "not_applicable" }
      score = counted.empty? ? 0 : (counted.count { |entry| entry["status"] == "ok" } * 100 / counted.length)
      {"items" => items, "score" => score, "suggested_total" => suggested}
    end

    def item(code, status, count = nil) = {"code" => code, "status" => status, "count" => count}.compact
  end
end
