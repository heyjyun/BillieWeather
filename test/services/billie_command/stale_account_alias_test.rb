require "test_helper"

class BillieCommandStaleAccountAliasTest < ActiveSupport::TestCase
  setup do
    @owner, @other = %w[owner other].map do |label|
      create(:onboarded_user, email: "#{label}-#{SecureRandom.uuid}@example.com", usage_region: "US")
    end
    @foreign = account(@other, "Orbit Checking")
  end

  test "a deleted account alias requires clarification even with a sole confirmed default" do
    original = account(@owner, "Former Checking")
    fallback = account(@owner, "Everyday Checking")
    preference("account_alias", "小蓝卡", original)
    preference("default_account", "expense", fallback)
    original.destroy!

    event = interpret("小蓝卡 午饭25刀", locale: "zh-CN")
    field = clarification(event, "account")
    assert_equal [fallback.id.to_s], field.fetch("options").pluck("value")
  end

  test "an archived transfer alias cannot silently bind to a live account with a matching name" do
    archived = account(@owner, "Former Checking")
    preference("account_alias", "orbit", archived)
    archived.update!(archived_at: Time.current)
    replacement = account(@owner, "Orbit Checking")
    destination = account(@owner, "Harbor Checking")

    field = clarification(interpret("Transfer $25 from Orbit to Harbor"), "from_account")
    options = field.fetch("options").pluck("value")
    assert_includes options, replacement.id.to_s
    assert_empty options - [replacement.id.to_s, destination.id.to_s]
    refute_includes options, archived.id.to_s
  end

  test "a live confirmed alias on either transfer leg resolves to its owner's bound account" do
    source = account(@owner, "Community Checking")
    destination = account(@owner, "Harbor Checking")
    preference("account_alias", "orbit", source)
    preference("account_alias", "reserve", destination)
    BillieCommand::Preference.create!(user: @other, kind: "account_alias", key: "orbit", value: @foreign.id.to_s,
      status: "confirmed", provenance: "explicit")
    event = interpret("Transfer $25 from Orbit to Reserve")
    assert_equal "command.confirmation_required", event[:event]
    assert_equal ["transfer.create", source.display_name, destination.display_name, "25.00"],
      event[:payload].fetch("cards").sole.values_at("intent", "from", "to", "amount")
  end

  test "a balance request naming an unavailable alias asks for an account before aggregating" do
    original = account(@owner, "Former Checking")
    preference("account_alias", "orbit", original)
    original.update!(archived_at: Time.current)
    live = account(@owner, "Everyday Checking")

    field = clarification(interpret("What is my Orbit balance?"), "account")
    assert_equal [live.id.to_s], field.fetch("options").pluck("value")
  end

  test "a symbol-only transfer alias binds only where its literal symbol occurs" do
    source = account(@owner, "Community Checking")
    destination = account(@owner, "Harbor Checking")
    symbol_account = account(@owner, "Night Checking")
    preference("account_alias", "💳", symbol_account)

    {"Community" => source, "💳" => symbol_account}.each do |mention, expected|
      event = interpret("Transfer $25 from #{mention} to Harbor")
      assert_equal "command.confirmation_required", event[:event], mention
      assert_equal [expected.display_name, destination.display_name],
        event[:payload].fetch("cards").sole.values_at("from", "to"), mention
    end
  end

  private

  def account(user, name)
    user.finance_bank_accounts.create!(manual: true, name: name, account_type: "checking", currency: "USD")
  end

  def preference(kind, key, account)
    BillieCommand::Preference.create!(user: @owner, kind: kind, key: key, value: account.id.to_s, status: "confirmed", provenance: "explicit")
  end

  def interpret(input, locale: "en")
    gateway = BillieCommand::Gateway.new(user: @owner, urls: ->(name, **) { "/#{name}" },
      interpreter: ->(*) { flunk "expected local interpretation" })
    gateway.interpret({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => input, "locale" => locale})
    assert_empty @owner.finance_transactions
    assert_empty @other.finance_transactions
    gateway.events.log.last
  end

  def clarification(event, name)
    assert_equal "command.clarification_required", event[:event]
    field = event[:payload][:fields].sole
    assert_equal name, field.fetch("field")
    refute_includes field.fetch("options").pluck("value"), @foreign.id.to_s
    field
  end
end
