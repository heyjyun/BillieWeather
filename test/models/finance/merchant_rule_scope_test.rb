require "test_helper"

# PWA-100: the correction scope must be read with the account the line belongs to, as the categorizer
# reads it; otherwise a card payment on a credit card is remembered as a merchant rule that then
# outranks transfer recognition for every later payment. Synthetic data.
class Finance::MerchantRuleScopeTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
  end

  test "a card payment line on a credit card is line-only" do
    assert Finance::MerchantRule.line_only?("AUTOPAY PAYMENT", 500, account_type: "credit_card")
  end

  test "correcting a card payment on a credit card saves no merchant rule" do
    assert_no_difference -> { @user.finance_merchant_rules.count } do
      result = Finance::MerchantRule.remember!(user: @user, description: "AUTOPAY PAYMENT", amount: 500, category: "Shopping",
        account_type: "credit_card")
      assert_nil result
    end
    assert_nil Finance::MerchantRule.preview(user: @user, description: "AUTOPAY PAYMENT", amount: 500, account_type: "credit_card")
  end

  test "an ordinary merchant on a credit card is still remembered" do
    refute Finance::MerchantRule.line_only?("Zorblax Atelier", -9, account_type: "credit_card")
    assert_difference -> { @user.finance_merchant_rules.count }, 1 do
      Finance::MerchantRule.remember!(user: @user, description: "Zorblax Atelier", amount: -9, category: "Shopping",
        account_type: "credit_card")
    end
  end
end
