require "application_system_test_case"

# Permanent release-quality gate (owner-authorized 2026-12-03, after the Recurring & Bills blank-page
# incident: 53f3c54d/35d8304f/2363faa3). Runs against the real committed public/*.js bundles (this is
# a browser, not a unit test with mocked JS), signed in, for empty and for populated/multi-currency
# ledgers, across every existing React-backed financial module. Catches: a stale bundle shipping with
# working source (ops/check_bundle_freshness.py catches that one separately at release time); the
# Rails fallback never getting replaced by the real hydrated content; and any uncaught JS exception
# along the way. The frontend-level complement — what each mountX does when initialization itself
# throws — is clients/universal/test/webMountFallback.test.tsx.
module ReleaseGates
  class HydrationTest < ApplicationSystemTestCase
    setup do
      @user = create(:onboarded_user, usage_region: "US")
      login_as(@user, scope: :user)
    end

    def assert_hydrated(root_selector, fallback_selector: nil)
      assert_no_js_errors { visit yield }
      assert_selector root_selector, wait: 10
      assert_selector "#{root_selector} *", minimum: 1,
        wait: 10 # the mount actually produced content, not a bare empty container
      if fallback_selector
        fallback = find(fallback_selector, visible: :all)
        assert fallback[:hidden].present?, "expected #{fallback_selector} to be hidden once #{root_selector} took over"
      end
    end

    # --- Accounts & Assets (web/accounts.tsx -> public/accounts-table.js) ---

    test "accounts & assets hydrates past the Rails fallback with an empty ledger" do
      assert_hydrated("[data-accounts-root]", fallback_selector: "[data-accounts-fallback]") { finance_accounts_path }
    end

    test "accounts & assets hydrates with a populated, multi-currency ledger" do
      Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", custom_name: "Checking",
        account_type: "checking", currency: "USD", opening_balance: 1200)
      Finance::BankAccount.create!(user: @user, manual: true, name: "Travel wallet", custom_name: "Travel wallet",
        account_type: "cash", currency: "EUR", opening_balance: 280)
      assert_hydrated("[data-accounts-root]", fallback_selector: "[data-accounts-fallback]") { finance_accounts_path }
      within "[data-accounts-root]" do
        assert_text "Checking"
        assert_text "Travel wallet"
      end
    end

    # --- Recurring & Bills (web/recurring.tsx -> public/recurring-bills.js) ---

    test "recurring & bills hydrates past the Rails fallback with an empty ledger" do
      assert_hydrated("[data-recurring-root]", fallback_selector: "[data-recurring-fallback]") { finance_recurring_rules_path }
    end

    test "recurring & bills hydrates with a populated, multi-currency ledger" do
      usd = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
      eur = Finance::BankAccount.create!(user: @user, manual: true, name: "Euro wallet", account_type: "cash", currency: "EUR")
      Finance::Fx::Store.new.save(
        Finance::Fx::Snapshot.new(base: "USD", effective_on: @user.finance_today, rates: {"USD" => "1", "EUR" => "0.8"},
          provider: "Test", fetched_at: Time.current.iso8601),
        synchronized_at: Time.current
      )
      Finance::RecurringRule.create!(user: @user, name: "Rent", frequency: "monthly", interval: 1, start_on: @user.finance_today,
        template: {"kind" => "expense", "amount" => "1200.00", "account_id" => usd.id.to_s, "amount_kind" => "fixed"})
      Finance::RecurringRule.create!(user: @user, name: "Euro rent", frequency: "monthly", interval: 1, start_on: @user.finance_today,
        template: {"kind" => "expense", "amount" => "120.00", "account_id" => eur.id.to_s, "amount_kind" => "fixed"})

      assert_hydrated("[data-recurring-root]", fallback_selector: "[data-recurring-fallback]") { finance_recurring_rules_path }
      within "[data-recurring-root]" do
        assert_text "Rent"
        assert_text "Euro rent"
      end
    end

    # --- AI Insight (web/insights.tsx -> public/insights.js; no dedicated fallback wrapper, so this
    # just asserts the mount actually produced its tab navigation instead of leaving the container
    # empty or half-rendered) ---

    test "AI Insight hydrates with no transactions (zero-state)" do
      assert_hydrated("#insight-cards [class*=fic-tabs]") { finance_insights_path }
    end

    test "AI Insight hydrates with a populated, multi-currency ledger and a generated analysis" do
      usd = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", account_type: "checking", currency: "USD")
      Finance::BankAccount.create!(user: @user, manual: true, name: "Travel wallet", account_type: "cash", currency: "EUR", opening_balance: 280)
      3.times { |i|
        Finance::Transaction.create!(user: @user, bank_account: usd, entry_origin: "manual", kind: "expense",
          amount: -(42 + i), booked_on: @user.finance_today - i, description: "Groceries #{i}", category: "Food & dining", category_source: "user")
      }
      Finance::Insight.create!(user: @user, source: "rules", kind: "general", generated_at: Time.current,
        content: {"summary" => "Spending is steady.", "observations" => [{"title" => "Groceries", "body" => "Routine spending."}],
                  "actions" => [{"title" => "Review subscriptions", "body" => "Check for unused ones."}]})

      assert_hydrated("#insight-cards [class*=fic-tabs]") { finance_insights_path }
    end
  end
end
