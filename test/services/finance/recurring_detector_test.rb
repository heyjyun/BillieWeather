require "test_helper"

class Finance::RecurringDetectorTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, current_balance: "1000")
    @account = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
  end

  def transaction(amount, date, description: "Netflix", kind: "expense", merchant: nil, recurring_rule: nil)
    Finance::Transaction.create!(user: @user, bank_account: @account, booked_on: date, description: description,
      amount: amount, category: Finance::Transaction::UNCATEGORIZED, kind: kind, entry_origin: "manual",
      merchant: merchant, recurring_rule: recurring_rule)
  end

  test "four monthly charges at a consistent amount are detected with a high confidence and the right next date" do
    travel_to Time.zone.local(2026, 11, 20, 12) do
      base = @user.finance_today
      [3, 2, 1, 0].each { |n| transaction("15.99", base << n) }
      suggestions = Finance::RecurringDetector.new(@user).call
      assert_equal 1, suggestions.size
      s = suggestions.first
      assert_equal "expense", s.kind
      assert_equal "monthly", s.frequency
      assert_equal 1, s.interval
      assert_equal "15.99", s.estimated_amount
      assert_nil s.amount_range
      assert_equal (base << 0 >> 1).iso8601, s.next_expected_date
      assert s.confidence > 0.5
      assert_equal 4, s.supporting_transaction_ids.size
    end
  end

  test "a couple of one-off, unrelated transactions are not flagged as recurring" do
    transaction("12.00", @user.finance_today, description: "Coffee shop")
    transaction("45.00", @user.finance_today - 50, description: "Random store")
    assert_empty Finance::RecurringDetector.new(@user).call
  end

  test "a variable-amount utility bill with a consistent monthly timing is still detected, with an amount range" do
    travel_to Time.zone.local(2026, 11, 20, 12) do
      base = @user.finance_today
      amounts = ["80.00", "95.00", "110.00", "88.00"]
      [3, 2, 1, 0].each_with_index { |n, i| transaction(amounts[i], base << n, description: "Electric Co") }
      s = Finance::RecurringDetector.new(@user).call.first
      refute_nil s
      refute_nil s.amount_range
      assert_equal "80.00", s.amount_range[:min]
      assert_equal "110.00", s.amount_range[:max]
    end
  end

  test "transactions already linked to a recurring rule are not re-suggested" do
    rule = Finance::RecurringRule.create!(user: @user, name: "Netflix", frequency: "monthly", interval: 1,
      start_on: @user.finance_today - 90, template: {"kind" => "expense", "amount" => "15.99", "account_id" => @account.id.to_s})
    [3, 2, 1, 0].each { |n| transaction("15.99", @user.finance_today << n, recurring_rule: rule) }
    assert_empty Finance::RecurringDetector.new(@user).call
  end

  test "dismissing a suggestion (via the existing assistant-feedback mechanism) hides it on the next call" do
    travel_to Time.zone.local(2026, 11, 20, 12) do
      base = @user.finance_today
      [3, 2, 1, 0].each { |n| transaction("15.99", base << n) }
      suggestion = Finance::RecurringDetector.new(@user).call.first
      refute_nil suggestion
      profile = Finance::Profile.find_by!(user: @user)
      Finance::AssistantFeedback.apply(profile, "discover:#{suggestion.dismiss_key}", {"status" => "dismissed"})
      assert_empty Finance::RecurringDetector.new(@user).call
    end
  end
end
