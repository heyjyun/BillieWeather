require "test_helper"

class Finance::DataDeletionTest < ActiveSupport::TestCase
  test "cached forecasts are cleared only for the deleted person" do
    cache = ActiveSupport::Cache::MemoryStore.new
    mine = Finance::DataDeletion::FORECAST_CACHE_NAMESPACES.map { |namespace| [namespace, 42, "2026-11-08", "a"] }
    similar_id = [Finance::CashFlowForecast::PROPHET_CACHE_NAMESPACE, 421, "2026-11-08", "a"]
    mine.each { |key| cache.write(key, 1) }
    cache.write(similar_id, 2)
    Finance::DataDeletion.clear_cached_forecasts(42, cache: cache)
    mine.each { |key| assert_nil cache.read(key) }
    assert_equal 2, cache.read(similar_id)
  end

  test "the key the forecast writes is one deletion clears" do
    assert_includes Finance::DataDeletion::FORECAST_CACHE_NAMESPACES, Finance::CashFlowForecast::PROPHET_CACHE_NAMESPACE
    source = File.read(Rails.root.join("app/services/finance/cash_flow_forecast.rb"))
    assert_equal 1, source.scan(%r{"finance/prophet/v\d}).size, "forecast cache keys must use PROPHET_CACHE_NAMESPACE"
  end

  test "a cache that cannot match keys does not fail deletion" do
    assert_nil Finance::DataDeletion.clear_cached_forecasts(1, cache: ActiveSupport::Cache::NullStore.new)
  end

  test "deletes every finance table for one user and nothing else" do
    user = create(:user)
    other = create(:user)
    [user, other].each_with_index do |person, index|
      Finance::Profile.create!(user: person, currency: "USD")
      statement = Finance::Statement.create!(user: person, filename: "a.csv", currency: "USD", sha256: index.to_s * 64, transaction_count: 1)
      Finance::Transaction.create!(user: person, statement: statement, booked_on: Date.current, description: "x", amount: 1, category: "Income")
      person.finance_assistant_messages.create!(role: "user", content: "Will I run out of cash?")
    end
    counts = Finance::DataDeletion.call(user: user)
    assert_equal 1, counts["finance_assistant_messages"]
    assert_equal 1, Finance::AssistantMessage.where(user: other).count
    assert_equal 1, counts["finance_transactions"]
    assert_equal 1, counts["finance_statements"]
    assert_equal 1, counts["finance_profiles"]
    assert_equal 1, Finance::Transaction.where(user: other).count
    assert_equal 1, Finance::Profile.where(user: other).count
    assert_raises(ArgumentError) { Finance::DataDeletion.new(user: User.new) }
  end

  test "deletes standing tag rules and their suppressions for one user and nothing else" do
    user = create(:user)
    other = create(:user)
    [user, other].each do |person|
      Finance::Profile.create!(user: person, currency: "USD")
      tag = Finance::Tag.create!(user: person, name: "Study")
      statement = Finance::Statement.create!(user: person, filename: "a.csv", currency: "USD", sha256: SecureRandom.hex(32), transaction_count: 1)
      entry = Finance::Transaction.create!(user: person, statement: statement, booked_on: Date.current, description: "Starbucks", amount: -1, category: "Uncategorized")
      rule = Finance::TagRule.create!(user: person, tag: tag, merchant_key: "starbucks")
      Finance::TagRuleSuppression.create!(user: person, tag_rule: rule, finance_transaction: entry)
    end
    counts = Finance::DataDeletion.call(user: user)
    assert_equal 1, counts["finance_tag_rules"]
    assert_equal 1, counts["finance_tag_rule_suppressions"]
    assert_equal 1, Finance::TagRule.where(user: other).count
    assert_equal 1, Finance::TagRuleSuppression.where(user: other).count
  end
end
