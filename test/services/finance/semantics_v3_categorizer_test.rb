require "test_helper"

# The Rails side of fixtures/semantics-v3-cases.json (finance-core runs the same cases) and the flag-off guarantee:
# with every V3 flag off the categorizer answers exactly as before (ADR-009).
class SemanticsV3CategorizerTest < ActiveSupport::TestCase
  CASES = JSON.parse(Rails.root.join("packages/finance-core/fixtures/semantics-v3-cases.json").read).fetch("cases")
  ALL_OFF = Finance::SemanticsV3::FLAGS.keys.to_h { |name| [name, false] }.freeze

  setup { @user = create(:onboarded_user) }

  CASES.each do |c|
    test c["name"] do
      flags = ALL_OFF.merge(c["flags"].to_h { |name| [name, true] })
      context = c["context"] && Finance::AccountContext.new(account_type: c["context"]["account_type"], account_subtype: c["context"]["account_subtype"])
      categorizer = Finance::Categorizer.new(user: @user, semantics_v3: flags)
      amount = BigDecimal(c["amount"])
      assert_key_equal c["key"], categorizer.category_key(c["description"], amount, account_type: c["account_type"], account_context: context)
      tree = Finance::CategoryTree.new(@user)
      expected = c["key"] ? tree.name_for_key(c["key"]) : Finance::Transaction::UNCATEGORIZED
      assert_equal expected, categorizer.categorize(c["description"], amount, account_type: c["account_type"], account_context: context)
      assert_equal c["observations"], categorizer.semantic_observations.map { |o| o["reason"] }
    end
  end

  test "flag-off equivalence over the categorizer fixture, the precedence fixture and the engine cases" do
    lines = JSON.parse(Rails.root.join("packages/finance-core/fixtures/categorize-cases.json").read).map { |c| [c["description"], BigDecimal(c["amount"]), nil] }
    lines += JSON.parse(Rails.root.join("packages/finance-core/fixtures/classification-precedence-cases.json").read).fetch("cases").map { |c| [c["description"], BigDecimal(c["amount"].to_s), nil] }
    lines += JSON.parse(Rails.root.join("packages/finance-core/fixtures/nlp/engine-cases.json").read).fetch("cases").map { |c| [c["in"]["description"], BigDecimal(c["in"]["amountMinor"]) / 100, c["in"]["accountType"]] }
    plain = Finance::Categorizer.new(user: @user)
    off = Finance::Categorizer.new(user: @user, semantics_v3: ALL_OFF)
    context = Finance::AccountContext.new(account_type: "loan", account_subtype: "mortgage")
    assert_operator lines.size, :>, 1400
    lines.each do |description, amount, type|
      assert_key_equal plain.category_key(description, amount, account_type: type), off.category_key(description, amount, account_type: type, account_context: type && context), description
      assert_equal plain.categorize(description, amount, account_type: type), off.categorize(description, amount, account_type: type), description
      assert_empty off.semantic_observations
    end
  end

  test "the sweep leaves a p2p payment received in Uncategorized only with the flag on" do
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Chk", account_type: "checking")
    transaction = create_uncategorized(account, "ZELLE PAYMENT FROM JOHN SMITH", 50)
    assert_equal 1, Finance::Categorizer.recategorize_uncategorized!(user: @user, semantics_v3: ALL_OFF)
    assert_not_equal Finance::Transaction::UNCATEGORIZED, transaction.reload.category

    transaction.update_columns(category: Finance::Transaction::UNCATEGORIZED)
    assert_equal 0, Finance::Categorizer.recategorize_uncategorized!(user: @user, semantics_v3: ALL_OFF.merge("semv3_p2p_inflow_review" => true))
    assert_equal Finance::Transaction::UNCATEGORIZED, transaction.reload.category
  end

  private

  def assert_key_equal(expected, actual, message = nil) = expected.nil? ? assert_nil(actual, message) : assert_equal(expected, actual, message)

  def create_uncategorized(account, description, amount)
    Finance::Transaction.create!(user: @user, bank_account: account, entry_origin: "manual", kind: "income", booked_on: Date.current,
      original_description: description, description: description, amount: amount)
  end
end
