require "test_helper"

class Finance::TagRuleTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @tag = Finance::Tag.create!(user: @user, name: "Study")
  end

  def build_rule(**attrs)
    Finance::TagRule.new({user: @user, tag: @tag}.merge(attrs))
  end

  test "requires at least one condition" do
    rule = build_rule
    refute rule.valid?
    assert_includes rule.errors[:base], "must specify at least one of merchant, category, account, or project"
  end

  test "a merchant_key-only condition is valid" do
    rule = build_rule(merchant_key: "starbucks")
    assert rule.valid?, rule.errors.full_messages.inspect
    assert rule.save
  end

  test "refuses a category the person does not have" do
    rule = build_rule(category: "Not A Real Category")
    refute rule.valid?
    assert rule.errors[:category].any?
  end

  test "refuses Uncategorized as a condition" do
    rule = build_rule(category: Finance::Transaction::UNCATEGORIZED)
    refute rule.valid?
  end

  test "accepts a real category as a condition" do
    category = Finance::Category.create_for!(@user, name: "Pets", kind: "expense")
    rule = build_rule(category: category.name)
    assert rule.valid?, rule.errors.full_messages.inspect
  end

  test "refuses a bank account belonging to someone else" do
    other = create(:onboarded_user)
    account = Finance::BankAccount.create!(user: other, manual: true, name: "Other's", account_type: "checking", currency: "USD")
    rule = build_rule(bank_account_id: account.id)
    refute rule.valid?
    assert rule.errors[:bank_account].any?
  end

  test "refuses a project belonging to someone else" do
    other = create(:onboarded_user)
    project = Finance::Project.create!(user: other, name: "Not Mine")
    rule = build_rule(project_id: project.id)
    refute rule.valid?
    assert rule.errors[:project].any?
  end

  test "refuses a duplicate condition for the same tag" do
    build_rule(merchant_key: "starbucks").save!
    dup = build_rule(merchant_key: "starbucks")
    refute dup.valid?
    assert_includes dup.errors[:base], "an identical rule already exists"
  end

  test "the same merchant_key under a different tag is not a duplicate" do
    build_rule(merchant_key: "starbucks").save!
    other_tag = Finance::Tag.create!(user: @user, name: "Coffee")
    rule = build_rule(tag: other_tag, merchant_key: "starbucks")
    assert rule.valid?, rule.errors.full_messages.inspect
  end

  test "#matches? checks every present condition" do
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    rule = build_rule(merchant_key: "starbucks", bank_account_id: account.id)
    matching = Finance::Transaction.create!(user: @user, bank_account: account, booked_on: "2026-12-05", description: "Starbucks",
      original_description: "Starbucks", amount: "-6.50", category: "Uncategorized", entry_origin: "manual")
    wrong_account = Finance::Transaction.create!(user: @user, booked_on: "2026-12-05", description: "Starbucks",
      original_description: "Starbucks", amount: "-6.50", category: "Uncategorized", entry_origin: "manual")
    wrong_merchant = Finance::Transaction.create!(user: @user, bank_account: account, booked_on: "2026-12-05", description: "Whole Foods",
      original_description: "Whole Foods", amount: "-12.00", category: "Uncategorized", entry_origin: "manual")
    assert rule.matches?(matching)
    refute rule.matches?(wrong_account)
    refute rule.matches?(wrong_merchant)
  end
end
