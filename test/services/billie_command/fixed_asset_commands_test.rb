require "test_helper"

# Fixed Assets / Financing Engine commands through the whole Billie Command pipeline: registry, System 1 routing,
# validation, preview, one-time confirmation token, execution in one transaction, audit and undo. No AI provider is
# called anywhere in this file (System 2 raises if reached).
class BillieCommandFixedAssetCommandsTest < ActiveSupport::TestCase
  URLS = ->(name, **params) { "/#{name}?#{params.to_query}" }
  NO_AI = ->(_u, _c) { raise "System 2 must not be called" }

  setup do
    travel_to Time.zone.local(2026, 12, 1, 12)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @mortgage = @user.finance_bank_accounts.create!(manual: true, name: "Home mortgage", account_type: "loan", currency: "USD", opening_balance: -250_000)
  end

  teardown { travel_back }

  def gateway = BillieCommand::Gateway.new(user: @user, urls: URLS, interpreter: NO_AI)

  def interpret(text, locale: "zh-CN")
    g = gateway
    g.interpret({"request_id" => SecureRandom.uuid, "schema_version" => "1.0", "input" => text, "locale" => locale, "client" => "web", "context" => {"current_page" => "fixed_assets"}})
    g.events.log.last
  end

  def confirm(event, acknowledged: false)
    c = BillieCommand::Gateway.new(user: @user, urls: URLS)
    c.confirm(event[:execution_id], event[:payload]["token"], acknowledged: acknowledged)
    c.events.log.last
  end

  test "all Fixed Assets commands are registered, in the generated capabilities and offered to System 2 for asset words" do
    ids = BillieCommand::FixedAssetCommands::COMMANDS.map(&:id)
    ids.each { |id| assert BillieCommand::Registry.known?(id), id }
    selected, = BillieCommand::SystemTwo::ToolSelector.select("我的车折旧了多少", BillieCommand::Registry.available_for(@user))
    assert_includes selected.map(&:id), "fixed_asset.depreciation.query"
    assert BillieCommand::Intelligence::Capabilities.fresh?, "run bin/rails billie_command:capabilities"
  end

  test "System 1: '添加一套价值50万美元的房产' is previewed as fixed_asset.create, confirmed, audited and undone" do
    event = interpret("添加一套价值50万美元的房产")
    assert_equal "command.confirmation_required", event[:event], event.inspect
    card = event[:payload]["cards"].first
    assert_equal "change", card["type"] || card[:type]
    done = confirm(event)
    assert_equal "command.completed", done[:event], done.inspect
    asset = Finance::FixedAsset.find_by!(user_id: @user.id)
    assert_equal "real_estate", asset.category
    assert_equal 500_000, asset.latest_valuation.amount.to_i
    assert_equal "unspecified", asset.financing_status
    assert Finance::AuditEvent.where(user: @user, subject_type: "FixedAsset", action: "create").exists?

    u = BillieCommand::Gateway.new(user: @user, urls: URLS)
    u.undo(done[:payload][:undo][:token])
    assert_equal "command.undone", u.events.log.last[:event]
    refute Finance::FixedAsset.exists?(asset.id)
  end

  test "System 1: depreciation questions are answered from the Accounting Engine without AI" do
    Finance::FixedAsset.create!(user: @user, name: "Ring", category: "precious_metals", currency: "USD")
    event = interpret("show depreciation", locale: "en")
    assert_equal "command.completed", event[:event], event.inspect
  end

  test "an expense sentence is still an expense (asset words are excluded only where they belong)" do
    interpret("午饭25刀")
    assert_equal ["transaction.create"], BillieCommand::CommandRequest.where(user: @user).order(:created_at).last.intents
  end

  test "a disposal needs explicit acknowledgement (high risk) and never settles the loan" do
    asset = Finance::FixedAsset.create!(user: @user, name: "Lake house", category: "real_estate", currency: "USD", purchase_price: 300_000, acquired_on: Date.new(2020, 1, 1))
    Finance::FixedAssets::FinancingChoice.new(user: @user, asset: asset, today: Date.current).apply!(choice: "link_existing", loan_account_id: @mortgage.id)
    g = gateway
    g.propose([{"intent" => "fixed_asset.dispose", "parameters" => {"asset" => "Lake house", "proceeds" => "450000", "costs" => "20000"}}], label: "dispose", current_page: "fixed_assets")
    event = g.events.log.last
    assert_equal "command.confirmation_required", event[:event], event.inspect
    refused = confirm(event)
    refute asset.reload.disposed?, refused.inspect
    done = confirm(event, acknowledged: true)
    assert_equal "command.completed", done[:event], done.inspect
    assert asset.reload.disposed?
    assert_equal [@mortgage.id], asset.liability_links.map(&:bank_account_id)
  end

  test "a financing simulation runs as a read and changes nothing" do
    g = gateway
    g.propose([{"intent" => "financing.simulate", "parameters" => {"principal" => "40000", "annual_rate" => "5", "term_months" => "60"}}], label: "simulate", current_page: "fixed_assets")
    event = g.events.log.last
    assert_equal "command.completed", event[:event], event.inspect
    assert_equal 0, Finance::FinancingScenario.where(user_id: @user.id).count
    assert_equal 0, Finance::LoanTerms.where(user_id: @user.id).count
  end
end
