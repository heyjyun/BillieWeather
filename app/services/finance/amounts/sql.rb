module Finance
  module Amounts
    # SQL forms of the resolution rules for aggregate readers. Same semantics as Resolver:
    #
    # * BASIS   — what a row contributes to income/expense/spending: the confirmed settlement when there is one,
    #             else the recorded amount (a pending row's estimate in its original currency).
    # * POSTED  — what a row moves in a native account balance: the confirmed component only. Pending,
    #             unsettled and cancelled rows move nothing.
    #
    # Every expression assumes finance_transactions joined (LEFT OUTER) to finance_statements and finance_bank_accounts.
    module Sql
      T = "finance_transactions"
      BASIS_AMOUNT = "COALESCE(#{T}.settled_amount, #{T}.amount)"
      POSTED_AMOUNT = <<~SQL.squish.freeze
        (CASE WHEN #{T}.settlement_status = 'not_required'
              THEN (CASE WHEN #{T}.bank_posting_status IN ('posted','reversed') THEN #{T}.amount ELSE 0 END)
              ELSE COALESCE(#{T}.settled_amount, 0) END)
      SQL

      module_function

      # Denomination of BASIS/POSTED. `fallback` is a SQL literal or bind placeholder for rows with no currency at all.
      def currency(fallback = nil)
        parts = ["#{T}.settled_currency", "#{T}.source_currency", "finance_statements.currency", "finance_bank_accounts.currency"]
        parts << fallback if fallback
        "COALESCE(#{parts.join(", ")})"
      end

      def basis_amount = Arel.sql(BASIS_AMOUNT)

      def posted_amount = Arel.sql(POSTED_AMOUNT)
    end
  end
end
