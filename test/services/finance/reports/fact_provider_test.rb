require "test_helper"

# Finance::Reports::FactProvider on a synthetic user (never Neon or real data). The records mirror
# packages/reporting/fixtures/parity/basic.json: a transfer, a credit card payment, a refund, a missing FX
# rate, multiple tags, an uncategorized and an excluded entry, an unknown balance and a credit limit. The parity
# tests compare the provider's facts with the fixture's facts semantics (totals per flow, categories, nulls).
class Finance::Reports::FactProviderTest < ActiveSupport::TestCase
  # Minitest 6 refuses assert_equal(nil, ...); the fixtures legitimately expect nil (open start, missing amount).
  def assert_value(expected, actual, message = nil)
    expected.nil? ? assert_nil(actual, message) : assert_equal(expected, actual, message)
  end

  FIXTURE = JSON.parse(File.read(Rails.root.join("packages/reporting/fixtures/parity/basic.json")))
  TODAY = Date.new(2026, 3, 15)

  setup do
    Rails.cache.clear
    @user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    # A USD-only reference sheet: any EUR amount has no rate and must stay unknown.
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1"}, provider: "Fixture",
      effective_on: Date.new(2025, 12, 1), fetched_at: "2025-12-01T00:00:00Z"), synchronized_at: Time.now.utc)
    opening = {opening_balance: 0, opening_balance_on: Date.new(2025, 12, 31), include_in_net_worth: true, manual: true}
    @checking = @user.finance_bank_accounts.create!(name: "Everyday Checking", custom_name: "Everyday Checking", account_type: "checking", currency: "USD", **opening, opening_balance: 10_000)
    @card = @user.finance_bank_accounts.create!(name: "Rewards Card", custom_name: "Rewards Card", account_type: "credit_card", currency: "USD", credit_limit: 5000, **opening)
    @savings = @user.finance_bank_accounts.create!(name: "Savings", custom_name: "Savings", account_type: "savings", currency: "USD", **opening)
    @euro = @user.finance_bank_accounts.create!(name: "Euro Account", custom_name: "Euro Account", account_type: "savings", currency: "EUR", **opening, opening_balance: 100)
    @project = Finance::Project.create!(user: @user, name: "Flat")
    @rule = @user.finance_recurring_rules.create!(name: "Rent", frequency: "monthly", interval: 1, start_on: Date.new(2026, 1, 28),
      template: {"kind" => "expense", "amount" => "150.00", "account_id" => @checking.id, "category" => "Housing"})
    ledger = Finance::Ledger.new(@user)
    add = ->(description, **attrs) { ledger.create(description: description, **attrs) }
    @rows = {}
    @rows["Salary"] = add.call("Salary", kind: "income", amount: "5000.00", account_id: @checking.id, booked_on: "2026-02-01", category: "Salary", merchant_name: "Acme Corp")
    groceries = @rows["Groceries"] = add.call("Groceries", kind: "expense", amount: "120.00", account_id: @card.id, booked_on: "2026-02-03", category: "Groceries", merchant_name: "Market", tag_names: "Home, Family")
    @rows["Groceries refund"] = add.call("Groceries refund", kind: "refund", amount: "20.00", account_id: @card.id, booked_on: "2026-02-10", category: "Groceries", merchant_name: "Market", tag_names: "Home", refund_of_id: groceries.id)
    @rows["To savings"] = add.call("To savings", kind: "transfer", amount: "1000.00", account_id: @checking.id, to_account_id: @savings.id, booked_on: "2026-02-12")
    @rows["Card payment"] = add.call("Card payment", kind: "transfer", amount: "300.00", account_id: @checking.id, to_account_id: @card.id, booked_on: "2026-02-15")
    @rows["Hotel (no EUR rate)"] = add.call("Hotel (no EUR rate)", kind: "expense", amount: "50.00", account_id: @euro.id, booked_on: "2026-02-20", category: "Travel", merchant_name: "Hotel")
    @rows["Dinner"] = add.call("Dinner", kind: "expense", amount: "80.00", account_id: @card.id, booked_on: "2026-02-25", category: "Restaurants", merchant_name: "Bistro", tag_names: "Family")
    @rows["Rent"] = add.call("Rent", kind: "expense", amount: "150.00", account_id: @checking.id, booked_on: "2026-02-28", category: "Housing", merchant_name: "Landlord", project_id: @project.id)
    @rows["Excluded"] = add.call("Excluded", kind: "expense", amount: "99.99", account_id: @checking.id, booked_on: "2026-02-05") # uncategorized, as fixture t9
    @rows["Unknown purchase"] = add.call("Unknown purchase", kind: "expense", amount: "30.00", account_id: @card.id, booked_on: "2026-02-06")
    add.call("Salary", kind: "income", amount: "4800.00", account_id: @checking.id, booked_on: "2026-01-02", category: "Salary", merchant_name: "Acme Corp")
    add.call("Groceries", kind: "expense", amount: "200.00", account_id: @card.id, booked_on: "2026-01-10", category: "Groceries", merchant_name: "Market")
    january_rent = add.call("Rent", kind: "expense", amount: "150.00", account_id: @checking.id, booked_on: "2026-01-28", category: "Housing", merchant_name: "Landlord", project_id: @project.id)
    @rows["Excluded"].update_columns(excluded: true)
    [@rows["Rent"], january_rent].each { |row| row.update_columns(recurring_rule_id: @rule.id) }
    @user.finance_budgets.create!(period: "month", category: "Food & dining", amount: 200, alert_percent: 90)
    @user.finance_budgets.create!(period: "month", category: "Housing", amount: 150, alert_percent: 90)
  end

  def facts(start_date: "2026-01-01", end_date: "2026-02-28", **options)
    Finance::Reports::FactProvider.new(user: @user, start_date: start_date, end_date: end_date, today: TODAY, generated_at: "2026-03-15T12:00:00Z", **options).to_h
  end

  def by_description(list) = list.group_by { |t| t[:description] }

  test "the document has the facts.ts shape and camelCase keys" do
    f = facts
    assert_equal "billie-report-facts/1", f[:schema]
    assert_equal "rails", f[:provider]
    assert_equal "USD", f[:currency]
    assert_equal 2, f[:exponent]
    assert_equal({start: "2026-01-01", end: "2026-02-28"}, f[:coverage])
    assert_equal %i[schema provider policyVersion currency exponent generatedAt coverage transactions balances accounts budgets recurring exchangeRates quality features].sort, f.keys.sort
    assert_equal %i[id date flow amount originalAmount originalCurrency category account merchant project tags recurring description workspace].sort, f[:transactions].first.keys.sort
    assert_equal %i[missingRates uncategorized truncated earliestData notes].sort, f[:quality].keys.sort
    assert_equal f[:transactions].map { |t| t[:date] }, f[:transactions].map { |t| t[:date] }.sort
  end

  test "classification, refunds, transfers, card payment, missing FX, tags and categories" do
    rows = by_description(facts[:transactions].select { |t| t[:date] >= "2026-02-01" })
    assert_equal ["income", 500_000, ["Income", "Salary"]], rows["Salary"].first.values_at(:flow, :amount, :category)
    groceries = rows["Groceries"].first
    assert_equal ["expense", 12_000, "Groceries"], [groceries[:flow], groceries[:amount], groceries[:category].last]
    assert_equal %w[Family Home], groceries[:tags].map { |t| t[:name] }
    assert_equal ["expense", -2000], rows["Groceries refund"].first.values_at(:flow, :amount)
    assert_equal [["transfer", 100_000]] * 2, rows["To savings"].map { |t| t.values_at(:flow, :amount) }
    assert_equal [["transfer", 30_000]] * 2, rows["Card payment"].map { |t| t.values_at(:flow, :amount) }
    hotel = rows["Hotel (no EUR rate)"].first
    assert_nil hotel[:amount], "a missing rate is unknown, never zero"
    assert_equal [-5000, "EUR"], hotel.values_at(:originalAmount, :originalCurrency)
    assert_equal "excluded", rows["Excluded"].first[:flow]
    assert_equal [], rows["Unknown purchase"].first[:category]
    rent = rows["Rent"].first
    assert rent[:recurring]
    assert_equal({id: @project.id.to_s, name: "Flat"}, rent[:project])
    assert_equal({id: @card.id.to_s, name: "Rewards Card", institution: nil}, rows["Dinner"].first[:account])
    quality = facts[:quality]
    assert_equal 1, quality[:missingRates]
    assert_equal 1, quality[:uncategorized]
    assert_equal false, quality[:truncated]
    assert_equal "2026-01-02", quality[:earliestData]
  end

  test "parity with the fixture: totals per flow, category leaves and nulls" do
    expected = FIXTURE.fetch("facts").fetch("transactions").select { |t| t["date"] >= "2026-02-01" }
    actual = facts[:transactions].select { |t| t[:date] >= "2026-02-01" }
    %w[income expense].each do |flow|
      assert_equal expected.select { |t| t["flow"] == flow && t["amount"] }.sum { |t| t["amount"] },
        actual.select { |t| t[:flow] == flow && t[:amount] }.sum { |t| t[:amount] }, flow
    end
    assert_equal FIXTURE.dig("expected", "flowTotals", "income"), actual.select { |t| t[:flow] == "income" && t[:amount] }.sum { |t| t[:amount] }
    assert_equal FIXTURE.dig("expected", "flowTotals", "expense"), actual.select { |t| t[:flow] == "expense" && t[:amount] }.sum { |t| t[:amount] }
    assert_equal FIXTURE.dig("expected", "flowTotals", "nullAmounts"), actual.count { |t| t[:amount].nil? }
    rails = by_description(actual)
    expected.each do |t|
      mine = rails.fetch(t["description"]).first
      assert_equal t["flow"], mine[:flow], t["description"]
      assert_equal t["amount"].nil?, mine[:amount].nil?, t["description"]
      assert_value t["amount"], mine[:amount], t["description"] unless t["flow"] == "excluded" || t["description"] == "Card payment"
      assert_equal [t["category"].last], [mine[:category].last], t["description"] unless t["flow"] == "transfer"
      assert_equal t["tags"].map { |tag| tag["name"] }.sort, mine[:tags].map { |tag| tag[:name] }.sort, t["description"]
      assert_value t["recurring"], mine[:recurring], t["description"]
      assert_equal [t["merchant"]], [mine[:merchant]], t["description"]
    end
    # Transfers and card payments are never income or spending.
    assert actual.select { |t| %w[To\ savings Card\ payment].include?(t[:description]) }.all? { |t| t[:flow] == "transfer" }
  end

  test "budget lines match the fixture budgets" do
    feb = facts[:budgets].select { |line| line[:periodStart] == "2026-02-01" }.to_h { |line| [line[:category].last, line.values_at(:budgeted, :actual)] }
    fixture = FIXTURE.dig("facts", "budgets").select { |line| line["periodStart"] == "2026-02-01" }.to_h { |line| [line["category"].last, line.values_at("budgeted", "actual")] }
    assert_equal fixture["Food"], feb["Food & dining"]
    assert_equal fixture["Housing"], feb["Housing"]
  end

  test "balances: liability is the amount owed, never the credit limit; unknown balances are missing" do
    accounts = facts[:accounts].index_by { |a| a[:id] }
    card = accounts.fetch(@card.id.to_s)
    # Jan 200 + 120 − 20 + 80 + 30 − 300 paid = 110 owed; the 5000 limit is never a liability.
    assert_equal ["liability", 11_000], card.values_at(:side, :balance)
    assert_nil accounts.fetch(@euro.id.to_s)[:balance]
    points = facts[:balances]
    assert_equal %w[2026-01-31 2026-02-28], points.map { |p| p[:on] }
    assert points.all? { |p| p[:missing] >= 1 }, "the EUR account cannot be valued"
    feb = points.last
    assert_equal feb[:assets] - feb[:liabilities], feb[:netWorth]
    assert_equal 11_000, feb[:liabilities]
  end

  test "recurring items are monthly equivalents" do
    rent = facts[:recurring].find { |item| item[:name] == "Rent" }
    assert_equal({name: "Rent", category: ["Housing"], cadence: "monthly", monthlyAmount: 15_000, kind: "expense"}, rent.except(:nextDue))
  end

  test "owner-scoped and bounded by the row limit" do
    other = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    account = other.finance_bank_accounts.create!(name: "Other", custom_name: "Other", account_type: "checking", currency: "USD", manual: true)
    Finance::Ledger.new(other).create(kind: "expense", amount: "1.00", account_id: account.id, booked_on: "2026-02-10", description: "Not yours")
    descriptions = facts[:transactions].map { |t| t[:description] }
    refute_includes descriptions, "Not yours"
    limited = facts(row_limit: 3)
    assert limited.dig(:quality, :truncated)
    assert_includes limited.dig(:quality, :notes), "facts_truncated"
    assert_equal %w[2026-02-20 2026-02-25 2026-02-28], limited[:transactions].map { |t| t[:date] }, "the newest entries are kept"
  end

  test "exchange rates: an audit list of the as-of day's reference rates, only when one exists" do
    assert_equal [], facts[:exchangeRates], "no EUR rate on the sheet"
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "EUR" => "0.8"}, provider: "Fixture",
      effective_on: Date.new(2026, 2, 27), fetched_at: "2026-02-27T00:00:00Z"), synchronized_at: Time.now.utc)
    Rails.cache.clear
    rates = facts[:exchangeRates]
    assert_equal 1, rates.size
    assert_equal({from: "EUR", to: "USD", on: "2026-02-27", source: "Fixture"}, rates.first.except(:rate))
    assert_in_delta 1.25, BigDecimal(rates.first[:rate]), 1e-9
  end

  test "no history before the earliest entry and no balances without accounts" do
    empty = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
    f = Finance::Reports::FactProvider.new(user: empty, start_date: nil, end_date: "2026-02-28", today: TODAY).to_h
    assert_equal [], f[:transactions]
    assert_nil f[:balances]
    assert_nil f[:accounts]
    assert_nil f[:budgets]
    assert_nil f[:recurring]
    assert_nil f.dig(:quality, :earliestData)
  end
end
