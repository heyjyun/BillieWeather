require "test_helper"
require_relative "support/scenarios"

# Smoke test of the consistency scenarios (docs/handoff/task-01/TEST-INFRASTRUCTURE.md): every scenario runs at the
# small size, its manifest is checked, and the Oracle is compared with the app's current calculators where they
# should agree. Large sizes only on request:  CONSISTENCY_LEVEL=L2 bin/rails test test/consistency
#
# Where the Oracle and a calculator legitimately differ, the test names the reason instead of hiding it:
#  * OverviewData#balances reads a STATEMENT-backed account (not manual, no opening balance) as the latest statement's
#    closing balance plus later rows, and only to today. The Oracle sums the ledger. They agree only while the
#    statement and the ledger agree (Oracle#statement_drift is empty).
#  * BankAccount.balances_for(as_of: nil) includes future-dated rows; OverviewData stops at today.
module BillieConsistency
  class ScenariosSmokeTest < ActiveSupport::TestCase
    S = BillieConsistency::Scenarios
    # 1/3 of the fixed seed's dates are relative to this day, so pin it: results do not depend on when the suite runs.
    SIZE = ENV["CONSISTENCY_LEVEL"].presence || :small

    def oracle(user) = BillieConsistency::Oracle.new(user)

    def today(user) = user.finance_today

    # Oracle == the app's per-account balance (BankAccount.balances_for) for every account, now and as of today.
    def assert_oracle_matches_bank_account(user)
      assert_equal oracle(user).account_balances, Finance::BankAccount.balances_for(user), "Oracle vs BankAccount.balances_for (all rows)"
      assert_equal oracle(user).account_balances(as_of: today(user)), Finance::BankAccount.balances_for(user, as_of: today(user)), "Oracle vs BankAccount.balances_for(as_of: today)"
      sample = Finance::BankAccount.where(user_id: user.id).order(:id).limit(25)
      sample.each { |account| assert_equal oracle(user).account_balances(as_of: today(user))[account.id], account.balance(as_of: today(user)), "BankAccount#balance #{account.id}" }
    end

    # Oracle == OverviewData#balances for manual accounts; differences on statement-backed accounts are collected.
    # Returns [{account:, oracle:, overview:}] of those legitimate differences.
    def compare_with_overview(user)
      profile = Finance::Profile.find_by!(user_id: user.id)
      accounts = Finance::BankAccount.where(user_id: user.id).to_a
      expected = oracle(user).account_balances(as_of: today(user))
      differences = []
      accounts.map { |a| a.currency.presence || profile.currency }.uniq.each do |currency|
        Finance::OverviewData.new(user: user, profile: profile, accounts: accounts, account: nil, currency: currency, period: nil, today: today(user)).balances.each do |row|
          account, amount = row[:account], row[:amount]
          next if amount.nil? && !account.manual? # a statement account without a known balance: the overview shows none
          if account.manual?
            assert_equal expected[account.id], amount, "OverviewData vs Oracle for manual account #{account.id} (#{account.display_name})"
          elsif expected[account.id] != amount
            differences << {account: account.id, oracle: expected[account.id], overview: amount}
          end
        end
      end
      differences
    end

    # The one legitimate difference on the synthetic bed: its statements for credit/loan accounts close at the SIGNED ledger
    # figure (negative = owed), while the app reads a statement's printed closing balance on a liability as the amount owed
    # (positive) and negates it. The overview therefore shows the opposite sign. A bed convention, not an app defect.
    # Exactly: overview = -closing + movement after the statement, Oracle = closing + movement after it, so
    # Oracle - overview = 2 x the latest statement's printed closing balance (BalanceSync's credit_balance).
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

    def assert_expected_balances(result)
      expected = result.manifest.dig(:expected, :balances)
      refute_empty expected, "manifest carries expected balances"
      actual = oracle(result.user).account_balances
      expected.each { |id, value| assert_equal value, actual.fetch(id), "shadow vs Oracle for account #{id} in #{result.manifest[:scenario]}" }
    end

    def assert_no_oracle_drift_for_bed(user)
      assert_empty oracle(user).statement_drift.select { |d| Finance::BankAccount.find(d[:account_id]).name == "Checking" }, "the synthetic bed closes every statement at the ledger"
    end

    test "baseline: sizes, accounts and currencies" do
      result = S.baseline(size: SIZE)
      m = result.manifest
      assert_equal S.dimensions(SIZE).first, m[:oracle][:total], "every requested entry exists"
      assert_equal S.dimensions(SIZE).last, m[:oracle][:accounts]
      assert_includes m[:currencies], "EUR"
      assert_includes m[:currencies], "JPY"
      assert_operator m[:oracle][:trashed], :>, 0, "about 1% of the entries are trashed"
      assert_oracle_matches_bank_account(result.user)
      differences = compare_with_overview(result.user)
      assert_only_liability_sign_differences(differences)
      assert_no_oracle_drift_for_bed(result.user)
    end

    test "multi currency: JPY and 3-decimal accounts" do
      result = S.multi_currency(size: SIZE)
      assert_expected_balances(result)
      assert_oracle_matches_bank_account(result.user)
      assert_only_liability_sign_differences(compare_with_overview(result.user))
      probe = result.manifest[:precision_probe]
      assert_match(/refused/, probe.fetch(["JPY", "100.50"]), "a 0-decimal currency refuses cents")
      assert_equal :accepted, probe.fetch(["JPY", "100"])
      assert_match(/refused/, probe.fetch(["EUR", "1.234"]))
      # KWD/BHD are real ISO currencies with 3 decimals; the ledger and the schema are 2 decimals (amount_precision).
      assert_match(/refused/, probe.fetch(["KWD", "1.234"]), "3-decimal amounts are not representable (limitation, see doc)")
    end

    test "historical corrections: edits, back-dated entry, opening balance change" do
      result = S.historical_corrections(size: SIZE)
      assert_expected_balances(result)
      assert_oracle_matches_bank_account(result.user)
      trace = result.manifest[:trace].to_h
      primary = result.manifest[:accounts][:primary]
      assert_equal 6, trace.size
      assert_operator trace[:opening_balance_changed][primary], :==, trace[:account_changed][primary] + 250
      # The back-dated entry makes the importer's statement disagree with the ledger: legitimate, and visible.
      drift = oracle(result.user).statement_drift.select { |d| d[:statement_id] == result.manifest[:statement_id] }
      assert_equal 1, drift.size, "the back-dated entry moved the ledger away from the statement's closing balance"
      assert_equal(-77, drift.first[:ledger] - drift.first[:statement])
      imported = result.manifest[:accounts][:imported]
      assert_only_liability_sign_differences(compare_with_overview(result.user))
      assert Finance::BankAccount.find(imported).manual?
    end

    test "bulk import through the real importer" do
      result = S.bulk_import(size: SIZE)
      m = result.manifest
      assert_equal 3, m[:statement_ids].size
      assert_equal 360, Finance::Transaction.where(bank_account_id: m[:account_id]).count
      assert_expected_balances(result)
      assert_oracle_matches_bank_account(result.user)
      assert_equal ["imported"], m[:batch_results].map { |r| r[:status] }.uniq
      compare_with_overview(result.user) # statement-backed accounts may legitimately differ; only manual ones are asserted
    end

    test "deletion: trash, restore, purge, batch delete, and another user's DataDeletion" do
      result = S.deletion(size: SIZE)
      m = result.manifest
      assert_expected_balances(result)
      assert_oracle_matches_bank_account(result.user)
      assert_equal 0, m[:other_after][:total], "the other user's rows are gone"
      assert_operator m[:other_before][:total], :>, 0
      assert_equal m[:purged_ids].sort, (m[:purged_ids] - Finance::Transaction.where(id: m[:purged_ids]).pluck(:id)).sort, "purged rows no longer exist"
      assert_equal m[:trashed_ids].size - m[:restored_ids].size - m[:purged_ids].size, Finance::Transaction.trashed.where(id: m[:trashed_ids]).count, "restored leave the trash, purged are gone"
      assert Finance::Transaction.trashed.where(id: m[:batch_deleted_ids]).count == m[:batch_deleted_ids].size
      assert_only_liability_sign_differences(compare_with_overview(result.user))
    end

    test "duplicate events are refused or flagged, never double counted" do
      result = S.duplicate_events(size: SIZE)
      o = result.manifest[:outcomes]
      assert_equal 3, o[:duplicate_rows_within_one_file][:rows_stored], "two identical purchases in one file are both real"
      assert_match(/already/i, o[:same_file_again], "the same file twice is refused")
      assert_equal 1, o[:overlapping_file][:rows_stored_by_it], "only the genuinely new row of an overlapping file is stored"
      assert_equal [true, false], o[:same_receipt_twice][:created]
      assert_equal 1, o[:same_receipt_twice][:receipt_count]
      if (poster = o[:recurring_poster_twice])
        assert_equal 0, poster[:posted].last, "a second run posts nothing"
      end
      assert_expected_balances(result)
      assert_oracle_matches_bank_account(result.user)
    end

    test "interrupted jobs leave a known state" do
      result = S.interrupted_jobs(size: SIZE)
      m = result.manifest
      assert_equal 4, m[:post_job_interrupted][:refreshes_attempted], "fail_after 3 => the 4th refresh raises"
      assert m[:post_job_interrupted][:error]
      assert_equal 10, m[:statement_postings_removed]
      assert_equal m[:journal_before] + 3, m[:post_job_interrupted][:journal_entries_left], "the three refreshes before the failure stay posted (no rollback)"
      assert_equal m[:journal_before] + 10, m[:post_job_after_retry][:journal_entries], "the retry completes the other seven"
      assert m[:post_job_after_retry][:idempotent], "a further retry changes nothing"
      assert m[:import_interrupted][:rolled_back], "an import that dies after writing its rows leaves no statement and no entries"
      assert_equal %w[imported failed imported], m[:batch_with_bad_file].map { |r| r[:status] }
      assert_expected_balances(result)
      assert_oracle_matches_bank_account(result.user)
    end
  end

  # Real parallel connections need committed rows, so no transaction around the test; everything is removed after.
  class ConcurrentScenariosTest < ActiveSupport::TestCase
    self.use_transactional_tests = false

    test "concurrent mutations on one account keep every calculator in agreement" do
      # The synthetic bed saves global FX rate sheets (not per user, so Scenarios.cleanup cannot see them). Committed,
      # they would leak into every later test that expects an empty or its own rate store.
      sheets_before = Finance::Fx::Store::Sheet.pluck(:id)
      result = BillieConsistency::Scenarios.concurrent_mutations(size: ScenariosSmokeTest::SIZE)
      m = result.manifest
      user = result.user
      assert_equal m[:threads] * m[:rounds], m[:ok] + m[:errors].size, "every operation is accounted for"
      created = m[:operations].select { |op| op[2] == :ok && op[3][0] == :create }.map { |op| op[3][1] }
      assert_equal created.size, Finance::Transaction.where(id: created).count, "no created entry was lost"
      assert_equal created.uniq.size, created.size
      oracle = BillieConsistency::Oracle.new(user)
      assert_equal oracle.account_balances, Finance::BankAccount.balances_for(user)
      assert_equal oracle.account_balances(as_of: user.finance_today), Finance::BankAccount.balances_for(user, as_of: user.finance_today)
    ensure
      BillieConsistency::Scenarios.cleanup(user)
      Finance::Fx::Store::Sheet.where.not(id: sheets_before).delete_all if sheets_before
    end
  end
end
