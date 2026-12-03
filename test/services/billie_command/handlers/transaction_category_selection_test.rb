require "test_helper"

class TransactionCategorySelectionTest < ActiveSupport::TestCase
  Step = Data.define(:params)

  test "single and batch expenses ask about collisions before applying merchant preferences" do
    user = create(:onboarded_user)
    account = user.finance_bank_accounts.create!(manual: true, name: "Cash", account_type: "checking", currency: "USD")
    names = ["Project materials", "Project meals", "General costs"]
    names.each { |name| Finance::Category.create_for!(user, name: name, kind: "expense") }
    BillieCommand::Preference.create!(user: user, kind: "merchant_category", key: "supplier", value: names.last,
      status: "confirmed", provenance: "explicit")
    context = BillieCommand::ContextBuilder.new(user).build(locale: "en")
    dependencies = {user: user, context: context, resolver: BillieCommand::Execution::EntityResolver.new(user, context), urls: nil}
    single = BillieCommand::Handlers::TransactionCreate.new(**dependencies)
    batch = BillieCommand::Handlers::TransactionBatchCreate.new(**dependencies)
    item = {"merchant" => "Supplier", "account" => account.id.to_s, "amount" => 10.to_d}
    ambiguous = item.merge("category_hint" => "Project")
    [[single, ambiguous, "category_hint"], [batch, {"items" => [ambiguous]}, "items.0.category_hint"],
      [batch, {"items" => [item, ambiguous]}, "items.1.category_hint"]].each do |handler, params, field|
      outcome = handler.prepare(Step.new(params))
      assert_empty outcome.operations
      question = outcome.clarifications.sole
      assert_equal field, question[:field]
      assert_equal names.first(2).sort, question[:options].pluck(:value).sort
    end
    assert_equal names.first, single.prepare(Step.new(item.merge("category_hint" => names.first))).card[:category]
    assert_equal names.last, single.prepare(Step.new(item)).card[:category]
  end
end
