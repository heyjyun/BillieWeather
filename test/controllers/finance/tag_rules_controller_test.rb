require "test_helper"

class Finance::TagRulesControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @tag = Finance::Tag.create!(user: @user, name: "Study")
  end

  test "index lists this person's rules" do
    sign_in @user
    rule = Finance::TagRule.create!(user: @user, tag: @tag, merchant_key: "starbucks")
    get finance_tag_rules_path
    assert_response :success
    row = response.parsed_body["tag_rules"].find { |r| r["id"] == rule.id.to_s }
    assert_equal "starbucks", row["merchant_key"]
    assert_equal "Study", row["tag_name"]
  end

  test "create makes a new rule and sweeps already-booked matching transactions" do
    sign_in @user
    entry = Finance::Transaction.create!(user: @user, booked_on: "2026-12-05", description: "Starbucks", original_description: "Starbucks",
      amount: "-6.50", category: "Uncategorized", entry_origin: "manual")
    assert_difference "Finance::TagRule.count", 1 do
      post finance_tag_rules_path, params: {tag_rule: {tag_id: @tag.id, merchant_key: "Starbucks"}}
    end
    assert_response :created
    assert_equal 1, response.parsed_body["applied"]
    assert response.parsed_body["rule_batch_id"]
    assert Finance::TransactionTag.exists?(tag_id: @tag.id, transaction_id: entry.id)
  end

  test "create refuses a rule with no condition" do
    sign_in @user
    assert_no_difference "Finance::TagRule.count" do
      post finance_tag_rules_path, params: {tag_rule: {tag_id: @tag.id}}
    end
    assert_response :unprocessable_entity
  end

  test "update can pause a rule" do
    sign_in @user
    rule = Finance::TagRule.create!(user: @user, tag: @tag, merchant_key: "starbucks")
    patch finance_tag_rule_path(rule), params: {tag_rule: {active: false}}
    assert_response :success
    assert_equal false, rule.reload.active
  end

  test "destroy removes the rule" do
    sign_in @user
    rule = Finance::TagRule.create!(user: @user, tag: @tag, merchant_key: "starbucks")
    delete finance_tag_rule_path(rule)
    assert_response :success
    refute Finance::TagRule.exists?(rule.id)
  end

  test "another person's rule cannot be updated" do
    sign_in @user
    other = create(:onboarded_user)
    other_tag = Finance::Tag.create!(user: other, name: "Not Yours")
    rule = Finance::TagRule.create!(user: other, tag: other_tag, merchant_key: "starbucks")
    patch finance_tag_rule_path(rule), params: {tag_rule: {active: false}}
    assert_response :not_found
  end

  test "another person's rule cannot be destroyed" do
    sign_in @user
    other = create(:onboarded_user)
    other_tag = Finance::Tag.create!(user: other, name: "Not Yours")
    rule = Finance::TagRule.create!(user: other, tag: other_tag, merchant_key: "starbucks")
    delete finance_tag_rule_path(rule)
    assert_response :not_found
    assert Finance::TagRule.exists?(rule.id)
  end
end
