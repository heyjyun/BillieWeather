module Tax
  # Tax treatment of ledger transactions, kept apart from the financial category (a transaction keeps its
  # category; its tax classification lives in the workspace mappings, keyed by transaction id). The ledger is
  # never copied: amounts, dates and descriptions are always read from Finance::Transaction.
  #
  # A mapping is "suggested" (System 1 rules below, never counted in calculations), "confirmed" (the person
  # decided; counted) or "needs_review" (confirmed earlier, but the transaction changed since: its fingerprint
  # no longer matches, so it is not counted until the person looks again).
  module TransactionMapping
    # class => [treatment, calculation use]
    CLASSES = {
      "self_employment_income" => %w[income calculated],
      "business_income" => %w[income calculated],
      "wages_deposit" => %w[informational reconciliation],
      "investment_income" => %w[income explained],
      "rental_income" => %w[income explained],
      "retirement_income" => %w[income explained],
      "other_income" => %w[income explained],
      "non_taxable" => %w[excluded none],
      "business_expense" => %w[deduction calculated],
      "mixed_use" => %w[deduction calculated],
      "rental_expense" => %w[deduction explained],
      "charitable" => %w[itemized explained],
      "medical" => %w[itemized explained],
      "mortgage" => %w[itemized explained],
      "state_local_tax" => %w[itemized explained],
      "education" => %w[credit explained],
      "childcare" => %w[credit explained],
      "retirement_contribution" => %w[adjustment explained],
      "tax_payment" => %w[payment calculated],
      "personal" => %w[excluded none]
    }.freeze
    REVIEW_STATUSES = %w[suggested confirmed needs_review].freeze
    BY_CATEGORY_KEY = {
      "income.salary" => "wages_deposit", "income.bonus" => "wages_deposit", "income.side_income" => "self_employment_income",
      "income.investment_income" => "investment_income", "income.reimbursements" => "non_taxable", "income.gifts_received" => "non_taxable",
      "financial.taxes" => "tax_payment", "housing.property_tax" => "state_local_tax", "financial.charity" => "charitable",
      "health.medical" => "medical", "health.dental_vision" => "medical", "health.pharmacy" => "medical", "housing.mortgage" => "mortgage",
      "education.tuition" => "education", "family.childcare" => "childcare",
      "transport.fuel" => "mixed_use", "transport.vehicle_maintenance" => "mixed_use", "utilities.internet" => "mixed_use", "utilities.mobile" => "mixed_use"
    }.freeze
    # Rough prior confidence of each suggestion rule (System 1). Shown, never used to auto-confirm.
    CONFIDENCE = {category: 0.7, root: 0.6, kind: 0.4}.freeze
    # A numeric percentage here would claim a precision the rule does not have: every transaction a given
    # rule matches gets the exact same CONFIDENCE value, so "70%" on one row and "70%" on an unrelated row
    # look like a calibrated per-transaction statistic when they are really the same constant. Shown instead
    # as one of three tiers; :learned is the only one backed by the person's own repeated confirmations.
    CONFIDENCE_TIERS = {0.85 => "learned", 0.55 => "matched", 0.0 => "weak"}.freeze

    module_function

    def confidence_tier(confidence)
      CONFIDENCE_TIERS.find { |floor, _| confidence.to_f >= floor }&.last || "weak"
    end

    def treatment(tax_class) = CLASSES.dig(tax_class, 0)

    def calculated?(tax_class) = CLASSES.dig(tax_class, 1) == "calculated"

    def fingerprint(entry) = [entry.booked_on.iso8601, entry.amount.to_s("F"), entry.kind, entry.category].join("|")

    # [class, confidence, rule] for a transaction from its kind and category, or a learned personal rule.
    def suggest(entry, learned: {})
      category_key = Finance::DefaultCategories::BY_NAME[entry.category.to_s.downcase]&.key
      if (personal = learned[entry.category.to_s.downcase])
        return [personal, 0.9, "personal_rule"]
      end
      return [BY_CATEGORY_KEY[category_key], CONFIDENCE[:category], "category:#{category_key}"] if BY_CATEGORY_KEY.key?(category_key)
      root = category_key&.split(".")&.first
      return ["business_expense", CONFIDENCE[:root], "category:business"] if root == "business"
      return ["non_taxable", CONFIDENCE[:kind], "kind:refund"] if entry.kind == "refund"
      return ["other_income", CONFIDENCE[:kind], "kind:income"] if Finance::Domain::INCOME_KINDS.include?(entry.kind)
      ["personal", CONFIDENCE[:kind], "kind:expense"]
    end

    # Personal classification rules learned from the person's confirmations: category name => class, when the
    # person confirmed the same class for that category at least twice and never chose another one.
    def learned_rules(workspace)
      decisions = workspace.learning.select { |event| event["kind"] == "mapping_confirmed" && event["category"].present? }
      decisions.group_by { |event| event["category"].to_s.downcase }.filter_map do |category, events|
        classes = events.map { |event| event["tax_class"] }.uniq
        [category, classes.first] if classes.one? && events.length >= 2
      end.to_h
    end

    # The person's decision for one transaction. business_pct 0-100 applies to deductions only.
    def confirm!(workspace, entry, tax_class:, subject_id:, tax_year:, business_pct: nil, note: nil, now: Time.current)
      raise ArgumentError, "unknown tax class" unless CLASSES.key?(tax_class.to_s)
      pct = (business_pct.nil? || business_pct.to_s.strip.empty?) ? default_pct(tax_class) : Integer(business_pct.to_s, exception: false)
      raise ArgumentError, "business percentage must be 0-100" unless pct && pct.between?(0, 100)
      previous = workspace.mappings[entry.id.to_s]
      suggestion = suggest(entry)
      workspace.mappings[entry.id.to_s] = {
        "tax_class" => tax_class.to_s, "subject_id" => subject_id, "tax_year" => tax_year.to_i, "business_pct" => pct,
        "review_status" => "confirmed", "confidence" => 1.0, "source" => "user", "fingerprint" => fingerprint(entry),
        "suggested" => suggestion.first, "note" => note.to_s.first(200).presence, "updated_at" => now.utc.iso8601
      }.compact
      if suggestion.first != tax_class.to_s || previous
        workspace.learn!("mapping_confirmed", {"category" => entry.category, "tax_class" => tax_class.to_s, "suggested" => suggestion.first, "corrected" => suggestion.first != tax_class.to_s}, now: now)
      else
        workspace.learn!("mapping_confirmed", {"category" => entry.category, "tax_class" => tax_class.to_s, "suggested" => suggestion.first, "corrected" => false}, now: now)
      end
      workspace.audit!("mapping_confirmed", {"transaction" => entry.id, "tax_class" => tax_class.to_s, "business_pct" => pct}, now: now)
      workspace.mappings[entry.id.to_s]
    end

    def clear!(workspace, transaction_id, now: Time.current)
      removed = workspace.mappings.delete(transaction_id.to_s)
      workspace.audit!("mapping_cleared", {"transaction" => transaction_id.to_i}, now: now) if removed
      removed
    end

    def default_pct(tax_class) = if %w[business_expense rental_expense].include?(tax_class.to_s)
                                   100
                                 else
                                   ((tax_class.to_s == "mixed_use") ? 0 : 100)
                                 end

    # The effective mapping of a live transaction: the stored decision (needs_review when the transaction
    # changed since) or a suggestion.
    def effective(workspace, entry, learned: nil)
      stored = workspace.mappings[entry.id.to_s]
      if stored
        status = (stored["review_status"] == "confirmed" && stored["fingerprint"] != fingerprint(entry)) ? "needs_review" : stored["review_status"]
        return stored.merge("review_status" => status)
      end
      tax_class, confidence, rule = suggest(entry, learned: learned || learned_rules(workspace))
      {"tax_class" => tax_class, "review_status" => "suggested", "confidence" => confidence, "confidence_tier" => confidence_tier(confidence),
       "rule" => rule, "business_pct" => default_pct(tax_class), "source" => "system_1"}
    end
  end
end
