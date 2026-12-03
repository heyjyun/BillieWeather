module BillieCommand
  module Handlers
    # financing.repayment.record: records one loan payment the person made, split into principal (a transfer that
    # reduces the loan) and interest / fees / escrow (expenses) by the Financing Engine (Finance::Financing::
    # RepaymentSplit through LoanPayments / RepaymentRecorder) -- the same allocation as the Financing page and Recurring &
    # Bills. The interest is the person's figure when stated; otherwise the engine's estimate from the loan terms (shown
    # as estimated on the card). When the terms cannot give one, Billie asks for it: never 0, never a guess by the AI.
    # Undo reverses the whole repayment when nothing it wrote changed since.
    class FinancingRepaymentRecord < Base
      include FixedAssetSupport

      def prepare(step, lock: false)
        loans = resolver.all_accounts.select { |account| account.account_type == "loan" && account.archived_at.nil? }
        loan = pick(step.params["loan"], loans)
        return ask("loan", step.params["loan"].present? ? "loan_unknown" : "missing", loans) unless loan
        payers = resolver.all_accounts.select { |account| account.id != loan.id && account.archived_at.nil? && account.currency == loan.currency && !account.liability? }
          .sort_by { |account| Finance::CashFlowForecast::LIQUID_TYPES.include?(account.account_type) ? 0 : 1 }
        from = pick(step.params["from_account"], payers) || (payers.one? ? payers.first : nil)
        return ask("from_account", step.params["from_account"].present? ? "account_unknown" : "missing", payers) unless from

        date = step.params["date"] || today
        payment_type = step.params["payment_type"].presence || "regular"
        terms = loan_payments.terms_for(loan)
        rule = Finance::Financing::LoanRecurringSync.new(user).rule_for(loan)
        day_count = rule ? loan_payments.servicing(rule)["day_count"] : "periodic"
        period_start = loan_payments.period_start(loan, date, terms: terms)
        owed = loan_payments.owed_before(loan, date)
        split = Finance::Financing::RepaymentSplit.call(terms: terms, owed: owed, payment: step.params["amount"], on: date,
          interest: step.params["interest"], fees: step.params["fees"], escrow: step.params["escrow"], payment_type: payment_type,
          day_count: day_count, period_start: period_start)
        return Outcome.new(clarifications: [clarification("interest", "interest_unknown")]) if split.incomplete?
        raise Refused, "repayment_#{split.reason}" unless split.ok?

        parts = split.value
        currency = loan.currency
        estimated = parts.basis == :schedule
        rows = [{label: fe("repayments.payment"), before: nil, after: money_label(parts.payment, currency)},
          {label: fe("repayments.principal"), before: nil, after: money_label(parts.principal, currency)},
          {label: fe("repayments.interest"), before: nil, after: money_label(parts.interest, currency) + (estimated ? " (#{fe("repayments.estimated")})" : "")}]
        rows << {label: fe("repayments.fees"), before: nil, after: money_label(parts.fees, currency)} if parts.fees.positive?
        rows << {label: fe("repayments.escrow"), before: nil, after: money_label(parts.escrow, currency)} if parts.escrow.positive?
        rows << {label: fe("repayments.partial_unpaid", amount: money_label(parts.unpaid.values.sum, currency)), before: nil, after: nil} if parts.partial?
        rows << {label: fe("repayments.owed_after"), before: money_label(parts.owed_before, currency), after: money_label(parts.owed_after, currency)}
        Outcome.new(card: {type: "change", entity: "loan_repayment", label: loan.display_name.to_s.first(60), changes: rows},
          operations: [{op: "create", target: {kind: "loan_repayment", id: "new", label: loan.display_name.to_s.first(60)}, before: {},
            after: {date: date.iso8601, payment: money(parts.payment), principal: money(parts.principal), interest: money(parts.interest)}}],
          versions: {"account:#{loan.id}" => version_of(loan), "account:#{from.id}" => version_of(from)},
          data: {loan_id: loan.id, from_id: from.id, date: date, payment: parts.payment.to_s("F"), interest: parts.interest.to_s("F"),
                 fees: parts.fees.to_s("F"), escrow: parts.escrow.to_s("F"), estimated: estimated, payment_type: payment_type,
                 day_count: day_count, period_start: period_start, stated_interest: step.params["interest"]&.to_s})
      end

      def execute(prepared)
        data = prepared.data
        # A partial payment is recorded with the interest that was due (the engine applies the waterfall again).
        interest = (data[:payment_type] == "partial" && data[:stated_interest].present?) ? data[:stated_interest] : data[:interest]
        recorded = Finance::Financing::RepaymentRecorder.new(user).record(loan_account_id: data[:loan_id], from_account_id: data[:from_id],
          booked_on: data[:date], payment: data[:payment], interest: interest, fees: data[:fees], escrow: data[:escrow],
          estimated_interest: (data[:estimated] ? data[:interest] : nil), payment_type: data[:payment_type], day_count: data[:day_count],
          period_start: data[:period_start], client_key: "billie:#{SecureRandom.uuid}", actor: "user")
        Outcome.new(card: prepared.card.merge(saved: true, url: own_path(:finance_financing, tool: "loans", account_id: data[:loan_id])),
          undo: {"event_id" => recorded.event.id})
      rescue Finance::Ledger::Invalid => error
        raise Refused, "repayment_#{Array(error.codes).first}"
      end

      def undo(payload)
        Finance::Financing::RepaymentRecorder.new(user).undo(payload["event_id"])
        {type: "undone", count: 1}
      rescue Finance::Ledger::Invalid
        raise Conflict
      end

      private

      def loan_payments = (@loan_payments ||= Finance::Financing::LoanPayments.new(user, today: today))

      def fe(key, **options) = I18n.t("billie.financing_engine.#{key}", **options)

      def pick(reference, accounts)
        return nil if reference.blank?
        return accounts.find { |account| account.id.to_s == reference.to_s } if reference.to_s.match?(/\A\d+\z/)
        resolution = resolver.account(reference)
        resolution.found? && accounts.include?(resolution.value) ? resolution.value : nil
      end

      def ask(field, code, accounts)
        Outcome.new(clarifications: [clarification(field, code, options: accounts.map { |account| {value: account.id.to_s, label: account_label(account)} })])
      end
    end
  end
end
