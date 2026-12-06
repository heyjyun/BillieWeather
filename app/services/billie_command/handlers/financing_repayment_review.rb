module BillieCommand
  module Handlers
    # financing.repayment.review: what the person actually paid on their loans this year (principal, interest, fees,
    # escrow -- Finance::Financing::LoanPayments#totals, the Financing Engine's read contract) and the earlier payments
    # that still count entirely as principal (LoanPayments#unallocated_payments), with a link to correct them. Read-only;
    # every figure comes from recorded ledger data, nothing is estimated by the AI.
    class FinancingRepaymentReview < Base
      include FixedAssetSupport

      def run(step)
        loans = Finance::Financing::LoanPayments.new(user, today: today)
        from = Date.new(today.year, 1, 1)
        totals = loans.totals(from: from, to: today)
        accounts = user.finance_bank_accounts.where(id: totals.keys).index_by(&:id)
        items = totals.filter_map do |loan_id, row|
          account = accounts[loan_id] or next
          {label: account.display_name.to_s.first(60), amount: money(row["interest"]), currency: account.currency,
           sub: I18n.t("billie.financing_engine.review.paid_line", principal: money_label(row["principal"], account.currency),
             fees: money_label(row["fees"] + row["escrow"], account.currency), count: row["payments"])}
        end
        pending = loans.unallocated_payments(limit: 20)
        if pending.any?
          items << {label: I18n.t("billie.financing_engine.review.unallocated", count: pending.size),
                    sub: I18n.t("billie.financing_engine.review.unallocated_help")}
        end
        loan = pending.first&.loan
        Outcome.new(card: {type: "list", metric: I18n.t("billie.financing_engine.review.title", year: today.year), count: items.size, items: items,
                           status: (pending.any? ? "needs_review" : "ok"),
                           url: own_path(:finance_financing, tool: "loans", account_id: loan&.id, anchor: (loan ? "split-#{loan.id}" : nil))})
      end
    end
  end
end
