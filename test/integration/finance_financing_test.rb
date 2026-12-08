require "test_helper"

# Financing Engine on the website: every calculator through the controller, the modal fragment, explicit
# incomplete/unsupported messages, Simulation never touching real records, saved scenarios, Management of
# loan terms (confirmation, audit, tenant isolation), context prefill and every interface language.
# Synthetic data only; no AI or external calls.
class FinanceFinancingTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    sign_in @user
  end

  def loan_account(user = @user, owed: 180_000)
    user.finance_bank_accounts.create!(manual: true, name: "Synthetic mortgage", account_type: "loan", account_subtype: "mortgage",
      currency: "USD", opening_balance: -owed, opening_balance_on: user.finance_today - 10)
  end

  def asset(user = @user)
    Finance::FixedAsset.create!(user: user, name: "Synthetic condo", category: "real_estate", usage: "personal", currency: "USD",
      purchase_price: 250_000, acquired_on: Date.new(2020, 1, 1), ownership_percent: 100)
  end

  def calculate(tool, inputs, **extra)
    post finance_financing_calculate_path, params: {tool: tool, inputs: inputs}.merge(extra)
  end

  def record_counts
    [Finance::BankAccount.count, Finance::Transaction.count, Finance::LoanTerms.count, Finance::FinancingScenario.count]
  end

  test "full page and modal fragment render" do
    get finance_financing_path
    assert_response :success
    assert_select "h1", "Financing Engine"
    assert_select "[data-financing-engine]"
    assert_select "#financing-mode[data-mode=simulation]", /Simulation/
    assert_select "nav.bw-financing-tabs a", 8
    assert_select "link[href^='/financing-engine.css']"
    assert_select "script[src^='/financing-engine.js']"

    get finance_financing_path(frame: 1, tool: "refinance")
    assert_response :success
    assert_no_match(/<html/i, response.body)
    assert_select "[data-financing-engine][data-tool=refinance]"
    assert_select "#financing-engine-title", "Refinancing"
    assert_select "[data-financing-close]"
    assert_select "input[name=frame][value='1']"
  end

  test "loan calculator: 200,000 at 6% over 360 monthly payments is 1,199.10" do
    calculate("calculator", {principal: "200,000", annual_rate: "6", periods: "360", frequency: "monthly"})
    assert_response :success
    assert_select "[data-figure=payment] dd", "$1,199.10"
    assert_select "[data-figure=total_interest] dd", /\$231,6\d\d\.\d\d/
    assert_select "#financing-assumptions", /fixed nominal rate/
  end

  test "amortization schedule shows the first 24 rows and the rest behind show all" do
    calculate("amortization", {principal: "200000", annual_rate: "6", periods: "360", frequency: "monthly", first_payment_on: "2027-01-01"}, frame: 1)
    assert_response :success
    assert_select "[data-figure=payment] dd", "$1,199.10"
    assert_select "#financing-schedule[data-rows='360']"
    assert_select "#financing-schedule > .bw-table-scroll tbody tr", 24
    assert_select "#financing-schedule details summary", /Show all 360 payments/
    assert_select "#financing-schedule details tbody tr", 336
    assert_select "#financing-schedule tbody tr:first-child td:nth-child(4)", "$1,000.00" # interest month 1
  end

  test "early payoff, installments, refinance, comparison and affordability calculate known values" do
    calculate("early_payoff", {principal: "200000", annual_rate: "6", periods: "360", frequency: "monthly", first_payment_on: "2027-01-01", extra_recurring: "200"})
    assert_select "[data-figure=periods_saved] dd", /\A\d+\z/
    assert_select "[data-figure=interest_saved] dd", /\$\d/
    assert_select "[data-figure=penalty_cost] dd", "Not entered"

    calculate("installments", {amount: "100", count: "3", frequency: "monthly", first_on: "2027-01-01"})
    assert_select "#financing-installments tbody tr", 3
    assert_select "#financing-installments tbody tr:last-child td:last-child", "$33.34"
    assert_select "[data-figure=estimated_apr] dd", "0.00%"

    calculate("refinance", {current_balance: "200000", current_annual_rate: "7", current_remaining_periods: "300", frequency: "monthly",
      first_payment_on: "2027-01-01", proposed_annual_rate: "6", proposed_periods: "300", closing_costs: "3000"})
    assert_select "[data-figure=payment_difference] dd", /\+\$1\d\d\.\d\d/
    assert_select "[data-figure=break_even_periods] dd", /After \d+ payments/
    assert_select "#financing-assumptions", /no cash-out/

    calculate("comparison", {offers: {"0" => {name: "Bank A", principal: "200000", annual_rate: "6", periods: "360", frequency: "monthly"},
                                      "1" => {name: "Bank B", principal: "200000", annual_rate: "5.5", periods: "360", frequency: "monthly", upfront_fees: "4000"}, "2" => {name: "", frequency: "monthly"}}})
    assert_select "#financing-comparison tbody tr", 2
    assert_select "#financing-comparison tr[data-offer='0'] td:first-of-type", "$1,199.10"
    assert_select "#financing-comparison tr.is-best[data-offer='1']"

    calculate("affordability", {monthly_income: "8000", monthly_obligations: "1000", proposed_payment: "1880"})
    assert_select "[data-figure=ratio_before] dd", "12.5%"
    assert_select "[data-figure=ratio_after] dd", "36.0%"
    assert_select "[data-figure=band] dd", "At or below 36%"
    assert_select "#financing-affordability-assumptions li", 4
  end

  test "incomplete, unsupported and invalid inputs are explained, never filled in" do
    calculate("calculator", {principal: "200000", frequency: "monthly"})
    assert_select "#financing-incomplete", /Interest rate.*Number of payments|Number of payments.*interest rate/i
    assert_select "[data-figure]", 0

    calculate("amortization", {principal: "200000", annual_rate: "6", frequency: "monthly", first_payment_on: "2027-01-01", payment: "500"})
    assert_select "#financing-unsupported[data-reason=negative_amortization]", /smaller than the interest/

    calculate("calculator", {principal: "12abc", annual_rate: "6", periods: "360", frequency: "monthly"})
    assert_select "#financing-invalid", /Loan amount/
    assert_select "[data-figure]", 0
  end

  test "simulation never creates or changes accounts, transactions or loan terms" do
    account = loan_account
    terms = Finance::LoanTerms.create!(user: @user, bank_account: account, contractual_rate: 6, status: "active")
    before = record_counts
    snapshot = terms.reload.attributes
    %w[calculator amortization early_payoff refinance].each do |tool|
      calculate(tool, {principal: "180000", annual_rate: "6", periods: "300", frequency: "monthly", first_payment_on: "2027-01-01",
        current_balance: "180000", current_annual_rate: "6", current_remaining_periods: "300", proposed_annual_rate: "5", proposed_periods: "300"}, account_id: account.id)
      assert_response :success
    end
    get finance_financing_path(account_id: account.id, tool: "amortization")
    assert_equal before, record_counts
    assert_equal snapshot, terms.reload.attributes
  end

  test "scenarios are saved and deleted per user only" do
    assert_difference -> { Finance::FinancingScenario.count }, 1 do
      post finance_financing_scenarios_path, params: {tool: "calculator", name: "Synthetic plan", inputs: {principal: "200000", annual_rate: "6", periods: "360", frequency: "monthly"}}
    end
    scenario = Finance::FinancingScenario.last
    assert_equal @user.id, scenario.user_id
    assert_equal({"principal" => "200000", "annual_rate" => "6", "periods" => "360", "frequency" => "monthly"}, scenario.inputs)
    follow_redirect!
    assert_select "#fe-principal[value='200000']"
    assert_select "#scenario-#{scenario.id}", /Synthetic plan/

    post finance_financing_scenarios_path, params: {tool: "calculator", name: "", inputs: {principal: "1"}, frame: 1}
    assert_response :unprocessable_entity
    assert_select "#financing-scenario-error"

    other = create(:onboarded_user, usage_region: "US")
    foreign = Finance::FinancingScenario.create!(user: other, name: "Theirs", tool: "calculator", inputs: {})
    get finance_financing_path(scenario: foreign.id)
    assert_response :not_found
    assert_no_difference -> { Finance::FinancingScenario.count } do
      delete finance_financing_scenario_path(foreign)
    end
    assert_response :not_found
    assert_select "#scenario-#{foreign.id}", 0

    assert_difference -> { Finance::FinancingScenario.count }, -1 do
      delete finance_financing_scenario_path(scenario, frame: 1)
    end
    follow_redirect!
    assert_select "#financing-notice", /deleted/
  end

  test "update_terms requires confirmation, saves and audits, and is user-scoped" do
    account = loan_account
    params = {terms: {lender: "Synthetic Bank", loan_type: "mortgage", original_principal: "250,000", contractual_rate: "6.25", payment_frequency: "monthly",
                      origination_on: "2020-01-01", maturity_on: "2050-01-01", term_months: "360", status: "active"}}

    assert_no_difference -> { Finance::LoanTerms.count } do
      patch finance_financing_loan_terms_path(account.id), params: params
    end
    assert_response :unprocessable_entity
    assert_select "#financing-terms-error", /confirmation box/

    assert_no_difference -> { Finance::LoanTerms.count } do
      patch finance_financing_loan_terms_path(account.id), params: {terms: {term_months: "12.5", original_principal: "abc"}, confirm: "1"}
    end
    assert_response :unprocessable_entity

    assert_no_difference ["Finance::Transaction.count", "Finance::BankAccount.count"] do
      assert_difference -> { Finance::LoanTerms.count } => 1, -> { Finance::AuditEvent.where(subject_type: "LoanTerms").count } => 1 do
        patch finance_financing_loan_terms_path(account.id), params: params.merge(confirm: "1")
      end
    end
    terms = Finance::LoanTerms.find_by!(bank_account_id: account.id)
    assert_equal [250_000, BigDecimal("6.25"), 360, "Synthetic Bank"], [terms.original_principal, terms.contractual_rate, terms.term_months, terms.lender]
    assert_redirected_to finance_financing_path(account_id: account.id, tool: "loans")
    follow_redirect!
    assert_select "#financing-mode[data-mode=management]"
    assert_select "#financing-loan-#{account.id} [data-terms-summary]", /Synthetic Bank/
    assert_select "#financing-loan-#{account.id} [data-progress-status=ok]", /28\.0%/ # (250k - 180k) / 250k repaid

    patch finance_financing_loan_terms_path(account.id), params: {terms: {contractual_rate: "5.9"}, confirm: "1"}
    assert_equal BigDecimal("5.9"), terms.reload.contractual_rate
    assert_equal "update", Finance::AuditEvent.where(subject_type: "LoanTerms").order(:id).last.action

    other = create(:onboarded_user, usage_region: "US")
    foreign = loan_account(other)
    assert_no_difference -> { Finance::LoanTerms.count } do
      patch finance_financing_loan_terms_path(foreign.id), params: params.merge(confirm: "1")
    end
    assert_response :not_found
    get finance_financing_path(account_id: foreign.id)
    assert_response :not_found
    get finance_financing_path(asset_id: asset(other).id)
    assert_response :not_found

    checking = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", account_type: "checking", currency: "USD", opening_balance: 10, opening_balance_on: Date.new(2020, 1, 1))
    patch finance_financing_loan_terms_path(checking.id), params: params.merge(confirm: "1")
    assert_response :not_found
  end

  test "asset context prefills from its linked loan's terms and balance" do
    account = loan_account(owed: 180_000)
    condo = asset
    Finance::FixedAssetLiability.create!(user: @user, fixed_asset: condo, bank_account: account)
    next_payment = @user.finance_today + 5
    Finance::LoanTerms.create!(user: @user, bank_account: account, contractual_rate: 6.5, payment_frequency: "monthly", scheduled_payment: 1500,
      next_payment_on: next_payment, maturity_on: next_payment >> 119, status: "active")

    get finance_financing_path(asset_id: condo.id, tool: "refinance", frame: 1)
    assert_response :success
    assert_select "#financing-context", /Synthetic condo/
    assert_select "#fe-current_balance[value='180000']"
    assert_select "#fe-current_annual_rate[value='6.5']"
    assert_select "#fe-current_remaining_periods[value='120']"
    assert_select "#fe-current_payment[value='1500']"
    assert_select "#fe-first_payment_on[value=?]", next_payment.iso8601
    assert_select "input[name=asset_id][value=?]", condo.id.to_s

    get finance_financing_path(account_id: account.id)
    assert_select "#financing-engine-title", "My Loans"
    assert_select "#financing-loan-#{account.id}"
  end

  test "every interface language renders each tool without missing translations" do
    account = loan_account
    I18n.available_locales.map(&:to_s).each do |locale|
      Finance::FinancingController::TOOLS.each do |tool|
        get finance_financing_path(locale: locale, tool: tool, account_id: account.id)
        assert_response :success, "#{locale} #{tool}"
        assert_no_match(/translation[ _]missing|Translation missing/i, response.body, "#{locale} #{tool}")
      end
      post finance_financing_calculate_path(locale: locale), params: {tool: "comparison", inputs: {offers: {"0" => {principal: "1000", annual_rate: "5", periods: "12", frequency: "monthly"}, "1" => {principal: "", annual_rate: "5", frequency: "monthly"}}}}
      assert_no_match(/translation[ _]missing|Translation missing/i, response.body, "#{locale} comparison result")
      next if locale == "en"
      assert_no_match(/>\s*(Simulation|Loan calculator|Save scenario)\s*</, response.body, "#{locale} shows English")
    end
  end

  # Record repayment / split / recurring payment (docs/handoff/fixed-assets/REPAYMENTS.md).
  def repayment_setup(rate: 6)
    account = loan_account(owed: 200_000)
    checking = @user.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", account_type: "checking", currency: "USD",
      opening_balance: 5000, opening_balance_on: @user.finance_today - 10)
    Finance::LoanTerms.create!(user: @user, bank_account: account, contractual_rate: rate, payment_frequency: "monthly", scheduled_payment: "1199.10",
      next_payment_on: @user.finance_today + 3, status: "active")
    [account, checking]
  end

  test "record repayment: estimated split preview, confirmation, principal transfer + interest expense" do
    account, checking = repayment_setup
    get finance_financing_path(account_id: account.id, frame: 1)
    assert_response :success
    assert_select "#repayment-form-#{account.id}" do
      assert_select "input[name='repayment[payment]'][value='1199.1']"
      assert_select "input[name='repayment[interest]'][value='1000.0']"
      assert_select "[data-interest-basis=schedule]", /Estimated/
      assert_select "[data-figure=principal] dd", "$199.10"
      assert_select "button[value=preview][formnovalidate]"
    end
    key = css_select("#repayment-form-#{account.id} input[name='repayment[client_key]']").first["value"]
    form = {from_account_id: checking.id, booked_on: @user.finance_today.iso8601, payment: "1,299.10", interest: "1000.0", fees: "", escrow: "",
            estimated_interest: "1000.0", client_key: key}

    assert_no_difference -> { Finance::Transaction.count } do
      post finance_financing_loan_repayments_path(account.id), params: {repayment: form, commit: "preview", frame: 1}
    end
    assert_response :success
    assert_select "#repayment-#{account.id}[open]"
    assert_select "#repayment-preview-#{account.id} [data-figure=principal] dd", "$299.10"
    assert_select "[data-extra-principal]", /\$100\.00/

    assert_no_difference -> { Finance::Transaction.count } do
      post finance_financing_loan_repayments_path(account.id), params: {repayment: form, commit: "record"}
    end
    assert_response :unprocessable_entity
    assert_select "#financing-repayment-error", /confirmation box/

    assert_difference -> { Finance::Transaction.count } => 3, -> { Finance::AuditEvent.where(subject_type: "LoanRepayment").count } => 1 do
      post finance_financing_loan_repayments_path(account.id), params: {repayment: form, commit: "record", confirm: "1", frame: 1}
    end
    assert_redirected_to finance_financing_path(account_id: account.id, frame: 1, tool: "loans")
    assert_equal BigDecimal("-199700.90"), Finance::BankAccount.balances_for(@user)[account.id]
    assert_equal ["Interest charges"], Finance::Transaction.where(user_id: @user.id, kind: "expense").pluck(:category)
    follow_redirect!
    assert_select "#financing-notice", /Repayment recorded/
    assert_select "#repayment-history-#{account.id} [data-repayment-event]", 1

    # Same client key again (double submit): nothing new.
    assert_no_difference -> { Finance::Transaction.count } do
      post finance_financing_loan_repayments_path(account.id), params: {repayment: form, commit: "record", confirm: "1"}
    end
    follow_redirect!
    assert_select ".bw-flash, #financing-notice", /already recorded/
  end

  test "record repayment without a rate asks for the interest and never posts zero" do
    account, checking = repayment_setup(rate: nil)
    get finance_financing_path(account_id: account.id)
    assert_select "input[name='repayment[interest]']:not([value])"
    assert_select "[data-interest-basis=incomplete]", /interest is unknown/
    assert_no_difference -> { Finance::Transaction.count } do
      post finance_financing_loan_repayments_path(account.id), params: {repayment: {from_account_id: checking.id, booked_on: @user.finance_today.iso8601,
                                                                                    payment: "1199.10", interest: "", client_key: "abc"}, commit: "record", confirm: "1"}
    end
    assert_response :unprocessable_entity
    assert_select "#financing-repayment-error", /Enter the interest/
  end

  test "repayments are user-scoped" do
    other = create(:onboarded_user, usage_region: "US")
    foreign = loan_account(other)
    _account, checking = repayment_setup
    get finance_financing_path(tool: "loans") # establishes the session cookie (a 404 first would not)
    assert_no_difference -> { Finance::Transaction.count } do
      post finance_financing_loan_repayments_path(foreign.id), params: {repayment: {from_account_id: checking.id, payment: "10", interest: "1", client_key: "x"}, commit: "record", confirm: "1"}
    end
    assert_response :not_found
    post finance_financing_loan_recurring_path(foreign.id), params: {from_account_id: checking.id, confirm: "1"}
    assert_response :not_found
    post finance_financing_loan_repayment_split_path(checking.id), params: {split: {transaction_id: 1, interest: "1", client_key: "y"}, confirm: "1"}
    assert_response :not_found
  end

  test "split an existing full payment and undo it from My Loans" do
    account, checking = repayment_setup
    transfer = Finance::Ledger.new(@user).create(loan_payment: "restore", kind: "transfer", account_id: checking.id, to_account_id: account.id, amount: "1199.10", booked_on: (@user.finance_today - 1).iso8601)
    get finance_financing_path(account_id: account.id)
    assert_select "#split-#{account.id} [data-transaction-id='#{transfer.id}'] input[name='split[interest]'][value='1000.0']" # estimated on 200,000 owed before it
    post finance_financing_loan_repayment_split_path(account.id), params: {split: {transaction_id: transfer.id, interest: "1000", client_key: "s1"}}
    assert_response :unprocessable_entity
    assert_select "#financing-split-error", /confirmation/
    post finance_financing_loan_repayment_split_path(account.id), params: {split: {transaction_id: transfer.id, interest: "1000", client_key: "s1"}, confirm: "1"}
    assert_redirected_to finance_financing_path(account_id: account.id, tool: "loans")
    assert_equal BigDecimal("-199.10"), transfer.reload.amount
    event = Finance::AuditEvent.where(subject_type: "LoanRepayment").last
    post finance_financing_loan_repayment_undo_path(account.id, event.id)
    assert_redirected_to finance_financing_path(account_id: account.id, tool: "loans")
    assert_equal BigDecimal("-1199.10"), transfer.reload.amount
  end

  test "create recurring payment once from the loan terms" do
    account, checking = repayment_setup
    get finance_financing_path(account_id: account.id)
    assert_select "#recurring-#{account.id} form[action=?]", finance_financing_loan_recurring_path(account.id)
    assert_select "#recurring-#{account.id}", /split into principal, interest, fees and escrow/
    assert_no_difference -> { Finance::RecurringRule.count } do
      post finance_financing_loan_recurring_path(account.id), params: {from_account_id: checking.id}
    end
    assert_response :unprocessable_entity
    assert_difference -> { Finance::RecurringRule.count } => 1 do
      post finance_financing_loan_recurring_path(account.id), params: {from_account_id: checking.id, confirm: "1"}
    end
    follow_redirect!
    assert_select "#recurring-#{account.id} [data-recurring-rule]", /Synthetic mortgage repayment/
    assert_no_difference -> { Finance::RecurringRule.count } do
      post finance_financing_loan_recurring_path(account.id), params: {from_account_id: checking.id, confirm: "1"}
    end
    assert_response :unprocessable_entity
    assert_select "#financing-recurring-error", /already has a recurring payment/
  end

  test "a loan rule created with escrow is marked as paid on Recurring & Bills as principal + interest + escrow, never all principal" do
    account, checking = repayment_setup
    post finance_financing_loan_recurring_path(account.id), params: {from_account_id: checking.id, confirm: "1",
                                                                     servicing: {escrow: "250", fees: "", day_count: "periodic"}}
    rule = Finance::RecurringRule.find_by!(user_id: @user.id)
    assert_equal "1449.1", rule.template["amount"]
    refute rule.template.key?("loan"), "servicing belongs to the loan, not the rule"
    profile = Finance::Financing::LoanServicing.new(@user).for(account)
    assert_equal ["periodic", BigDecimal(250), nil], [profile.day_count, profile.escrow, profile.fees]
    rule.update!(start_on: @user.finance_today - 1, next_on: @user.finance_today - 1)
    patch finance_recurring_rule_path(rule), as: :json, params: {occurrence_action: "confirm"}
    assert_response :success
    owed = -Finance::BankAccount.balances_for(@user)[account.id].to_d
    assert_equal BigDecimal("199800.90"), owed # 1,199.10 - 1,000.00 interest (200,000 x 6% / 12) reduces principal
    escrow = Finance::Transaction.live.find_by!(user_id: @user.id, kind: "expense", amount: -250)
    assert_equal checking.id, escrow.bank_account_id
  end

  test "Recurring & Bills JSON carries the Financing Engine allocation of a loan rule's next payment (clients never split)" do
    account, checking = repayment_setup
    rule = Finance::Financing::LoanRecurringSync.new(@user).create!(account, Finance::LoanTerms.find_by!(bank_account_id: account.id), checking, confirmed: true)
    get finance_recurring_rules_path, as: :json
    assert_response :success
    loan = response.parsed_body["rules"].find { |row| row["id"] == rule.id }["loan_payment"]
    assert_equal [account.id, "ok", "199.1", "1000.0"], loan.values_at("loan_account_id", "status", "principal", "interest")
    Finance::LoanTerms.find_by!(bank_account_id: account.id).update!(contractual_rate: nil)
    get finance_recurring_rules_path, as: :json
    assert_equal ["incomplete", nil], response.parsed_body["rules"].find { |row| row["id"] == rule.id }["loan_payment"].values_at("status", "interest")
  end

  test "loan servicing panel: confirmation required, settings and dated rates saved with audit, undo, every language" do
    account, _checking = repayment_setup
    patch finance_financing_loan_servicing_path(account.id), params: {servicing: {day_count: "actual_365", escrow: "250", fees: ""}}
    assert_response :unprocessable_entity
    assert_select "#financing-servicing-error", /confirmation/
    patch finance_financing_loan_servicing_path(account.id), params: {confirm: "1", servicing: {day_count: "actual_365", escrow: "250", fees: ""}}
    assert_redirected_to finance_financing_path(account_id: account.id, tool: "loans", anchor: "servicing-#{account.id}")
    profile = Finance::Financing::LoanServicing.new(@user).for(account)
    assert_equal ["actual_365", BigDecimal(250)], [profile.day_count, profile.escrow]
    post finance_financing_loan_servicing_rates_path(account.id), params: {confirm: "1", rate: {effective_on: (@user.finance_today - 3).iso8601, annual_rate: "6.75"}}
    assert_equal BigDecimal("6.75"), Finance::LoanTerms.find_by!(bank_account_id: account.id).contractual_rate
    event = Finance::AuditEvent.where(user_id: @user.id, subject_type: "LoanServicing").newest_first.first
    post finance_financing_loan_servicing_undo_path(account.id, event.id)
    assert_equal [], Finance::Financing::LoanServicing.new(@user).for(account).periods
    %w[en es ja ko zh-CN zh-TW].each do |locale|
      @user.update!(locale: locale) if @user.respond_to?(:locale=)
      get finance_financing_path(account_id: account.id, locale: locale)
      assert_response :success
      assert_select "#servicing-#{account.id} select[name='servicing[day_count]']"
      refute_match(/translation missing/i, response.body)
    end
  end

  test "a recorded repayment is reconciled with its imported bank row from the history, with confirmation" do
    account, checking = repayment_setup
    recorded = Finance::Financing::RepaymentRecorder.new(@user).record(loan_account_id: account.id, from_account_id: checking.id,
      booked_on: @user.finance_today, payment: "1199.10", interest: "1000", client_key: "ui-rc")
    statement = Finance::Statement.create!(user: @user, filename: "synthetic.csv", currency: "USD", sha256: SecureRandom.hex(32), transaction_count: 1, bank_account: checking)
    row = Finance::Transaction.create!(user: @user, statement: statement, bank_account: checking, booked_on: @user.finance_today, description: "LOAN PMT",
      original_description: "LOAN PMT", amount: BigDecimal("-1199.10"), kind: "expense", category: "Uncategorized", entry_origin: "import", category_source: "auto")
    get finance_financing_path(account_id: account.id)
    assert_select "#repayment-history-#{account.id} form[data-bank-match='#{row.id}']"
    post finance_financing_loan_repayment_reconcile_path(account.id, recorded.event.id), params: {row_id: row.id}
    assert_response :unprocessable_entity
    post finance_financing_loan_repayment_reconcile_path(account.id, recorded.event.id), params: {row_id: row.id, confirm: "1"}
    follow_redirect!
    assert_select "#repayment-history-#{account.id} [data-reconciled]"
    assert_equal recorded.entry_ids.first, row.reload.settled_into_id
  end

  test "a manual transfer into a loan requires an explicit allocation decision" do
    account, checking = repayment_setup
    post finance_entries_path, params: {entry: {kind: "transfer", account_id: checking.id, to_account_id: account.id, amount: "500", booked_on: @user.finance_today.iso8601}}
    assert_response :unprocessable_entity
    assert_empty Finance::Transaction.where(bank_account_id: account.id)
  end

  test "mark as paid without a known rate records only a pending cash adjustment" do
    account, checking = repayment_setup
    Finance::LoanTerms.find_by!(bank_account_id: account.id).update!(contractual_rate: nil)
    rule = Finance::Financing::LoanRecurringSync.new(@user).create!(account, Finance::LoanTerms.find_by!(bank_account_id: account.id), checking, confirmed: true)
    rule.update!(start_on: @user.finance_today - 1, next_on: @user.finance_today - 1)
    assert_difference -> { Finance::Transaction.count }, 1 do
      patch finance_recurring_rule_path(rule), as: :json, params: {occurrence_action: "confirm"}
    end
    assert_response :success
    assert_equal ["adjustment"], Finance::Transaction.where(recurring_rule_id: rule.id).pluck(:kind)
  end

  test "a full payment posted by a recurring rule is flagged for review with an as-of-date estimate" do
    account, checking = repayment_setup
    rule = Finance::Financing::LoanRecurringSync.new(@user).create!(account, Finance::LoanTerms.find_by!(bank_account_id: account.id), checking, confirmed: true)
    Finance::Ledger.new(@user).create({kind: "transfer", account_id: checking.id, to_account_id: account.id, amount: "1199.10",
      booked_on: (@user.finance_today - 2).iso8601}, loan_payment: "restore", actor: "recurring", origin: "recurring", recurring: [rule, @user.finance_today - 2])
    get finance_financing_path(account_id: account.id)
    assert_select "#split-#{account.id} [data-from-recurring]", /recurring payment as all principal/
    assert_select "#split-#{account.id} input[name='split[interest]'][value='1000.0']"
  end

  test "repayment, split, history and recurring UI render in every interface language" do
    account, checking = repayment_setup
    Finance::Ledger.new(@user).create(loan_payment: "restore", kind: "transfer", account_id: checking.id, to_account_id: account.id, amount: "1199.10", booked_on: @user.finance_today.iso8601)
    Finance::Financing::RepaymentRecorder.new(@user).record(loan_account_id: account.id, from_account_id: checking.id, booked_on: @user.finance_today,
      payment: "1199.10", interest: "1000", client_key: "lang")
    I18n.available_locales.map(&:to_s).each do |locale|
      get finance_financing_path(locale: locale, account_id: account.id, frame: 1)
      assert_response :success, locale
      assert_no_match(/translation[ _]missing|Translation missing/i, response.body, locale)
      assert_select "#repayment-form-#{account.id}"
      assert_select "#split-#{account.id}"
      assert_select "#repayment-history-#{account.id}"
      assert_select "#recurring-#{account.id}"
    end
  end

  test "financing_engine locale files have the same keys in every language" do
    flatten = lambda do |hash, prefix = nil|
      hash.flat_map { |key, value| value.is_a?(Hash) ? flatten.call(value, [prefix, key].compact.join(".")) : [[prefix, key].compact.join(".")] }
    end
    keys = %w[en es ja ko zh-CN zh-TW].to_h do |locale|
      data = YAML.load_file(Rails.root.join("config/locales/financing_engine.#{locale}.yml"))
      [locale, flatten.call(data.fetch(locale)).sort]
    end
    keys.each { |locale, list| assert_equal keys["en"], list, "#{locale} differs: #{(keys["en"] - list).first(5)} / #{(list - keys["en"]).first(5)}" }
  end
end
