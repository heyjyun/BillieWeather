require "test_helper"

class BillieCommandBatchAccountSelectionTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, email: "batch-#{SecureRandom.uuid}@example.test", usage_region: "US")
    @chase = account("Chase Checking", "7314")
    @bofa = account("BofA Checking", "6128")
  end

  test "each batch purchase previews its own amount and explicitly named card" do
    event = interpret("早餐8刀用尾号7314的卡，午饭15刀用尾号6128的卡")
    assert_equal "command.confirmation_required", event[:event]
    card = event[:payload]["cards"].sole
    assert_equal "transaction.batch_create", card["intent"]
    assert_equal [["8.00", @chase.id.to_s, false], ["15.00", @bofa.id.to_s, false]],
      card.fetch("items").pluck("amount", "account_id", "assumed_account")
    assert_empty @user.finance_transactions
  end

  test "conflicting first-item evidence requests that item's account despite a confirmed default" do
    chosen = account("Community Checking", "8877")
    BillieCommand::Preference.create!(user: @user, kind: "default_account", key: "expense", value: @chase.id.to_s,
      status: "confirmed", provenance: "explicit")
    event = interpret("早餐8刀用Chase尾号6128的卡，午饭15刀用BofA尾号6128的卡")
    assert_equal "command.clarification_required", event[:event]
    field = event[:payload][:fields].sole
    assert_equal "items.0.account", field.fetch("field")
    assert_equal [chosen, @chase, @bofa].map { |record| record.id.to_s }.sort, field.fetch("options").pluck("value").sort

    answer = gateway
    answer.clarify(event[:execution_id], {"items.0.account" => chosen.id.to_s})
    preview = answer.events.log.last
    assert_equal "command.confirmation_required", preview[:event]
    assert_equal [["8.00", chosen.id.to_s], ["15.00", @bofa.id.to_s]],
      preview[:payload]["cards"].sole.fetch("items").pluck("amount", "account_id")
    assert_empty @user.finance_transactions
  end

  test "both transfer legs retain their own suffix even when each bank has two accounts" do
    account("Chase Savings", "2200")
    account("BofA Savings", "3300")
    event = interpret("Transfer $25 from Chase ending in 7314 to BofA ending in 6128", locale: "en")
    assert_equal "command.confirmation_required", event[:event]
    assert_equal ["transfer.create", @chase.display_name, @bofa.display_name, "25.00"],
      event[:payload]["cards"].sole.values_at("intent", "from", "to", "amount")
    assert_empty @user.finance_transactions
  end

  test "a unique named destination still needs clarification when its explicit suffix conflicts" do
    event = interpret("Transfer $25 from Chase ending in 7314 to BofA ending in 7314", locale: "en")
    assert_equal "command.clarification_required", event[:event]
    field = event[:payload][:fields].sole
    assert_equal ["to_account", "account_missing"], field.values_at("field", "code")
    assert_includes field.fetch("options").pluck("value"), @bofa.id.to_s
    assert_empty @user.finance_transactions
  end

  test "English and Chinese amount-last transfers keep decimal amounts separate from the destination" do
    {"en" => "Transfer from Chase to BofA $25.75", "zh-CN" => "从Chase转到BofA 25.75美元"}.each do |locale, input|
      event = interpret(input, locale: locale)
      assert_equal "command.confirmation_required", event[:event], input
      assert_equal ["transfer.create", @chase.display_name, @bofa.display_name, "25.75", "USD"],
        event[:payload]["cards"].sole.values_at("intent", "from", "to", "amount", "currency"), input
    end
    assert_empty @user.finance_transactions
  end

  test "explicit CAD follows the amount in either word order and preserves transfer direction" do
    from = account("Maple Checking", "4111", currency: "CAD")
    to = account("Maple Savings", "5222", currency: "CAD")
    ["Transfer CAD 25.75 from Maple Checking to Maple Savings",
      "Transfer from Maple Checking to Maple Savings CAD 25.75",
      "Transfer from Maple Checking to Maple Savings 25.75 CAD"].each do |input|
      event = interpret(input, locale: "en")
      assert_equal "command.confirmation_required", event[:event], input
      assert_equal [from.display_name, to.display_name, "25.75", "CAD"],
        event[:payload]["cards"].sole.values_at("from", "to", "amount", "currency"), input
    end
    event = interpret("Transfer CAD 25.75 from Chase to BofA", locale: "en")
    assert_equal "command.clarification_required", event[:event]
    assert_empty @user.finance_transactions
  end

  test "registered Swiss francs never silently become dollars on an incompatible transfer" do
    from = account("Alpine Checking", "8331", currency: "CHF")
    to = account("Alpine Savings", "8332", currency: "CHF")
    ["Transfer CHF 25.75 from Alpine Checking to Alpine Savings", "Transfer from Alpine Checking to Alpine Savings 25.75 CHF"].each do |input|
      card = interpret(input, locale: "en").fetch(:payload).fetch("cards").sole
      assert_equal [from.display_name, to.display_name, "25.75", "CHF"], card.values_at("from", "to", "amount", "currency")
    end
    assert_equal "command.clarification_required", interpret("Transfer CHF 25.75 from Chase to BofA", locale: "en")[:event]
    assert_empty @user.finance_transactions
  end

  test "registered currency codes retain their quantity and ordinary lowercase words keep their meaning" do
    parser = BillieCommand::SystemOne::Extractor.new
    Finance::Fx::Registry::SELECTABLE.each do |code|
      ["#{code} 12", "12 #{code}"].each do |input|
        amount = parser.call(input).amount
        assert_equal [BigDecimal(12), code], [amount.value, amount.currency], input
      end
    end
    assert_nil parser.call("try 12").amount.currency
    assert_nil parser.call("spent 12 on a pen").amount.currency
    assert_equal BigDecimal(12_000), parser.call("12k").amount.value
    assert_equal BigDecimal(12_000), parser.call("12kUSD").amount.value
  end

  private

  def account(name, last4, currency: "USD")
    @user.finance_bank_accounts.create!(manual: true, name: name, last4: last4, account_type: "checking", currency: currency)
  end

  def gateway
    BillieCommand::Gateway.new(user: @user, urls: ->(name, **) { "/#{name}" },
      interpreter: ->(*) { flunk "expected local System One interpretation" })
  end

  def interpret(input, locale: "zh-CN")
    client = gateway
    client.interpret({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => input, "locale" => locale})
    client.events.log.last
  end
end
