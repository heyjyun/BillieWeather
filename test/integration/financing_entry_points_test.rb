require "test_helper"

# The Financing Engine as shared infrastructure, reached from other modules through the one shared entry partial
# (app/views/finance/financing/_entry.html.erb): Accounts & Assets (loan accounts), the Tax Department (loan interest
# recorded with its split, read-only), plus the markup hooks that public/financing-engine.js relies on for the live
# principal (tested headlessly in clients/universal/test/financingEngineRepayment.test.ts) and the vehicle icons.
# Synthetic data only; no AI or external calls.
class FinancingEntryPointsTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    sign_in @user
    @today = @user.finance_today
  end

  def loan(name = "Synthetic mortgage", subtype: "mortgage", owed: 200_000, user: @user)
    user.finance_bank_accounts.create!(manual: true, name: name, account_type: "loan", account_subtype: subtype, currency: "USD",
      opening_balance: -owed, opening_balance_on: Date.new(@today.year - 2, 1, 1))
  end

  def checking(user = @user)
    user.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", account_type: "checking", currency: "USD",
      opening_balance: 50_000, opening_balance_on: Date.new(@today.year - 2, 1, 1))
  end

  def record(loan, from, on:, interest:, payment: "1500", estimated: nil)
    Finance::Financing::RepaymentRecorder.new(@user).record(loan_account_id: loan.id, from_account_id: from.id, booked_on: on, payment: payment,
      interest: interest, client_key: SecureRandom.uuid, estimated_interest: estimated)
  end

  test "Accounts & Assets: each loan account opens the Financing Engine for that loan; credit cards and other accounts do not" do
    mortgage = loan
    car = loan("Synthetic car loan", subtype: "auto_loan", owed: 20_000)
    card = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic card", account_type: "credit_card", currency: "USD", opening_balance: -500)
    get finance_accounts_path
    assert_response :success
    assert_select "#accounts-financing" do
      [mortgage, car].each do |account|
        assert_select "#accounts-financing-#{account.id} a[data-open-financing][data-tool=loans][data-account-id='#{account.id}']", 1
        assert_select "#accounts-financing-#{account.id} a[href*='account_id=#{account.id}']", 1
      end
      assert_select "#accounts-financing-#{card.id}", 0
      assert_select "#accounts-financing-#{car.id} svg path[d='#{FinanceHelperProbe.path("car")}']", 1
    end
    assert_select "script[src^='/financing-engine.js']", 1
    table = JSON.parse(css_select("#accounts-table").first["data-table"])
    assert_equal "/app/financing?account_id=__ID__&tool=loans", table.dig("financing", "url")
  end

  test "Accounts & Assets without loan accounts shows no financing section" do
    checking
    get finance_accounts_path
    assert_response :success
    assert_select "#accounts-financing", 0
  end

  test "Tax Department deductions: loan interest recorded with its split, by loan and year; undone and other years excluded; none is not 0" do
    mortgage = loan
    other = loan("Synthetic personal loan", subtype: "personal_loan", owed: 5000)
    from = checking
    year = @today.year
    record(mortgage, from, on: Date.new(year, 2, 1), interest: "1000.25")
    record(mortgage, from, on: Date.new(year, 3, 1), interest: "990.10", estimated: "990.10")
    undone = record(mortgage, from, on: Date.new(year, 4, 1), interest: "980")
    Finance::Financing::RepaymentRecorder.new(@user).undo(undone.event.id)
    record(mortgage, from, on: Date.new(year - 1, 12, 1), interest: "1010")

    get finance_tax_preparation_path(tab: "deductions", year: year)
    assert_response :success
    assert_select "#tax-loan-interest" do
      assert_select "h2", /#{year}/
      assert_select "#tax-loan-interest-#{mortgage.id}[data-recorded-payments='2']", 1
      assert_select "#tax-loan-interest-#{mortgage.id} td", /\$1,990\.35/
      assert_select "#tax-loan-interest-#{mortgage.id} [data-estimated-interest]", /\$990\.10/
      assert_select "#tax-loan-interest-#{mortgage.id}[data-unsplit-payments='0'] [data-unsplit-warning]", 0
      assert_select "#tax-loan-interest-#{other.id}[data-recorded-payments='0'] td", /None recorded/
      assert_select "#tax-loan-interest-#{other.id} td", {text: /\$0\.00/, count: 0}
      assert_select "a[data-open-financing][data-account-id='#{mortgage.id}']", 1
      assert_select "a[data-open-financing][data-tool=loans]:not([data-account-id])", 1
    end

    get finance_tax_preparation_path(tab: "deductions", year: year - 1)
    assert_select "#tax-loan-interest-#{mortgage.id}[data-recorded-payments='1'] td", /\$1,010\.00/
  end

  test "Tax Department: a full payment that was never split is not counted as interest and is flagged on its loan" do
    mortgage = loan
    from = checking
    year = @today.year
    # A historical transfer restored without a designation still needs a split. New manual transfers must choose a mode.
    Finance::Ledger.new(@user).create({kind: "transfer", account_id: from.id, to_account_id: mortgage.id, amount: "1500", booked_on: Date.new(year, 5, 1).iso8601}, actor: "user", loan_payment: :restore)
    get finance_tax_preparation_path(tab: "deductions", year: year)
    assert_select "#tax-loan-interest-#{mortgage.id}[data-recorded-payments='0'][data-unsplit-payments='1']" do
      assert_select "[data-unsplit-warning]", /never split/
      assert_select "td", /None recorded/
    end
  end

  test "Tax Department: no loan section without loan accounts, and never another person's loans" do
    stranger = create(:onboarded_user)
    stranger_loan = loan("Stranger loan", user: stranger)
    get finance_tax_preparation_path(tab: "deductions")
    assert_response :success
    assert_select "#tax-loan-interest", 0
    assert_no_match "Stranger loan", response.body
    assert_select "#tax-loan-interest-#{stranger_loan.id}", 0
  end

  test "the Record repayment form renders every hook the live principal script reads" do
    account = loan
    checking
    Finance::LoanTerms.create!(user: @user, bank_account: account, contractual_rate: 6, payment_frequency: "monthly", scheduled_payment: "1199.10",
      next_payment_on: @today + 3, status: "active")
    get finance_financing_path(tool: "loans", account_id: account.id)
    assert_response :success
    assert_select "form[data-repayment-form]" do
      %w[payment interest fees escrow].each { |part| assert_select "input[data-repayment-part=#{part}]", 1 }
      assert_select "input[data-repayment-part=interest][required]", 1
      assert_select "[data-principal-live][hidden] output[data-repayment-principal-live][data-currency=USD]", 1
    end
  end

  test "vehicle assets show the vehicle glyphs from the shared icon set" do
    Finance::FixedAsset.create!(user: @user, name: "Synthetic car", category: "vehicle", asset_type: "car", currency: "USD", purchase_price: 30_000, acquired_on: Date.new(2024, 1, 1))
    Finance::FixedAsset.create!(user: @user, name: "Synthetic truck", category: "vehicle", asset_type: "commercial_vehicle", currency: "USD", purchase_price: 40_000, acquired_on: Date.new(2024, 1, 1))
    get finance_fixed_assets_path
    assert_response :success
    assert_select ".fa-card-icon svg path[d='#{FinanceHelperProbe.path("car")}']", minimum: 1
    assert_select ".fa-card-icon svg path[d='#{FinanceHelperProbe.path("truck")}']", minimum: 1
    assert_select ".fa-card-icon svg path[d='#{FinanceHelperProbe.path("globe")}']", 0
  end

  # The path FinanceHelper#finance_icon draws for a name.
  module FinanceHelperProbe
    extend ActionView::Helpers::TagHelper
    extend FinanceHelper

    def self.path(name) = Nokogiri::HTML.fragment(finance_icon(name)).at("path")["d"]
  end
end
