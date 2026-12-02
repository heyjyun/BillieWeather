module TaxHelper
  # An amount from the Tax domain (decimal string), or the word "Unknown": an unknown value is never shown as 0.
  def tax_amount(value, currency)
    return content_tag(:span, t("billie.tax.common.unknown"), class: "bw-tax-unknown") if value.nil? || currency.nil?
    finance_money(BigDecimal(value.to_s), currency)
  end

  def tax_status_badge(status)
    klass = case status.to_s
    when "estimate", "confirmed", "ok", "active", "completed", "verified", "document_verified", "professionally_reviewed", "accepted_reported", "received" then "bw-badge"
    when "conditional", "attention", "inferred", "suggested", "needs_review", "shared_with_advisor", "feedback_received", "projected", "expected" then "bw-badge bw-badge-review"
    when "contradicted", "missing", "rejected_reported", "revoked" then "bw-badge bw-badge-failed"
    else "bw-tag"
    end
    content_tag(:span, t("billie.tax.status.#{status}", default: status.to_s.humanize), class: klass)
  end

  def tax_fact_label(key) = t("billie.tax.facts.#{key.to_s.tr(".", "_")}.label", default: key.to_s)

  def tax_fact_value(key, value)
    return t("billie.tax.common.unknown") if value.nil?
    definition = Tax::Knowledge.fact(key)
    case definition&.fetch("type")
    when "boolean" then t(value ? "billie.tax.common.yes" : "billie.tax.common.no")
    when "enum" then t("billie.tax.values.#{value}", default: value.to_s.humanize)
    when "jurisdiction" then Tax::Knowledge.jurisdiction(value)&.fetch("name") || value
    when "money" then number_with_delimiter(value)
    else value.to_s
    end
  end

  def tax_source_label(source) = t("billie.tax.sources.#{source}", default: source.to_s.humanize)

  def tax_subject_label(subject)
    subject["name"].presence || t("billie.tax.subjects.default_#{subject["kind"]}", default: t("billie.tax.subjects.kind_#{subject["kind"]}"))
  end

  def tax_page_path(page, **params)
    route = {"tax_overview" => :finance_tax_overview_path, "tax_profile" => :finance_tax_profile_path, "tax_planning" => :finance_tax_planning_path,
             "tax_preparation" => :finance_tax_preparation_path, "tax_advisor" => :finance_tax_advisor_path, "tax_filing" => :finance_tax_filing_path}.fetch(page.to_s)
    public_send(route, **params)
  end
end
