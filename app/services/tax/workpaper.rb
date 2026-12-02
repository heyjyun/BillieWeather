require "csv"

module Tax
  # The exportable tax preparation package (Tax Preparation › Review & Export, Tax Filing, advisor packages).
  # It is an unofficial workpaper for the person or their tax professional: never a return, never filed.
  # Every figure carries its provenance, rule pack and sources so it can be checked and reproduced. Scopes limit
  # what an advisor package contains (Tax::Advisors). Personal identifiers are never included (BillieWeather
  # does not store SSN/TIN).
  module Workpaper
    SCOPES = %w[profile transactions documents calculations payments filings].freeze
    NOTICE = "UNOFFICIAL WORKPAPER - prepared by BillieWeather for review. Not a tax return and not filed with any tax authority."

    module_function

    def build(profile, summary, assessment, readiness, scopes: SCOPES, generated_at: Time.current)
      scopes = SCOPES & Array(scopes)
      package = {"notice" => NOTICE, "format" => 1, "generated_at" => generated_at.utc.iso8601, "tax_year" => profile.tax_year,
                 "subject" => profile.subject&.slice("id", "kind", "name"), "jurisdiction" => profile.jurisdiction, "scopes" => scopes}
      if scopes.include?("profile")
        package["profile"] = profile.workspace.facts_for(profile.subject_id, profile.tax_year).chain(profile.workspace.facts_for(profile.subject_id, nil))
          .map { |row| row.slice("key", "value", "status", "provenance", "tax_year", "conflicts") }
        package["classifications"] = profile.classifications
      end
      if scopes.include?("calculations")
        package["calculation"] = assessment.slice("status", "rule_pack", "sources", "verification_status", "review_status", "inputs", "assumptions",
          "missing", "not_calculated", "review_reasons", "steps", "results", "position", "currency", "filing_status")
        package["readiness"] = readiness
      end
      package["transactions"] = transaction_rows(summary) if scopes.include?("transactions")
      package["totals"] = summary.totals.transform_values { |value| Money.to_s(value) } if scopes.include?("transactions")
      package["payments"] = summary.payments if scopes.include?("payments")
      package["documents"] = Readiness.expected_documents(profile).map { |doc| doc.except("record").merge("note" => doc.dig("record", "note")).compact } if scopes.include?("documents")
      if scopes.include?("filings")
        package["filings"] = profile.workspace.filings.select { |row| row["subject_id"] == profile.subject_id && row["tax_year"].to_i == profile.tax_year }
      end
      package
    end

    def transaction_rows(summary)
      summary.rows.filter_map do |entry, mapping|
        next if TransactionMapping.treatment(mapping["tax_class"]) == "excluded" && mapping["review_status"] != "confirmed"
        {"transaction_id" => entry.id, "date" => entry.booked_on.iso8601, "description" => entry.description, "amount" => Money.to_s(entry.amount),
         "currency" => entry.denominated_currency, "category" => entry.category, "tax_class" => mapping["tax_class"],
         "treatment" => TransactionMapping.treatment(mapping["tax_class"]), "business_pct" => mapping["business_pct"],
         "review_status" => mapping["review_status"], "source" => mapping["source"]}
      end
    end

    def csv(package)
      CSV.generate do |csv|
        csv << [NOTICE]
        csv << %w[transaction_id date description amount currency category tax_class treatment business_pct review_status]
        Array(package["transactions"]).each do |row|
          csv << row.values_at("transaction_id", "date", "description", "amount", "currency", "category", "tax_class", "treatment", "business_pct", "review_status")
            .map { |value| value.is_a?(String) && value.match?(/\A[=+\-@\t\r]/) ? "'#{value}" : value }
        end
      end
    end
  end
end
