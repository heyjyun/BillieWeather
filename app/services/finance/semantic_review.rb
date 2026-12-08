module Finance
  # Computed semantic review (ADR-009 SEM-2): why the meaning of a row is not settled. A pure function of the row, the
  # person's AccountContext and the NLP engine's reading; nothing is stored, nothing is written. A row leaves the
  # queue when the person confirms it through the existing edit path, which locks category/kind, and locked rows are
  # never listed. Port: packages/finance-core/src/semanticReview.ts (fixture semantic-review-cases.json).
  #
  # entry (string keys): description, amount (signed), account_type, kind (stored kind; derived when absent),
  # locked_fields (array), link_confirmed (a confirmed transfer/card_payment/refund_of link exists), refund_linked.
  # Named "semantic review", never "needs_review" or "treatment": those belong to Tax.
  module SemanticReview
    REASONS = %w[
      tax_refund_as_income reimbursement_unlinked atm_untracked_cash cash_deposit_unverified payment_received_unverified
      incoming_funds_unverified loan_payment_unsplit loan_proceeds_as_income p2p_inflow_unverified
    ].freeze
    INCOMING_TRANSFER_RULES = %w[transfer.wallet transfer.generic transfer.directed].freeze

    module_function

    def call(entry, account_context: AccountContext.new, reading: nil)
      amount = entry["amount"].to_d
      return [] if amount.zero?
      return [] if %w[category kind].any? { |field| Array(entry["locked_fields"]).include?(field) }
      return [] if entry["link_confirmed"] == true
      account_type = entry["account_type"].presence || account_context.account_type
      reading ||= Nlp::Classify.shared.classify(description: entry["description"].to_s, amount_minor: amount.positive? ? 1 : -1, account_type: account_type)
      kind = entry["kind"].presence || Domain.infer_kind(amount: amount, account_type: account_type, description: entry["description"].to_s)
      found = []
      inflow = amount.positive?
      semantic = reading["semantic"]
      folded = reading.dig("normalized", "folded").to_s
      rule_id = Array(reading["evidence"]).find { |item| item["layer"] == "semantics" }&.dig("id")
      paired = account_context.paired?

      found << "tax_refund_as_income" if semantic == "tax_refund" && inflow && kind == "income"
      found << "reimbursement_unlinked" if semantic == "reimbursement" && inflow && kind == "income" && entry["refund_linked"] != true
      found << "atm_untracked_cash" if semantic == "cash" && !inflow && !account_context.has_cash_account? && !paired
      found << "cash_deposit_unverified" if semantic == "cash" && inflow && !paired
      if inflow && kind == "card_payment" && !paired && known_asset_account?(account_type) && folded.match?(/(\A| )payment (received|thank you)( |\z)/)
        found << "payment_received_unverified"
      end
      if inflow && semantic == "transfer" && INCOMING_TRANSFER_RULES.include?(rule_id) && !paired && !Domain.liability?(account_type.to_s) &&
          !account_context.payment_app_mentioned?(folded)
        found << "incoming_funds_unverified"
      end
      found << "loan_payment_unsplit" if semantic == "loan_payment" && !inflow && !account_context.loan_with_terms?
      found << "loan_proceeds_as_income" if inflow && kind == "income" && SemanticsV3.loan_proceeds?(folded)
      found << "p2p_inflow_unverified" if semantic == "p2p" && inflow && kind == "income" && !paired
      REASONS.select { |reason| found.include?(reason) }
    end

    # A known non-liability account: the "payment received" wording is then not a card statement's.
    def known_asset_account?(account_type)
      type = account_type.to_s
      !type.empty? && type != "other" && !Domain.liability?(type)
    end
  end
end
