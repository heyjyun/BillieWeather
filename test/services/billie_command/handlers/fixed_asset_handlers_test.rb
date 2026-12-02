require "test_helper"

# Billie Command handlers for Fixed Assets and the Financing Engine (BillieCommand::FixedAssetCommands). Exercised
# directly with the real command definitions, a real Context/EntityResolver and typed parameters as the Validator
# produces them (BigDecimal, Date, Integer), so they run whether or not the registry splice has landed.
class FixedAssetHandlersTest < ActiveSupport::TestCase
  include BillieCommand
  include BillieCommand::Handlers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @context = ContextBuilder.new(@user).build(locale: "en")
    @resolver = Execution::EntityResolver.new(@user, @context)
    @urls = ->(name, **params) { "/#{name}?#{params.to_query}" }
  end

  def handler(klass) = klass.new(user: @user, context: @context, resolver: @resolver, urls: @urls)

  def step(id, params)
    command = FixedAssetCommands::COMMANDS.find { |c| c.id == id } || raise("unknown #{id}")
    Execution::Validator::Step.new(command: command, params: params, issues: [], ambiguities: [])
  end

  def asset!(name = "Lake house", **attrs)
    Finance::FixedAsset.create!({user: @user, name: name, category: "real_estate", currency: "USD", purchase_price: 300_000, acquired_on: Date.new(2020, 1, 1)}.merge(attrs))
  end

  def loan!(name = "Chase Mortgage", balance: 200_000)
    Finance::BankAccount.create!(user_id: @user.id, manual: true, account_type: "loan", account_subtype: "mortgage", name: name, custom_name: name,
      currency: "USD", opening_balance: -balance, opening_balance_on: Date.current - 30, include_in_net_worth: true)
  end

  test "every command is well formed and points at an existing handler" do
    ids = FixedAssetCommands::COMMANDS.map(&:id)
    assert_equal ids.uniq, ids
    FixedAssetCommands::COMMANDS.each do |command|
      assert Handlers.const_get(command.handler, false), command.handler
      assert_equal "fixed_assets", command.module_id
      assert(command.read? ? Handlers.const_get(command.handler).method_defined?(:run) : Handlers.const_get(command.handler).method_defined?(:undo))
    end
    assert_equal "high", FixedAssetCommands::COMMANDS.find { |c| c.id == "fixed_asset.dispose" }.risk
    assert FixedAssetCommands::COMMANDS.find { |c| c.id == "financing.simulate" }.read?, "simulations never write"
  end

  test "fixed_asset.create from a sentence: name and type derived, debt unknown (not zero), undo removes it" do
    outcome = handler(FixedAssetCreate).prepare(step("fixed_asset.create", {"description" => "I bought a Tesla Model 3", "amount" => BigDecimal("42000")}))
    assert outcome.card, outcome.clarifications.inspect
    assert_equal "Tesla Model 3", outcome.card[:label]
    saved = handler(FixedAssetCreate).execute(outcome)
    asset = Finance::FixedAsset.find_by!(user_id: @user.id, name: "Tesla Model 3")
    assert_equal "vehicle", asset.category
    assert_equal 42_000, asset.purchase_price.to_i
    assert_equal "unspecified", asset.financing_status
    assert_empty asset.valuations, "a purchase price is not a market value"
    metrics = Finance::FixedAssets::Portfolio.for(@user).metrics_for(asset)
    assert_nil metrics[:liabilities], "Add later is unknown debt, never 0"
    assert Finance::AuditEvent.where(user: @user, action: "create", subject_type: "FixedAsset", subject_id: asset.id.to_s).exists?

    handler(FixedAssetCreate).undo(saved.undo)
    assert_nil Finance::FixedAsset.find_by(id: asset.id)
  end

  test "fixed_asset.create with a stated current value records a confirmed valuation; Chinese sentence gives a name" do
    outcome = handler(FixedAssetCreate).prepare(step("fixed_asset.create", {"description" => "添加一套价值的房产", "amount" => BigDecimal("500000"), "amount_role" => "current_value"}))
    assert_equal "房产", outcome.card[:label]
    handler(FixedAssetCreate).execute(outcome)
    asset = Finance::FixedAsset.find_by!(user_id: @user.id, name: "房产")
    assert_equal 500_000, asset.latest_valuation.amount.to_i
    assert_nil asset.purchase_price
  end

  test "fixed_asset.create without any name asks for it" do
    outcome = handler(FixedAssetCreate).prepare(step("fixed_asset.create", {"amount" => BigDecimal("100")}))
    assert outcome.clarify?
    assert_equal "name", outcome.clarifications.first[:field]
  end

  test "undo of a created asset is refused once the person changed it" do
    saved = handler(FixedAssetCreate).execute(handler(FixedAssetCreate).prepare(step("fixed_asset.create", {"name" => "Boat"})))
    Finance::FixedAsset.find_by!(user_id: @user.id, name: "Boat").update!(note: "edited later")
    assert_raises(Handlers::Base::Conflict) { handler(FixedAssetCreate).undo(saved.undo) }
  end

  test "fixed_asset.update changes use and undo restores it" do
    asset = asset!
    outcome = handler(FixedAssetUpdate).prepare(step("fixed_asset.update", {"asset" => "lake", "new_asset_use" => "investment"}))
    assert outcome.card, outcome.clarifications.inspect
    saved = handler(FixedAssetUpdate).execute(outcome)
    assert_equal "investment", asset.reload.asset_use
    handler(FixedAssetUpdate).undo(saved.undo)
    assert_equal "unspecified", asset.reload.asset_use
  end

  test "an unknown or ambiguous asset is a clarification listing only the person's own assets" do
    asset!("Lake house")
    asset!("Lake cabin")
    other = create(:onboarded_user)
    Finance::FixedAsset.create!(user: other, name: "Lake villa", category: "real_estate", currency: "USD")
    outcome = handler(FixedAssetUpdate).prepare(step("fixed_asset.update", {"asset" => "lake", "new_name" => "X"}))
    assert outcome.clarify?
    labels = outcome.clarifications.first[:options].map { |o| o[:label] }
    assert_equal ["Lake cabin", "Lake house"], labels.sort
  end

  test "another person's asset id is never reachable" do
    other = create(:onboarded_user)
    theirs = Finance::FixedAsset.create!(user: other, name: "Their house", category: "real_estate", currency: "USD")
    outcome = handler(FixedAssetValuationRecord).prepare(step("fixed_asset.valuation.record", {"asset" => theirs.id.to_s, "amount" => BigDecimal("1")}))
    assert outcome.clarify?
  end

  test "fixed_asset.valuation.record keeps earlier values and undo removes only the new one" do
    asset = asset!
    asset.valuations.create!(user: @user, amount: 350_000, valued_on: Date.current - 400, source: "manual")
    outcome = handler(FixedAssetValuationRecord).prepare(step("fixed_asset.valuation.record", {"asset" => "Lake house", "amount" => BigDecimal("410000"), "source" => "appraisal"}))
    saved = handler(FixedAssetValuationRecord).execute(outcome)
    assert_equal 2, asset.valuations.reload.size
    assert_equal 410_000, asset.reload.latest_valuation.amount.to_i
    assert_equal "appraisal", asset.latest_valuation.source
    handler(FixedAssetValuationRecord).undo(saved.undo)
    assert_equal [350_000], asset.valuations.reload.map { |v| v.amount.to_i }
  end

  test "fixed_asset.valuation.estimate with no evidence is refused; nothing is invented" do
    asset = Finance::FixedAsset.create!(user: @user, name: "Painting", category: "precious_metals", currency: "USD")
    error = assert_raises(Handlers::Base::Refused) { handler(FixedAssetValuationEstimate).prepare(step("fixed_asset.valuation.estimate", {"asset" => "Painting"})) }
    assert_equal "fixed_asset_valuation_insufficient_evidence", error.code
    assert_empty asset.valuations
  end

  test "fixed_asset.loan.link links a loan account, counts it once, and undo unlinks" do
    asset = asset!
    loan = loan!
    outcome = handler(FixedAssetLoanLink).prepare(step("fixed_asset.loan.link", {"asset" => "Lake house", "account" => "Chase Mortgage"}))
    assert outcome.card, outcome.clarifications.inspect
    saved = handler(FixedAssetLoanLink).execute(outcome)
    assert_equal "financed", asset.reload.financing_status
    assert_equal [loan.id], asset.liability_links.map(&:bank_account_id)
    handler(FixedAssetLoanLink).undo(saved.undo)
    assert_empty asset.liability_links.reload
    assert_equal "unspecified", asset.reload.financing_status
  end

  test "fixed_asset.loan.link refuses a non-loan account" do
    asset!
    Finance::BankAccount.create!(user_id: @user.id, manual: true, account_type: "checking", name: "Everyday", custom_name: "Everyday", currency: "USD", opening_balance: 10, opening_balance_on: Date.current)
    outcome = handler(FixedAssetLoanLink).prepare(step("fixed_asset.loan.link", {"asset" => "Lake house", "account" => "Everyday"}))
    assert outcome.clarify?
    assert_equal "account_not_a_loan", outcome.clarifications.first[:code]
  end

  test "fixed_asset.dispose previews book gain/loss, keeps the loan open, and undo reinstates" do
    asset = asset!(accounting: {"method" => "non_depreciable"})
    loan = loan!
    Finance::FixedAssets::FinancingChoice.new(user: @user, asset: asset, today: Date.current).apply!(choice: "link_existing", loan_account_id: loan.id)
    outcome = handler(FixedAssetDispose).prepare(step("fixed_asset.dispose", {"asset" => "Lake house", "proceeds" => BigDecimal("450000"), "costs" => BigDecimal("20000")}))
    assert outcome.card[:destructive]
    labels = outcome.card[:changes].map { |row| row[:label] }
    assert_includes labels, I18n.t("billie.fixed_assets.command.fields.remaining_debt")
    saved = handler(FixedAssetDispose).execute(outcome)
    assert asset.reload.disposed?
    assert_equal 450_000, asset.disposal_price.to_i
    assert_equal [loan.id], asset.liability_links.map(&:bank_account_id), "a disposal never settles the loan"
    assert loan.reload.archived_at.nil?
    handler(FixedAssetDispose).undo(saved.undo)
    refute asset.reload.disposed?
  end

  test "fixed_asset.dispose as a sale without proceeds asks for them" do
    asset!
    outcome = handler(FixedAssetDispose).prepare(step("fixed_asset.dispose", {"asset" => "Lake house"}))
    assert_equal "proceeds", outcome.clarifications.first[:field]
  end

  test "fixed_asset.depreciation.query reports book figures and says 'not calculated' instead of 0" do
    asset!("Truck", category: "vehicle", purchase_price: 60_000, acquired_on: Date.current.beginning_of_year - 1.year,
      accounting: {"method" => "straight_line", "useful_life_months" => "60", "residual_value" => "0", "capitalized_cost" => "60000", "in_service_date" => (Date.current.beginning_of_year - 1.year).iso8601})
    Finance::FixedAsset.create!(user: @user, name: "Ring", category: "precious_metals", currency: "USD")
    card = handler(FixedAssetDepreciationQuery).run(step("fixed_asset.depreciation.query", {})).card
    truck = card[:items].find { |item| item[:label].start_with?("Truck") }
    ring = card[:items].find { |item| item[:label].start_with?("Ring") }
    assert truck[:amount], truck.inspect
    assert BigDecimal(truck[:amount]) < 60_000
    assert_nil ring[:amount]
    assert_includes ring[:sub], I18n.t("billie.fixed_assets.command.depreciation.not_calculated")
  end

  test "financing.simulate uses the shared Financing Engine and saves nothing" do
    before = [Finance::BankAccount.count, Finance::FinancingScenario.count, Finance::LoanTerms.count]
    card = handler(FinancingSimulate).run(step("financing.simulate", {"principal" => BigDecimal("300000"), "annual_rate" => BigDecimal("6.5"), "term_months" => 360})).card
    payment = card[:items].first[:amount]
    assert_equal "1896.20", payment
    expected = Finance::Financing::Payment.level(principal: "300000", annual_rate: "6.5", periods: 360, frequency: "monthly").value.payment
    assert_equal expected.to_s("F"), BigDecimal(payment).to_s("F")
    assert_equal before, [Finance::BankAccount.count, Finance::FinancingScenario.count, Finance::LoanTerms.count]
    assert_match %r{/app/financing}, card[:url]
  end

  test "the page Billie name helper strips command words and amounts" do
    assert_equal "Tesla Model 3", Finance::FixedAssets::Assistant.name_from("I bought a Tesla Model 3 for $42,000 last month")
    assert_equal "MacBook Pro", Finance::FixedAssets::Assistant.name_from("Add my MacBook Pro worth $2,000")
    assert_nil Finance::FixedAssets::Assistant.name_from("$500")
  end
end
