require "test_helper"

class Finance::RecurringMatcherTest < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    Finance::Profile.create!(user: @user, current_balance: "1000")
    @account = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
  end

  def rule(amount_kind: "fixed", amount: "60.00", estimated_min: nil, estimated_max: nil, recording_method: "smart_match", kind: "expense")
    template = {"kind" => kind, "amount" => amount, "account_id" => @account.id.to_s, "amount_kind" => amount_kind, "recording_method" => recording_method}
    template["estimated_min"] = estimated_min if estimated_min
    template["estimated_max"] = estimated_max if estimated_max
    Finance::RecurringRule.create!(user: @user, name: "Internet", frequency: "monthly", interval: 1, start_on: @user.finance_today, template: template)
  end

  def transaction(amount, date, kind: "expense", description: "ISP Co")
    Finance::Transaction.create!(user: @user, bank_account: @account, booked_on: date, description: description,
      amount: amount, category: Finance::Transaction::UNCATEGORIZED, kind: kind, entry_origin: "manual")
  end

  test "a fixed-amount rule links a confident, unambiguous existing transaction instead of posting a duplicate" do
    r = rule
    t = transaction("-60.00", @user.finance_today)
    evaluation = Finance::RecurringMatcher.new(@user).evaluate(r, @user.finance_today)
    assert_equal :linked, evaluation.outcome
    assert_equal t.id, evaluation.link_transaction.id
  end

  test "RecurringPoster links the real transaction instead of creating a second one, for either arrival order" do
    r = rule
    due = @user.finance_today
    transaction("-60.00", due) # the bank transaction arrives first
    result = Finance::RecurringPoster.call(user: @user, today: due, rules: [r])
    assert_equal 1, result[:posted]
    assert_equal 1, @user.finance_transactions.where(recurring_rule_id: r.id, recurring_on: due).count

    r2 = rule
    result2 = Finance::RecurringPoster.call(user: @user, today: due, rules: [r2]) # the due-date pass runs first
    assert_equal 1, result2[:posted]
    posted_tx = @user.finance_transactions.where(recurring_rule_id: r2.id, recurring_on: due).sole
    # A later matcher scan over the now-existing data must not find a second, separate candidate to link.
    evaluation = Finance::RecurringMatcher.new(@user).evaluate(r2, due)
    assert_equal :none, evaluation.outcome, "the posted entry is already linked and excluded from the candidate pool"
    assert_equal 1, @user.finance_transactions.where(recurring_rule_id: r2.id, recurring_on: due).count
    assert_equal posted_tx.id, @user.finance_transactions.where(recurring_rule_id: r2.id, recurring_on: due).sole.id
  end

  test "auto_record rules are never touched by the matcher and keep posting unconditionally" do
    r = rule(recording_method: "auto_record")
    due = @user.finance_today
    pre_existing = transaction("-60.00", due) # a real transaction exists, but auto_record does not look for it
    result = Finance::RecurringPoster.call(user: @user, today: due, rules: [r])
    assert_equal 1, result[:posted]
    assert_equal 2, @user.finance_transactions.where(booked_on: due).count, "auto_record posts its own entry regardless of what else exists"
    assert_nil pre_existing.reload.recurring_rule_id, "the matcher never ran, so the pre-existing transaction was never linked"
  end

  test "a variable-amount rule matches a transaction outside the fixed tolerance but inside its estimated range" do
    r = rule(amount_kind: "variable", amount: "60.00", estimated_min: "70.00", estimated_max: "110.00")
    transaction("-95.00", @user.finance_today)
    evaluation = Finance::RecurringMatcher.new(@user).evaluate(r, @user.finance_today)
    assert_equal :linked, evaluation.outcome
  end

  test "two similarly plausible candidates are left pending, not auto-linked, and never duplicated by the fallback post" do
    r = rule
    transaction("-60.00", @user.finance_today)
    transaction("-60.50", @user.finance_today + 1)
    evaluation = Finance::RecurringMatcher.new(@user).evaluate(r, @user.finance_today)
    assert_equal :pending, evaluation.outcome
    assert_equal 2, evaluation.candidates.size

    result = Finance::RecurringPoster.call(user: @user, today: @user.finance_today, rules: [r])
    assert_equal 0, result[:posted]
    assert_equal 0, @user.finance_transactions.where(recurring_rule_id: r.id).count
    assert_nil r.reload.next_on.then { |n| (n == r.start_on) ? nil : n }, "next_on does not advance past a pending occurrence"
  end

  test "a lone candidate below the confidence floor is pending, not linked" do
    r = rule(amount: "60.00")
    transaction("-61.20", @user.finance_today + 4) # within the 2% tolerance on amount alone, but far on date
    evaluation = Finance::RecurringMatcher.new(@user).evaluate(r, @user.finance_today)
    assert_equal :pending, evaluation.outcome
  end

  test "no candidate at all falls through to posting normally, exactly like auto_record" do
    r = rule
    result = Finance::RecurringPoster.call(user: @user, today: @user.finance_today, rules: [r])
    assert_equal 1, result[:posted]
    assert @user.finance_transactions.where(recurring_rule_id: r.id, recurring_on: @user.finance_today).exists?
  end

  test "a pending match surfaces as a suggestion, and dismissing it hides it on the next call" do
    r = rule
    transaction("-60.00", @user.finance_today)
    transaction("-60.50", @user.finance_today + 1)
    suggestions = Finance::RecurringMatcher.new(@user).suggestions
    suggestion = suggestions.find { |s| s.rule_id == r.id }
    refute_nil suggestion
    assert_equal 1, suggestion.alternative_count

    profile = Finance::Profile.find_by!(user: @user)
    Finance::AssistantFeedback.apply(profile, "recurring:#{suggestion.dismiss_key}", {"status" => "dismissed"})
    assert_nil Finance::RecurringMatcher.new(@user).suggestions.find { |s| s.rule_id == r.id }
  end

  test "linking is reversible: unlink! clears recurring_rule_id/recurring_on and is audited" do
    r = rule
    t = transaction("-60.00", @user.finance_today)
    Finance::RecurringMatcher.new(@user).link!(r, @user.finance_today, t)
    assert_equal r.id, t.reload.recurring_rule_id
    Finance::RecurringMatcher.new(@user).unlink!(t)
    assert_nil t.reload.recurring_rule_id
    assert_nil t.recurring_on
    assert_equal 2, Finance::AuditEvent.where(user_id: @user.id, subject_id: r.id.to_s).count
  end

  test "a transfer rule is never matched (excluded outright, like forecast and summary already exclude it)" do
    r = rule(kind: "transfer")
    evaluation = Finance::RecurringMatcher.new(@user).evaluate(r, @user.finance_today)
    assert_equal :none, evaluation.outcome
  end
end
