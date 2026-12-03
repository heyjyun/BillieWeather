require "test_helper"
require_relative "../../support/billie_method_stub"
require_relative "../../support/managed_ai_helpers"

class Finance::LearningCenterTest < ActiveSupport::TestCase
  include BillieMethodStub
  include ManagedAiHelpers

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US")
    @entries = 3.times.map { |i| import(i + 1) }
    @ledger = Finance::Ledger.new(@user)
  end

  def import(day)
    csv = StringIO.new("Date,Description,Amount\n2026-01-#{day.to_s.rjust(2, "0")},Zorblax Atelier,-#{day}.00\n")
    csv.define_singleton_method(:original_filename) { "synthetic.csv" }
    Finance::StatementImporter.new(user: @user, file: csv, currency: "USD").call
    @user.finance_transactions.order(:id).last
  end

  def review(entry, category = "Shopping")
    @ledger.update(entry, {category: category}, verify_category: true)
    checkpoint = Finance::Knowledge.head(@user, "zorblax atelier")
    2.times { FinanceKnowledgeJob.perform_now(@user.id, checkpoint.version) } if checkpoint.state == "validated"
  end

  test "a one-evidence correction is a pending candidate, never shown as confirmed" do
    review(@entries[0])
    overview = Finance::LearningCenter.overview(@user)
    assert_empty overview[:confirmed_knowledge]
    assert_equal 1, overview[:pending_candidates].size
    pending = overview[:pending_candidates].first
    assert_equal "zorblax atelier", pending[:match_key]
    assert_equal "candidate", pending[:state]
    assert_equal 1, pending[:evidence_count]
  end

  test "three independent corrections promote it to confirmed knowledge with provenance" do
    review(@entries[0])
    review(@entries[1])
    review(@entries[2])
    overview = Finance::LearningCenter.overview(@user)
    assert_empty overview[:pending_candidates]
    confirmed = overview[:confirmed_knowledge].sole
    assert_equal "Shopping", confirmed[:category]
    assert_equal "active", confirmed[:state]
    assert_equal 3, confirmed[:evidence_count]
    assert_match(/3 transactions you categorized yourself/, confirmed[:provenance])
  end

  test "learning_history lists every revision, oldest state included" do
    review(@entries[0])
    history = Finance::LearningCenter.overview(@user)[:learning_history]
    assert_equal "candidate", history.first[:state]
  end

  test "rejecting a pending candidate revokes it and removes it from pending" do
    review(@entries[0])
    Finance::LearningCenter.reject_candidate(@user, "zorblax atelier")
    overview = Finance::LearningCenter.overview(@user)
    assert_empty overview[:pending_candidates]
    assert_empty overview[:confirmed_knowledge]
    assert_equal "revoked", Finance::Knowledge.head(@user, "zorblax atelier").state
  end

  test "rejecting an already-active rule is a no-op (reject is only for pending candidates)" do
    review(@entries[0])
    review(@entries[1])
    review(@entries[2])
    Finance::LearningCenter.reject_candidate(@user, "zorblax atelier")
    assert_equal "active", Finance::Knowledge.head(@user, "zorblax atelier").state
  end

  test "insight_feedback_summary counts ratings and ignores withdrawn ones" do
    profile = Finance::Profile.find_or_create_by!(user: @user)
    insight = Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: {}, generated_at: Time.current)
    other = Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: {}, generated_at: Time.current)
    Finance::AssistantFeedback.apply(profile, "insight_rating:#{insight.id}", {"rating" => "helpful"})
    Finance::AssistantFeedback.apply(profile, "insight_rating:#{other.id}", {"rating" => "not_helpful"})
    assert_equal({helpful: 1, not_helpful: 1}, Finance::LearningCenter.insight_feedback_summary(@user.reload))

    Finance::AssistantFeedback.apply(profile.reload, "insight_rating:#{other.id}", nil)
    assert_equal({helpful: 1, not_helpful: 0}, Finance::LearningCenter.insight_feedback_summary(@user.reload))
  end

  test "insight_feedback_summary is empty without a profile" do
    stranger = create(:onboarded_user)
    assert_equal({helpful: 0, not_helpful: 0}, Finance::LearningCenter.insight_feedback_summary(stranger))
  end
end
