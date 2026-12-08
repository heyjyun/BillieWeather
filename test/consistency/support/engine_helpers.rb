require_relative "scenarios"

module BillieConsistency
  # Shared assertions of the engine consistency tests: the materialized AccountFacts rows against the live
  # whole-ledger statement, and the user-visible readers served by the engine against the Oracle.
  module EngineHelpers
    M = Finance::Materialization

    # [live rows, engine rows] in comparable form for one `today`; refreshes first and requires the facts to be fresh.
    def live_and_engine(user, today)
      profile = Finance::Profile.find_by!(user_id: user.id)
      facts = Finance::AccountFacts.new(user: user, today: today, profile_currency: profile.currency)
      live = Finance::Transaction.connection.select_all(facts.send(:live_sql)).to_a
      groups = M::AccountGroups.new(user_id: user.id, today: today, profile_currency: profile.currency, cutoffs: facts.send(:cutoffs))
      M.refresh(user.id)
      fresh, rows = groups.call
      raise Minitest::Assertion, "facts are not fresh right after a refresh (user #{user.id}, today #{today})" unless fresh
      [Finance::AccountFacts.comparable(live), Finance::AccountFacts.comparable(rows)]
    end

    # Days on which the engine must equal the live statement: the scenario's day, 45 days before, month edges, a future day.
    def probe_days(today)
      [today, today - 45, today.beginning_of_month, today.end_of_month, today.beginning_of_month - 1, today + 40, today - 400]
    end

    def assert_engine_equals_live(user, today, message = nil)
      probe_days(today).each do |day|
        live, engine = live_and_engine(user, day)
        assert_equal live, engine, "#{message}: engine rows != live rows (user #{user.id}, today = #{day})"
      end
    end

    def assert_verify_ok(user, message = nil)
      M.refresh(user.id)
      result = M.verify(user.id)
      assert_equal "ok", result.status, "#{message}: verify returned #{result.status} (#{result.differences} differences, #{result.buckets.first(5)})"
    end

    # Full row sets of both facts tables, for idempotency comparisons.
    def fact_tables(user_id)
      [M::AccountFact, M::FlowFact].map do |model|
        cols = model.column_names - %w[id created_at updated_at]
        model.where(user_id: user_id).pluck(*cols).map { |row| Array(row).map { |v| v.is_a?(BigDecimal) ? v.to_s("F") : v } }.sort_by(&:to_s)
      end
    end

    def engine_footprint(user_id)
      {account: M::AccountFact.where(user_id: user_id).count, flow: M::FlowFact.where(user_id: user_id).count,
       state: M::State.where(user_id: user_id).count, events: M::Event.where(user_id: user_id).count,
       log: Finance::Transaction.connection.select_value("SELECT COUNT(*) FROM finance_change_log WHERE user_id = #{Integer(user_id)}").to_i}
    end

    def change_log_count(user_id) = Finance::Transaction.connection.select_value("SELECT COUNT(*) FROM finance_change_log WHERE user_id = #{Integer(user_id)}").to_i

    # The smoke test's reader comparisons, run with the engine serving AccountFacts.
    def oracle(user) = BillieConsistency::Oracle.new(user)

    def assert_readers_match_oracle(user)
      today = user.finance_today
      M.with_mode("on") do
        assert_equal oracle(user).account_balances, Finance::BankAccount.balances_for(user), "Oracle vs balances_for"
        assert_equal oracle(user).account_balances(as_of: today), Finance::BankAccount.balances_for(user, as_of: today), "Oracle vs balances_for(today)"
        differences = overview_differences(user, today)
        assert_only_liability_sign_differences(differences)
      end
    end

    def overview_differences(user, today)
      profile = Finance::Profile.find_by!(user_id: user.id)
      accounts = Finance::BankAccount.where(user_id: user.id).to_a
      expected = oracle(user).account_balances(as_of: today)
      differences = []
      accounts.map { |a| a.currency.presence || profile.currency }.uniq.each do |currency|
        Finance::OverviewData.new(user: user, profile: profile, accounts: accounts, account: nil, currency: currency, period: nil, today: today).balances.each do |row|
          account, amount = row[:account], row[:amount]
          next if amount.nil? && !account.manual?
          if account.manual?
            assert_equal expected[account.id], amount, "OverviewData (engine on) vs Oracle for manual account #{account.id}"
          elsif expected[account.id] != amount
            differences << {account: account.id, oracle: expected[account.id], overview: amount}
          end
        end
      end
      differences
    end

    # The documented bed convention (TEST-INFRASTRUCTURE.md section 5.2): statement-backed liabilities differ by 2 x closing balance.
    def assert_only_liability_sign_differences(differences)
      return if differences.empty?
      user = Finance::BankAccount.find(differences.first[:account]).user
      credit = Finance::BalanceSync.summary(user: user)[:accounts].to_h { |row| [row[:account].id, row[:credit_balance]] }
      differences.each do |d|
        account = Finance::BankAccount.find(d[:account])
        assert account.liability? && !account.manual?, "unexplained difference on account #{account.id}: #{d}"
        assert_equal 2 * credit.fetch(d[:account]), d[:oracle] - d[:overview], "account #{account.id} differs by more than the sign convention"
      end
    end
  end
end
