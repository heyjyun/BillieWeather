require "test_helper"

class Finance::InsightPatternsTest < ActiveSupport::TestCase
  setup { @user = create(:onboarded_user) }

  def observe(key, tier, expense: 2, missing: 0)
    previous = Date.current.beginning_of_month.prev_month
    data = {missing_valuations: missing, monthly: [
      {month: previous.prev_month, net: -1, expenses: 1}, {month: previous, net: -expense, expenses: expense}
    ]}
    @user.with_lock { Finance::InsightPatterns.observe(@user, data, proposal: key, tier: tier) }
  end

  test "S2 and S3 nominations use deterministic facts and two unseen complete months" do
    keys = Finance::InsightPatterns::KEYS
    travel_to Time.utc(2026, 5, 15) do
      assert_empty observe(keys.first, "S2", missing: 1)
      assert_empty observe("code()", "S3")
      assert_empty Finance::Knowledge.history(@user)
      assert_empty observe(keys.first, "S2")
      assert_empty observe(keys.last, "S3")
      assert_equal %w[managed_reasoning managed_summary], Finance::Knowledge.history(@user).where(state: "candidate").pluck(:source).sort
      assert_equal 2, Finance::Knowledge.heads(@user).where(state: "shadow").count
      3.times { assert_empty observe(keys.first, "S2") }
      assert_equal 4, @user.finance_knowledge_version
    end
    travel_to Time.utc(2026, 6, 15) { assert_empty observe(nil, nil) }
    travel_to Time.utc(2026, 8, 15) do
      assert_equal keys, observe(nil, nil)
      assert_equal 2, Finance::Knowledge.heads(@user).where(state: "active").count
      assert_empty Finance::Knowledge.snapshot(@user)[:rules]
      assert_empty observe(nil, nil, expense: 0)
      assert_equal 2, Finance::Knowledge.heads(@user).where(state: "revoked").count
    end
  end
end
