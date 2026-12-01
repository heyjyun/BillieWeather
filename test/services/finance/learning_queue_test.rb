require "test_helper"
require_relative "../../support/managed_ai_helpers"

class Finance::LearningQueueTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  QueueRow = Finance::LearningQueue
  Cloud = Finance::CloudLearning

  setup { @user = create(:onboarded_user, :with_managed_ai_consent) }

  test "a worker recovers verified corrections with no UI, API or Active Job delivery" do
    ledger = Finance::Ledger.new(@user)
    3.times do |index|
      csv = StringIO.new("Date,Description,Amount\n2026-01-0#{index + 1},Zorblax Atelier,-4.00\n")
      csv.define_singleton_method(:original_filename) { "synthetic.csv" }
      Finance::StatementImporter.new(user: @user, file: csv, currency: "USD").call
      ledger.update(@user.finance_transactions.order(:id).last, {category: "Shopping"}, verify_category: true)
      Finance::LearningScope.for_user(@user).update!(next_cloud_learning_due_at: 1.second.ago)
      QueueRow.tick
    end
    head = Finance::Knowledge.head(@user, "zorblax atelier")
    assert_equal "active", head.state
    assert_equal 3, head.evidence.uniq.size
    assert_equal head.version, QueueRow.find_by!(user: @user).processed_version
    assert_equal 0, QueueRow.tick
    assert_equal head.version, Finance::LearningScope.for_user(@user).knowledge_version
    assert_equal head.version, @user.reload.finance_knowledge_version
    assert_empty @user.ai_usage_events
    assert_empty Finance::Knowledge.snapshot(create(:onboarded_user, :with_managed_ai_consent))[:rules]
  end

  test "a failed transaction retries and deletion clears the durable queue" do
    scope = Finance::LearningScope.for_user(@user)
    scope.record!("decision_feedback")
    scope.update!(next_cloud_learning_due_at: 1.second.ago)
    stub_method(Finance::LearningOrchestrator, :evaluate_book, ->(*) { raise ActiveRecord::Deadlocked }) do
      assert_equal 0, QueueRow.tick
    end
    row = QueueRow.find_by!(user: @user)
    assert_equal 1, row.failures
    assert_nil scope.reload.last_successful_cloud_learning_at
    scope.update!(retry_at: 1.second.ago)
    assert_equal 1, QueueRow.tick
    assert_equal 0, row.reload.failures
    Finance::DataDeletion.call(user: @user)
    assert_nil QueueRow.find_by(user: @user)
  end

  test "monthly managed nomination binds consent and uses only two boolean signals" do
    pref = Ai::Preference.for(@user)
    pref.update!(monthly_token_limit: 10000, monthly_spend_limit_micros: 10000)
    with_managed do
      route = Cloud.target(@user)
      receipt = Cloud.authorization(@user, route)
      other = create(:onboarded_user, :with_managed_ai_consent)
      refute_equal receipt, Cloud.authorization(other, Cloud.target(other))
      assert_raises(ArgumentError) { Cloud.configure!(other, pref, receipt) }
      @user.with_lock { Cloud.configure!(@user, pref, receipt) }
      row = QueueRow.find_by!(user: @user)
      assert Cloud.authorized?(@user, row, route)
      with_managed_env("BILLIE_TEST_BAIE_S2_GEMINI_API_KEY" => "rotated-fixture") { refute Cloud.authorized?(@user, row, route) }
      latest = Date.current.beginning_of_month.prev_month
      snapshot = {missing_valuations: 0, monthly: [latest.prev_month, latest].each_with_index.map { |date, i|
        {month: date, net: -1, expenses: i + 1}
      }}
      reader = Struct.new(:to_h).new(snapshot)
      calls = 0
      transport = ->(user:, request:, target:, authorize:) {
        calls += 1
        assert_equal @user.id, user.id
        assert target.managed?
        assert authorize.call
        assert_equal({"both_months_net_negative" => true, "spending_increased" => true}, JSON.parse(request.messages.sole[:content]))
        Ai::Gateway::Result.new(response: Ai::Response.new(text: {pattern: "pattern/net_outflow"}.to_json), target: target, usage_event_ids: [])
      }
      stub_method(Finance::Snapshot, :new, reader) do
        stub_method(Ai::Gateway, :complete, transport) do
          scope = Finance::LearningScope.for_user(@user)
          scope.record!("decision_feedback")
          scope.update!(next_cloud_learning_due_at: 1.second.ago)
          assert_equal 1, QueueRow.tick
          assert_equal 0, QueueRow.tick
        end
      end
      assert_equal 1, calls
      assert_equal "shadow", Finance::Knowledge.head(@user, "pattern/net_outflow").state
      Cloud.configure!(@user, pref, "")
      refute Cloud.authorized?(@user, row.reload, route)
    end
  end
end
