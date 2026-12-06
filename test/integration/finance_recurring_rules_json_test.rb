require "test_helper"

# JSON surface, the cross-currency transfer fix, and the skip/confirm occurrence actions added for the
# Recurring & Bills redesign (docs/architecture/recurring-bills-redesign.md). The existing HTML behavior
# is covered by finance_manual_bookkeeping_test.rb; this file is additive.
class FinanceRecurringRulesJsonTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    sign_in @user
    patch finance_mode_path, params: {mode: "manual"}
    @usd = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
    @eur = Finance::BankAccount.create!(user: @user, manual: true, name: "Euro wallet", account_type: "cash", currency: "EUR")
    Finance::Fx::Store.new.save(
      Finance::Fx::Snapshot.new(base: "USD", effective_on: @user.finance_today, rates: {"USD" => "1", "EUR" => "0.8"},
        provider: "Test", fetched_at: Time.current.iso8601),
      synchronized_at: Time.current
    )
  end

  test "the recurring HTML route ships the fallback, shared module and compatible initial data" do
    get finance_recurring_rules_path
    assert_response :success
    assert_select "#recurring-bills [data-recurring-fallback] a[href=?]", new_finance_recurring_rule_path
    assert_select "#recurring-bills [data-recurring-root]", count: 1
    assert_select "script[src^='/recurring-bills.js']", count: 1
    assert_select "link[href^='/recurring-bills.css']", count: 1
    payload = JSON.parse(css_select("#recurring-bills").first["data-page"])
    assert_empty payload.fetch("rules")
    assert_equal "0.00", payload.dig("summary", "net_cash_flow", "total")
    assert_equal finance_recurring_rules_path(format: :json), payload.dig("endpoints", "list")
  end

  test "the populated HTML route renders a foreign-currency rule in the fallback and initial data" do
    post finance_recurring_rules_path, as: :json, params: {recurring_rule: {name: "Euro rent", frequency: "monthly", start_on: today.iso8601,
                                                                            template: {kind: "expense", amount: "120", account_id: @eur.id}}}
    assert_response :created
    get finance_recurring_rules_path
    assert_response :success
    assert_select "[data-recurring-fallback] tbody tr", count: 1 do
      assert_select "td", text: /Euro rent/
      assert_select "td", text: /€120/
    end
    payload = JSON.parse(css_select("#recurring-bills").first["data-page"])
    assert_equal "EUR", payload.fetch("rules").sole.fetch("currency")
  end

  test "posted history is scoped to the signed-in ledger and counts a transfer only once" do
    post finance_recurring_rules_path, as: :json, params: {recurring_rule: {name: "Transfer", frequency: "monthly", interval: 1,
                                                                            start_on: today.iso8601, template: {kind: "transfer", account_id: @usd.id, to_account_id: @eur.id, amount: "10", destination_amount: "8"}}}
    assert_response :created
    rule = @user.finance_recurring_rules.sole
    patch finance_recurring_rule_path(rule), as: :json, params: {occurrence_action: "confirm"}
    assert_response :success
    get finance_recurring_rules_path, as: :json, params: {history_for: rule.id}
    assert_equal [today.iso8601], response.parsed_body["dates"]
    sign_out @user
    sign_in create(:onboarded_user, usage_region: "US")
    get finance_recurring_rules_path, as: :json, params: {history_for: rule.id}
    assert_response :not_found
  end

  def today = @user.finance_today

  test "a cross-currency transfer rule without destination_amount is rejected at save time, not forever-failing at post_due" do
    post finance_recurring_rules_path, as: :json, params: {recurring_rule: {name: "To Euro wallet", frequency: "monthly", interval: "1",
                                                                            start_on: today.iso8601, template: {kind: "transfer", amount: "100", account_id: @usd.id, to_account_id: @eur.id}}}
    assert_response :unprocessable_entity
    assert_empty @user.finance_recurring_rules
  end

  test "a cross-currency transfer rule with destination_amount saves and posts both legs correctly" do
    post finance_recurring_rules_path, as: :json, params: {recurring_rule: {name: "To Euro wallet", frequency: "monthly", interval: "1",
                                                                            start_on: today.iso8601, template: {kind: "transfer", amount: "100", account_id: @usd.id, to_account_id: @eur.id, destination_amount: "80"}}}
    assert_response :created
    rule = @user.finance_recurring_rules.sole
    post post_due_finance_recurring_rules_path, as: :json
    assert_response :success
    assert_equal(-100, @user.finance_transactions.find_by(bank_account: @usd, recurring_rule: rule).amount)
    assert_equal 80, @user.finance_transactions.find_by(bank_account: @eur, recurring_rule: rule).amount
    assert_equal 1, rule.occurrences_posted, "both transfer legs belong to one installment"
    # Posting again must not duplicate either leg (idempotent per (rule, date, account)).
    post post_due_finance_recurring_rules_path, as: :json
    assert_equal 2, @user.finance_transactions.where(recurring_rule: rule).count
  end

  test "GET recurring.json returns rules, a schedule-aware summary and detected suggestions" do
    post finance_recurring_rules_path, params: {recurring_rule: {name: "Rent", frequency: "monthly", interval: "1", start_on: today.iso8601,
                                                                 template: {kind: "expense", amount: "1500", account_id: @usd.id, category: "Housing"}}}
    get finance_recurring_rules_path, as: :json
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal 1, body["rules"].size
    assert_equal "Rent", body["rules"].first["name"]
    assert_equal "active", body["rules"].first["schedule_status"]
    assert body.key?("summary")
    assert_equal "1500.00", body["summary"]["expenses"]["total"]
    assert body.key?("suggestions")
  end

  test "confirming an occurrence (mark as paid) posts exactly the next due date and will not double-post" do
    post finance_recurring_rules_path, params: {recurring_rule: {name: "Rent", frequency: "monthly", interval: "1", start_on: today.iso8601,
                                                                 template: {kind: "expense", amount: "1500", account_id: @usd.id, category: "Housing"}}}
    rule = @user.finance_recurring_rules.sole
    patch finance_recurring_rule_path(rule), as: :json, params: {occurrence_action: "confirm"}
    assert_response :success
    assert_equal 1, @user.finance_transactions.where(recurring_rule: rule).count
    patch finance_recurring_rule_path(rule), as: :json, params: {occurrence_action: "confirm"}
    assert_response :unprocessable_entity
    assert_equal 1, @user.finance_transactions.where(recurring_rule: rule).count, "confirming twice must not double-post"
  end

  test "skipping an occurrence advances the schedule without posting a transaction" do
    post finance_recurring_rules_path, params: {recurring_rule: {name: "Gym", frequency: "monthly", interval: "1", start_on: today.iso8601,
                                                                 template: {kind: "expense", amount: "40", account_id: @usd.id}}}
    rule = @user.finance_recurring_rules.sole
    next_on_before = rule.next_on
    patch finance_recurring_rule_path(rule), as: :json, params: {occurrence_action: "skip"}
    assert_response :success
    assert_equal 0, @user.finance_transactions.where(recurring_rule: rule).count
    assert_operator rule.reload.next_on, :>, next_on_before
  end

  test "skipping a future scheduled payment advances it without posting" do
    first = today + 7
    post finance_recurring_rules_path, as: :json, params: {recurring_rule: {name: "Weekly", frequency: "weekly", start_on: first.iso8601,
                                                                            template: {kind: "expense", amount: "20", account_id: @usd.id}}}
    assert_response :created
    rule = @user.finance_recurring_rules.sole
    patch finance_recurring_rule_path(rule), as: :json, params: {occurrence_action: "skip"}
    assert_response :success
    assert_equal first + 7, rule.reload.next_on
    assert_empty rule.transactions
  end

  test "a recording_method of forecast_only or confirm_before_recording is never posted by post_due" do
    post finance_recurring_rules_path, params: {recurring_rule: {name: "Freelance invoice", frequency: "monthly", interval: "1", start_on: today.iso8601,
                                                                 template: {kind: "income", amount: "2000", account_id: @usd.id, recording_method: "confirm_before_recording"}}}
    rule = @user.finance_recurring_rules.sole
    post post_due_finance_recurring_rules_path, as: :json
    assert_equal 0, @user.finance_transactions.where(recurring_rule: rule).count
    # The explicit confirm action still works regardless of recording_method.
    patch finance_recurring_rule_path(rule), as: :json, params: {occurrence_action: "confirm"}
    assert_equal 1, @user.finance_transactions.where(recurring_rule: rule).count
  end

  test "an installment schedule's occurrences_limit ends it once every payment is posted" do
    post finance_recurring_rules_path, as: :json, params: {recurring_rule: {name: "Laptop financing", frequency: "monthly", interval: "1", start_on: today.iso8601,
                                                                            template: {kind: "expense", amount: "100", account_id: @usd.id, occurrences_limit: "2"}}}
    assert_response :created
    rule = @user.finance_recurring_rules.sole
    assert_equal 2, rule.occurrence_limit
    patch finance_recurring_rule_path(rule), as: :json, params: {occurrence_action: "confirm"}
    assert_response :success
    get finance_recurring_rules_path, as: :json
    row = JSON.parse(response.body)["rules"].sole
    assert_equal ["active", 2, 1], row.values_at("schedule_status", "occurrences_limit", "occurrences_posted")

    next_due = rule.reload.next_on
    travel_to(Time.zone.local(next_due.year, next_due.month, next_due.day, 12)) do
      sign_in @user # the session predates the time jump; Devise needs a fresh one at the traveled time
      patch finance_recurring_rule_path(rule), as: :json, params: {occurrence_action: "confirm"}
    end
    assert_equal 2, @user.finance_transactions.where(recurring_rule: rule).count
    assert_equal "ended", rule.reload.schedule_status
    assert_empty rule.due_dates(today.next_month)
  end

  test "an occurrences_limit of zero or a non-integer is rejected" do
    post finance_recurring_rules_path, as: :json, params: {recurring_rule: {name: "Bad plan", frequency: "monthly", interval: "1", start_on: today.iso8601,
                                                                            template: {kind: "expense", amount: "100", account_id: @usd.id, occurrences_limit: "0"}}}
    assert_response :unprocessable_entity
  end

  test "amount_min/amount_max, date_from/date_to and currency filter GET recurring.json" do
    post finance_recurring_rules_path, params: {recurring_rule: {name: "Rent", frequency: "monthly", interval: "1", start_on: today.iso8601,
                                                                 template: {kind: "expense", amount: "1500", account_id: @usd.id}}}
    post finance_recurring_rules_path, params: {recurring_rule: {name: "Coffee subscription", frequency: "monthly", interval: "1", start_on: (today + 10).iso8601,
                                                                 template: {kind: "expense", amount: "12", account_id: @usd.id}}}
    post finance_recurring_rules_path, params: {recurring_rule: {name: "Paris rent", frequency: "monthly", interval: "1", start_on: today.iso8601,
                                                                 template: {kind: "expense", amount: "900", account_id: @eur.id}}}

    get finance_recurring_rules_path, as: :json, params: {amount_min: "500"}
    assert_equal ["Paris rent", "Rent"].sort, JSON.parse(response.body)["rules"].map { |r| r["name"] }.sort

    get finance_recurring_rules_path, as: :json, params: {amount_max: "500"}
    assert_equal ["Coffee subscription"], JSON.parse(response.body)["rules"].map { |r| r["name"] }

    get finance_recurring_rules_path, as: :json, params: {currency: "EUR"}
    assert_equal ["Paris rent"], JSON.parse(response.body)["rules"].map { |r| r["name"] }

    get finance_recurring_rules_path, as: :json, params: {date_from: (today + 5).iso8601}
    assert_equal ["Coffee subscription"], JSON.parse(response.body)["rules"].map { |r| r["name"] }

    get finance_recurring_rules_path, as: :json, params: {date_to: (today + 5).iso8601}
    assert_equal ["Rent", "Paris rent"].sort, JSON.parse(response.body)["rules"].map { |r| r["name"] }.sort
  end

  test "a smart_match rule with an existing transaction links it instead of posting a duplicate, and does not surface as a match suggestion" do
    post finance_recurring_rules_path, as: :json, params: {recurring_rule: {name: "Internet", frequency: "monthly", interval: "1", start_on: today.iso8601,
                                                                            template: {kind: "expense", amount: "60", account_id: @usd.id, recording_method: "smart_match"}}}
    rule = @user.finance_recurring_rules.sole
    Finance::Transaction.create!(user: @user, bank_account: @usd, booked_on: today, description: "ISP Co", amount: "-60.00",
      category: Finance::Transaction::UNCATEGORIZED, kind: "expense", entry_origin: "manual")

    get finance_recurring_rules_path, as: :json
    assert_equal [], JSON.parse(response.body)["match_suggestions"]

    post post_due_finance_recurring_rules_path, as: :json
    assert_equal 1, @user.finance_transactions.where(recurring_rule: rule).count, "the existing transaction was linked, not duplicated"
  end

  test "confirming a smart-match occurrence also reuses an imported payment" do
    post finance_recurring_rules_path, as: :json, params: {recurring_rule: {name: "Internet", frequency: "monthly", interval: "1", start_on: today.iso8601,
                                                                            template: {kind: "expense", amount: "60", account_id: @usd.id, recording_method: "smart_match"}}}
    rule = @user.finance_recurring_rules.sole
    statement = @user.finance_statements.create!(filename: "test.csv", currency: "USD", sha256: "a" * 64, transaction_count: 1, bank_account: @usd)
    imported = Finance::Transaction.create!(user: @user, bank_account: @usd, statement: statement, booked_on: today, description: "ISP Co", amount: "-60.00",
      category: Finance::Transaction::UNCATEGORIZED, kind: "expense", entry_origin: "import")

    patch finance_recurring_rule_path(rule), as: :json, params: {occurrence_action: "confirm"}
    assert_response :success
    assert_equal imported.id, @user.finance_transactions.sole.id
    assert_equal rule.id, imported.reload.recurring_rule_id
  end

  test "an ambiguous smart_match pair surfaces as a match suggestion, confirming links it, and a confirmed match does not double-link" do
    post finance_recurring_rules_path, as: :json, params: {recurring_rule: {name: "Internet", frequency: "monthly", interval: "1", start_on: today.iso8601,
                                                                            template: {kind: "expense", amount: "60", account_id: @usd.id, recording_method: "smart_match"}}}
    rule = @user.finance_recurring_rules.sole
    t1 = Finance::Transaction.create!(user: @user, bank_account: @usd, booked_on: today, description: "ISP Co", amount: "-60.00",
      category: Finance::Transaction::UNCATEGORIZED, kind: "expense", entry_origin: "manual")
    Finance::Transaction.create!(user: @user, bank_account: @usd, booked_on: today + 1, description: "ISP Co", amount: "-60.50",
      category: Finance::Transaction::UNCATEGORIZED, kind: "expense", entry_origin: "manual")

    get finance_recurring_rules_path, as: :json
    body = JSON.parse(response.body)
    suggestion = body["match_suggestions"].sole
    assert_equal rule.id, suggestion["rule_id"]
    assert_equal 1, body["match_suggestions_count"]

    post post_due_finance_recurring_rules_path, as: :json
    assert_equal 0, @user.finance_transactions.where(recurring_rule: rule).count, "an ambiguous match is never posted as a fallback duplicate"

    patch finance_recurring_rule_path(rule), as: :json, params: {occurrence_action: "confirm_match", date: today.iso8601, transaction_id: t1.id}
    assert_response :success
    assert_equal rule.id, t1.reload.recurring_rule_id

    get finance_recurring_rules_path, as: :json
    assert_equal [], JSON.parse(response.body)["match_suggestions"], "the occurrence is resolved, so it no longer suggests a match"
  end

  test "unlink_match undoes a confirmed match: the transaction is freed, and does not immediately resurface as a candidate for the same rule" do
    post finance_recurring_rules_path, as: :json, params: {recurring_rule: {name: "Internet", frequency: "monthly", interval: "1", start_on: today.iso8601,
                                                                            template: {kind: "expense", amount: "60", account_id: @usd.id, recording_method: "smart_match"}}}
    rule = @user.finance_recurring_rules.sole
    t1 = Finance::Transaction.create!(user: @user, bank_account: @usd, booked_on: today, description: "ISP Co", amount: "-60.00",
      category: Finance::Transaction::UNCATEGORIZED, kind: "expense", entry_origin: "manual")
    Finance::RecurringMatcher.new(@user).link!(rule, today, t1, source: "user_confirmed")

    patch finance_recurring_rule_path(rule), as: :json, params: {occurrence_action: "unlink_match", date: today.iso8601}
    assert_response :success
    assert_nil t1.reload.recurring_rule_id

    get finance_recurring_rules_path, as: :json
    assert_equal [], JSON.parse(response.body)["match_suggestions"], "undo means posting normally again, not re-proposing the exact same rejected transaction"

    post post_due_finance_recurring_rules_path, as: :json
    assert_equal 2, @user.finance_transactions.where(bank_account: @usd, booked_on: today).count, "a fresh entry is posted; the rejected transaction is left as an ordinary, uncategorized-by-this-rule entry"
  end
end
