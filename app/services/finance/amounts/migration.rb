module Finance
  module Amounts
    # Deterministic, idempotent backfill and verification for the multi-currency ledger
    # (docs/architecture/multi-currency-ledger.md §8). Never infers an original amount or a rate from market data.
    module Migration
      USER_ENTERED = Facts::USER_ENTERED

      module_function

      # Returns counts of what it created/filled. Safe to run any number of times.
      def backfill!(user_ids: nil)
        stats = Hash.new(0)
        accounts = BankAccount.all
        accounts = accounts.where(user_id: user_ids) if user_ids
        accounts.find_each do |account|
          BankAccount.transaction do
            if account.currency.present?
              stats[:primary] += 1 if ensure_ledger(account, account.currency, "primary")
            end
            Fx::Portfolio::Pocket.where(bank_account_id: account.id).distinct.pluck(:currency).each do |code|
              stats[:observation] += 1 if ensure_ledger(account, code, "observation")
            end
            posting_currencies(account).each do |code|
              next if code.nil? || code == account.currency
              stats[:posting] += 1 if ensure_ledger(account, code, "posting")
            end
          end
        end
        # Recorded originals of user-entered rows only. Imported rows keep NULL (original not separately known).
        scope = Transaction.where(entry_origin: USER_ENTERED, original_currency: nil).where.not(source_currency: nil)
        scope = scope.where(user_id: user_ids) if user_ids
        stats[:originals] = scope.update_all("original_amount = amount, original_currency = source_currency")
        stats
      end

      def ensure_ledger(account, code, origin)
        return false unless Fx::Registry::UNITS.key?(code)
        return false if AccountCurrencyLedger.exists?(bank_account_id: account.id, currency_code: code)
        AccountCurrencyLedger.ensure!(account, code, origin: origin)
        true
      end

      def posting_currencies(account)
        Transaction.live.where(bank_account_id: account.id).left_outer_joins(:statement, :bank_account)
          .where(bank_posting_status: %w[posted reversed]).distinct.pluck(Arel.sql(Sql.currency))
      end

      # Per account: the pre-migration formula (opening + Σ live amount, any currency) vs the native primary balance.
      # Every difference is explained by rows the old formula mixed in from another currency, or by lifecycle
      # states that did not exist before (pending, settled). Anything else is reported as unexplained.
      def verify(user_ids: nil)
        report = {accounts: 0, unchanged: 0, explained: [], unexplained: [], cache_mismatches: [], unbalanced_entries: []}
        accounts = BankAccount.all
        accounts = accounts.where(user_id: user_ids) if user_ids
        accounts.find_each do |a|
          report[:accounts] += 1
          legacy = legacy_balance(a)
          current = a.balance
          if legacy == current
            report[:unchanged] += 1
            next
          end
          # Partition of the rows the legacy formula summed: retired statement rows (A), rows in another currency (B),
          # rows in the primary currency whose posting differs from the recorded amount (C).
          legacy_rows = Transaction.where(bank_account_id: a.id, deleted_at: nil, superseded_by_id: nil).left_outer_joins(:statement, :bank_account)
          legacy_rows = legacy_rows.where("booked_on > ?", a.opening_balance_on) if a.balance_snapshot?
          retired = legacy_rows.where.not(settled_into_id: nil)
          kept = legacy_rows.where(settled_into_id: nil)
          other = a.currency ? kept.where("#{Sql.currency} <> ?", a.currency) : kept.none
          same = a.currency ? kept.where("#{Sql.currency} = ?", a.currency) : kept
          parts = {retired_statement_rows: retired.sum(:amount), other_currency_rows: other.sum(:amount),
                   lifecycle_rows: same.sum(:amount) - same.sum(Sql.posted_amount)}
          explained = current && (legacy - parts.values.sum) == current
          row = {account_id: a.id, legacy: legacy&.to_s("F"), native: current&.to_s("F")}.merge(parts.transform_values { |v| v.to_d.to_s("F") })
          (explained ? report[:explained] : report[:unexplained]) << row
        rescue NoMethodError, TypeError
          report[:unexplained] << {account_id: a.id, legacy: legacy&.to_s("F"), native: current&.to_s("F")}
        end
        settled = Transaction.where.not(settlement_status: "not_required")
        settled = settled.where(user_id: user_ids) if user_ids
        allocations = Facts.allocations_for(settled.pluck(:id))
        settled.find_each do |t|
          rows = allocations.fetch(t.id, [])
          expected = rows.empty? ? nil : rows.sum(&:settled_amount)
          consistent = expected == t.settled_amount && (rows.empty? || rows.first.settlement.settled_currency == t.settled_currency)
          unless consistent
            report[:cache_mismatches] << {transaction_id: t.id, cached: t.settled_amount&.to_s("F"), allocations: expected&.to_s("F")}
          end
        end
        entries = JournalEntry.posted.includes(:lines)
        entries = entries.where(user_id: user_ids) if user_ids
        entries.find_each { |e| report[:unbalanced_entries] << e.id unless e.balanced? }
        report[:ok] = report[:unexplained].empty? && report[:cache_mismatches].empty? && report[:unbalanced_entries].empty?
        report
      end

      # Exactly the formula BankAccount#balance used before 20261202150000 (multi-currency-ledger.md §8).
      def legacy_balance(a)
        return if a.balance_pending?
        scope = Transaction.where(bank_account_id: a.id, deleted_at: nil, superseded_by_id: nil)
        scope = scope.where("booked_on > ?", a.opening_balance_on) if a.balance_snapshot?
        a.opening_balance + scope.sum(:amount)
      end
    end
  end
end
