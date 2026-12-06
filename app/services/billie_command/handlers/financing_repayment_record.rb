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
        if payment_type == "deferred"
          amount = step.params["amount"]
          rows = [{label: fe("repayments.payment"), before: nil, after: money_label(BigDecimal(amount.to_s), loan.currency)},
            {label: fe("pending.title"), before: nil, after: fe("pending.card")}]
          return Outcome.new(card: {type: "change", entity: "loan_repayment", label: loan.display_name.to_s.first(60), changes: rows},
            operations: [{op: "create", target: {kind: "loan_repayment", id: "new", label: loan.display_name.to_s.first(60)}, before: {},
                          after: {date: date.iso8601, payment: money(BigDecimal(amount.to_s)), allocation: "pending"}}],
            versions: {"account:#{loan.id}" => version_of(loan), "account:#{from.id}" => version_of(from)},
            data: {loan_id: loan.id, from_id: from.id, date: date, payment: BigDecimal(amount.to_s).to_s("F"), payment_type: "deferred"})
        end
        # Unstated fees / escrow are the loan's per-payment amounts (LoanServicing); the split is the engine's.
        split = loan_payments.split(loan: loan, payment: step.params["amount"], on: date, interest: step.params["interest"],
          fees: step.params["fees"] || :servicing, escrow: step.params["escrow"] || :servicing, payment_type: payment_type)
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
                 stated_interest: step.params["interest"]&.to_s})
      end

      def execute(prepared)
        data = prepared.data
        if data[:payment_type] == "deferred"
          recorded = Finance::Financing::RepaymentRecorder.new(user).defer(loan_account_id: data[:loan_id], from_account_id: data[:from_id],
            booked_on: data[:date], payment: data[:payment], client_key: "billie:#{SecureRandom.uuid}", actor: "user")
          return Outcome.new(card: prepared.card.merge(saved: true, url: own_path(:finance_financing, tool: "loans", account_id: data[:loan_id])),
            undo: {"event_id" => recorded.event.id})
        end
        # A partial payment is recorded with the interest that was due (the engine applies the waterfall again).
        interest = (data[:payment_type] == "partial" && data[:stated_interest].present?) ? data[:stated_interest] : data[:interest]
        recorded = Finance::Financing::RepaymentRecorder.new(user).record(loan_account_id: data[:loan_id], from_account_id: data[:from_id],
          booked_on: data[:date], payment: data[:payment], interest: interest, fees: data[:fees], escrow: data[:escrow],
          estimated_interest: (data[:estimated] ? data[:interest] : nil), payment_type: data[:payment_type],
          client_key: "billie:#{SecureRandom.uuid}", actor: "user")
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
        (resolution.found? && accounts.include?(resolution.value)) ? resolution.value : nil
      end

      def ask(field, code, accounts)
        Outcome.new(clarifications: [clarification(field, code, options: accounts.map { |account| {value: account.id.to_s, label: account_label(account)} })])
      end
    end
  end
end
