require "test_helper"

# The simulator is deterministic and keeps the future out of history (docs/architecture/demo-data-studio.md).
class DemoStudio::SimulatorTest < ActiveSupport::TestCase
  AS_OF = Date.new(2026, 12, 1)

  def plan(key = "small_business", seed: 7, months: 6, **options)
    DemoStudio::Simulator.new(profile_key: key, seed: seed, months: months, as_of: AS_OF, **options).call
  end

  test "the same inputs give the same plan and a different seed gives different data" do
    DemoStudio::Profiles.keys.each do |key|
      assert_equal plan(key).truth, plan(key).truth, key
      assert_equal plan(key).rows, plan(key).rows, key
    end
    refute_equal plan(seed: 7).rows, plan(seed: 8).rows
  end

  test "history ends at as_of and the 90-day future exists only as ground truth" do
    result = plan
    assert result.rows.all? { |row| row[:date] <= AS_OF }
    assert result.rows.all? { |row| row[:date] >= result.start_on }
    truth = result.truth
    assert_equal "demo-studio-ground-truth-v1", truth["dataset"]
    assert_equal 91, truth["daily_path"].size
    assert truth["future_events"].all? { |event| Date.iso8601(event["date"]) > AS_OF }
    assert_equal %w[30 60 90], truth["cash_flow"].keys
    assert truth["invoices"].any?
    assert truth["invoices"].all? { |invoice| Date.iso8601(invoice["issued_on"]) <= AS_OF }
  end

  test "currencies are honoured: base, an extra foreign account, and zero-decimal currencies" do
    result = plan("stable_household", base_currency: "GBP", currencies: ["JPY"])
    assert_equal "GBP", result.base_currency
    assert_equal "JPY", result.foreign_currency
    travel = result.accounts.find { |account| account[:key] == "travel" }
    assert_equal "JPY", travel[:currency]
    jpy = result.rows.select { |row| row[:account] == "travel" }
    assert jpy.all? { |row| row[:amount] == row[:amount].round(0) }
  end

  test "every profile labels the anomalies it injected" do
    labels = plan("overextended").anomalies.map { |label| label["kind"] }
    assert_includes labels, "duplicate_charge"
    assert_includes labels, "new_merchant"
    assert_includes labels, "spike"
  end
end
