require "test_helper"
require_relative "support/engine_helpers"

# Every consistency scenario again, with the materialization engine serving the facts:
#  (a) the user-visible readers (BankAccount.balances_for, OverviewData#balances) in mode "on" still equal the Oracle
#      wherever the smoke test establishes that the live readers do (incl. the documented liability sign convention);
#  (b) the materialized AccountFacts rows equal the live whole-ledger statement for several `today` values;
#  (c) Materialization.verify is "ok";
#  (d) after DataDeletion nothing of the owner is left in the facts, state, events or change log.
module BillieConsistency
  class EngineScenariosTest < ActiveSupport::TestCase
    include EngineHelpers
    S = BillieConsistency::Scenarios
    SIZE = ENV["CONSISTENCY_LEVEL"].presence || :small

    def check(result)
      user = result.user
      assert_readers_match_oracle(user)
      assert_engine_equals_live(user, user.finance_today, result.manifest[:scenario])
      assert_verify_ok(user, result.manifest[:scenario])
      result
    end

    %i[baseline multi_currency historical_corrections bulk_import duplicate_events interrupted_jobs].each do |name|
      test "#{name}: engine == live == oracle, verify ok" do
        check(S.run(name, size: SIZE))
      end
    end

    test "deletion: engine == live, and DataDeletion leaves nothing of the other owner" do
      result = check(S.run(:deletion, size: SIZE))
      other_id = result.manifest.fetch(:other_user_id)
      assert_equal({account: 0, flow: 0, state: 0, events: 0, log: 0}, engine_footprint(other_id), "no derived row remains for the deleted owner")
      assert_readers_match_oracle(result.user)
    end

    test "DataDeletion removes a built engine state, events and log rows" do
      user = S.run(:baseline, size: :small).user
      M.refresh(user.id)
      M.record("shadow_skipped", user_id: user.id, reader: "x")
      Finance::Transaction.where(user_id: user.id).limit(2).update_all("amount = amount + 1")
      refute_equal 0, engine_footprint(user.id).values.sum
      assert_operator change_log_count(user.id), :>, 0
      Finance::DataDeletion.call(user: user)
      assert_equal({account: 0, flow: 0, state: 0, events: 0, log: 0}, engine_footprint(user.id))
    end
  end

  class EngineConcurrentScenarioTest < ActiveSupport::TestCase
    include EngineHelpers
    self.use_transactional_tests = false

    test "concurrent_mutations: engine == live, verify ok" do
      sheets_before = Finance::Fx::Store::Sheet.pluck(:id)
      result = BillieConsistency::Scenarios.concurrent_mutations(size: EngineScenariosTest::SIZE)
      user = result.user
      assert_readers_match_oracle(user)
      assert_engine_equals_live(user, user.finance_today, "concurrent_mutations")
      assert_verify_ok(user, "concurrent_mutations")
    ensure
      BillieConsistency::Scenarios.cleanup(user)
      Finance::Fx::Store::Sheet.where.not(id: sheets_before).delete_all if sheets_before
    end
  end
end
