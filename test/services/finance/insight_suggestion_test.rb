require "test_helper"

# Finance::InsightSuggestion (AI Insight 2.0 §7): a deterministic, cached "suggested next step"
# question for Ask Billie's placeholder — never an independent AI call, never fabricated when the
# underlying signal isn't genuinely present in the snapshot.
class Finance::InsightSuggestionTest < ActiveSupport::TestCase
  setup do
    Rails.cache.clear
    @user = create(:onboarded_user)
    @cash = Finance::BankAccount.create!(user: @user, identity_key: "e" * 64, bank_name: "Synthetic Bank", name: "Wallet", currency: "USD", last4: "9876", kind: "cash")
  end

  test "a brand-new account with no transactions gets no suggestion" do
    assert_nil Finance::InsightSuggestion.for(@user)
  end

  test "three or more uncategorized transactions take priority" do
    spend(-10, category: "Uncategorized")
    spend(-20, category: "Uncategorized")
    spend(-30, category: "Uncategorized")
    text = Finance::InsightSuggestion.for(@user)
    assert_match "3", text
    assert_match "uncategorized", text
  end

  test "spending that exceeds income is surfaced once categorization is not the issue" do
    spend(-500, category: "Housing")
    spend(100, category: "Salary", kind: "income")
    text = Finance::InsightSuggestion.for(@user)
    assert_match "spending", text.downcase
  end

  test "the largest real expense category is surfaced when cash flow is healthy" do
    spend(1000, category: "Salary", kind: "income")
    spend(-50, category: "Food & dining")
    spend(-20, category: "Transport")
    text = Finance::InsightSuggestion.for(@user)
    assert_match "Food & dining", text
  end

  test "a getting-started nudge is the fallback once there is activity but no sharper signal" do
    spend(100, category: "Salary", kind: "income")
    text = Finance::InsightSuggestion.for(@user)
    refute_nil text
  end

  test "the result is cached until the underlying signal changes" do
    spend(-10, category: "Uncategorized")
    spend(-20, category: "Uncategorized")
    spend(-30, category: "Uncategorized")
    first = Finance::InsightSuggestion.for(@user)
    assert_match "3", first
    spend(-40, category: "Uncategorized")
    second = Finance::InsightSuggestion.for(@user)
    assert_match "4", second
  end

  test "the suggestion renders in the user's own locale" do
    @user.update!(locale: "es")
    spend(-10, category: "Uncategorized")
    spend(-20, category: "Uncategorized")
    spend(-30, category: "Uncategorized")
    text = Finance::InsightSuggestion.for(@user)
    assert_equal I18n.with_locale(:es) { I18n.t("billie.ask_billie_global.next_step.uncategorized_transactions", count: 3) }, text
  end

  def spend(amount, category:, kind: nil)
    Finance::Transaction.create!(user: @user, bank_account: @cash, entry_origin: "manual",
      kind: kind || (amount.to_d.negative? ? "expense" : "income"), amount: amount, booked_on: @user.finance_today,
      description: "Synthetic", category: category, category_source: "user")
  end
end
