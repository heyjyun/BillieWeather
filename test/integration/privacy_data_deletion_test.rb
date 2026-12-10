require "test_helper"
require_relative "../support/billie_method_stub"

class PrivacyDataDeletionTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieMethodStub

  PASSWORD = "Gr33nCloud!Rain&2026"

  setup do
    @user = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    seed_finance(@user, "4")
    @other = create(:onboarded_user)
    @other_transaction = seed_finance(@other, "5")
  end

  # Gives a person one record in every finance table and returns one of their transactions.
  def seed_finance(user, digit)
    Finance::Profile.create!(user: user, currency: "USD", cash_on_hand: "10.00", tax_country: "United States")
    account = Finance::BankAccount.create!(user: user, identity_key: digit * 64, bank_name: "Chase", name: "Checking", last4: "1234", kind: "cash")
    statement = Finance::Statement.create!(user: user, bank_account: account, filename: "s.csv", currency: "USD", sha256: digit * 64, transaction_count: 1)
    Finance::StatementDraft.create!(user: user, bank_account: account, filename: "d.pdf", sha256: digit * 64, currency: "USD",
      rows: [{"description" => "Draft row", "booked_on" => Date.current.iso8601, "amount" => "-1.00"}], expires_at: 10.minutes.from_now)
    Finance::MerchantRule.create!(user: user, merchant_key: "coffee bar", category: "Food & dining")
    Finance::Category.create_for!(user, name: "Pets")
    Finance::CustomCategory.create!(user: user, name: "Pets") # legacy table, still cleared
    Finance::CategoryProposal.create!(user: user, parent_name: "Pets", name: "Vet", payload: {"transaction_ids" => [], "texts" => []})
    Finance::Insight.create!(user: user, source: "rules", content: {"summary" => "x"}, generated_at: Time.current)
    # The global Ask Billie conversation history is financial data too.
    Finance::AssistantMessage.create!(user: user, role: "user", content: "Will I run out of cash next month?", page: "forecast")
    # Command-bar history and undo data (Finance::SmartCommand) are financial data too.
    Finance::CommandExecution.create!(user: user, idempotency_key: "privacy-#{digit * 8}", action_id: "transactions.exclude", request_digest: digit * 64, undo_payload: {"field" => "excluded", "rows" => []})
    entry = Finance::Transaction.create!(user: user, statement: statement, booked_on: Date.current, description: "Coffee bar", amount: "-4.00", category: "Food & dining", category_source: "ai")
    user.with_lock { Finance::Knowledge.discover(user, entry, Finance::CategoryTree.new(user)) }
    # The manual-bookkeeping tables (finance-domain-spec §3) are financial data too.
    refund = Finance::Transaction.create!(user: user, bank_account: account, entry_origin: "manual", booked_on: Date.current, description: "Coffee refund", amount: "1.00", kind: "refund", category: "Food & dining")
    Finance::TransactionLink.create!(user: user, link_type: "refund_of", from_transaction: refund, to_transaction: entry, amount: "1.00")
    Finance::AuditEvent.record!(user: user, action: "create", subject: refund, changes: {"amount" => [nil, "1.00"]})
    Finance::OrganizeRun.create!(user: user)
    project = Finance::Project.create!(user: user, name: "Trip")
    budget = Finance::Budget.create!(user: user, period: "month", amount: "100.00")
    Finance::BudgetTemplate.from_budget(budget).update!(name: "Synthetic template")
    Finance::RecurringRule.create!(user: user, name: "Rent", frequency: "monthly", start_on: Date.current, template: {})
    Finance::Merchant.create!(user: user, name: "Coffee bar")
    tag = Finance::Tag.create!(user: user, name: "work")
    Finance::AccountTag.create!(bank_account: account, tag: tag)
    Finance::CryptoHolding.create!(bank_account: account, crypto_asset_id: "btc", quantity: "0.00000001")
    Finance::AccountCategory.create!(user: user, name: "Private accounts")
    Finance::UserInstitution.create!(user: user, name: "Local institution")
    rule = Finance::TagRule.create!(user: user, tag: tag, bank_account: account)
    Finance::TagRuleSuppression.create!(user: user, tag_rule: rule, finance_transaction: entry)
    Finance::CategorySetting.create!(user: user, name: "Pets", category_kind: "expense")
    Finance::Book.default_for(user)
    # Receipt capture (migration 20261117000100) is financial data too: a receipt, its suggested
    # match to the purchase and a Shortcut capture token.
    receipt = Finance::Receipt.create!(user: user, bank_account: account, source: "manual", merchant_name: "Coffee bar", total: "4.00", currency: "USD")
    Finance::ReceiptMatch.create!(user: user, receipt: receipt, finance_transaction: entry, level: "probable", score: 70, status: "suggested", decided_by: "auto")
    Finance::CaptureToken.issue!(user: user, name: "Synthetic Shortcut")
    # Receivables (docs/architecture/receivables-risk.md): a customer, an invoice and a payment.
    customer = Finance::ReceivableCustomer.create!(user: user, name: "Synthetic client")
    invoice = Finance::ReceivableInvoice.create!(user: user, customer: customer, amount: "50.00", currency: "USD", issued_on: Date.current - 10, due_on: Date.current)
    invoice.record_payment!(amount: "10.00", received_on: Date.current)
    # Fixed Assets (docs/architecture/fixed-assets.md): an asset with its own category, a valuation, a linked
    # loan account, an expected cost and a linked transaction.
    category = Finance::FixedAssetCategory.create!(user: user, base_category: "real_estate", name: "Synthetic rentals")
    asset = Finance::FixedAsset.create!(user: user, name: "Synthetic flat", category: "real_estate", custom_category: category, currency: "USD", purchase_price: "100000.00")
    asset.valuations.create!(user: user, amount: "120000.00", valued_on: Date.current - 1)
    loan = Finance::BankAccount.create!(user: user, manual: true, name: "Synthetic mortgage", account_type: "loan", currency: "USD", opening_balance: "-50000.00")
    asset.liability_links.create!(user: user, bank_account: loan)
    asset.cash_flows.create!(user: user, kind: "insurance", amount: "300.00", frequency: "annually")
    asset.transaction_links.create!(user: user, entry: refund, role: "income")
    # Fixed-asset list preferences and Financing (loan terms on the mortgage, one saved scenario).
    Finance::FixedAssetPreference.create!(user: user, columns: ["name"])
    Finance::LoanTerms.create!(user: user, bank_account: loan, lender: "Synthetic Bank", loan_type: "mortgage")
    Finance::FinancingScenario.create!(user: user, name: "Synthetic payoff", tool: "early_payoff", inputs: {"principal" => "50000"})
    # Unified multi-currency ledger (docs/architecture/multi-currency-ledger.md): a foreign purchase settled by a
    # statement row, its subledgers, a card, a display preference and a posted journal entry.
    card = Finance::BankAccount.create!(user: user, manual: true, name: "Synthetic card", account_type: "credit_card", currency: "USD")
    instrument = Finance::PaymentInstrument.create!(user: user, bank_account: card, instrument_type: "physical_card", last4: "4242")
    # Structured credit line (docs/architecture/nl-intelligence-engine.md): its profile and the card linked to it.
    profile = Finance::CreditFacilityProfile.create!(user: user, bank_account: card, shared: true, available_credit: "900.00", available_credit_on: Date.current,
      outstanding_status: "unknown", installment_status: "present", source: "text")
    Finance::CreditFacilityInstrument.create!(user: user, profile: profile, payment_instrument: instrument, currency_code: "USD")
    # Billie Command conversation memory: an answer amount a follow-up could refer to.
    BillieCommand::Turn.create!(user: user, conversation_id: SecureRandom.uuid, position: 1, kind: "ANSWER", facts: {"answers" => [{"metric" => "spending", "amount" => "10.80"}]},
      expires_at: 10.minutes.from_now)
    Finance::AccountDisplayPreference.set!(user: user, account: card, mode: "multi")
    foreign = Finance::Transaction.create!(user: user, bank_account: card, entry_origin: "manual", booked_on: Date.current, description: "Synthetic shop",
      amount: "-10.00", source_currency: "EUR", kind: "expense", category: "Food & dining")
    row = Finance::Transaction.create!(user: user, statement: statement, bank_account: card, booked_on: Date.current, description: "SYNTHETIC SHOP", amount: "-10.80", category: "Food & dining")
    Finance::Settlements::Recorder.attach!(transaction: foreign, amount: "-10.80", currency: "USD", on: Date.current, source_row: row)
    book = Finance::Book.default_for(user)
    Finance::Accounting::Poster.new(book).post_opening_balance(loan)
    # Tax Department (docs/architecture/tax-department.md): the workspace and one revision of its history.
    Tax::WorkspaceStore.new(user).update(action: "privacy_seed") { |ws| Tax::Profile.new(ws, tax_year: Date.current.year).set!("income.employment", true, source: "user_input") }
    project && entry
  end

  def finance_counts(user)
    Finance::DataDeletion::MODELS.to_h { |model| [model.table_name, model.where(user_id: user.id).count] }
  end

  test "settings show just two buttons; the explanations and forms live in dialogs that start closed" do
    sign_in @user
    get finance_settings_category_path("privacy"), params: {locale: "en"}
    assert_response :success
    assert_select "#settings-privacy > .bw-privacy-buttons button[data-dialog-open]", count: 2
    assert_select "#settings-privacy > .bw-privacy-buttons button[data-dialog-open='privacy-delete-data-dialog']", text: "Delete my financial data"
    assert_select "#settings-privacy > .bw-privacy-buttons button[data-dialog-open='privacy-delete-account-dialog']"
    # Nothing long is shown on the page itself: every list and form is inside a closed dialog.
    assert_select "#settings-privacy > p", count: 0
    assert_select "#settings-privacy > .bw-privacy-action", count: 0
    assert_select "#settings-privacy dialog[open]", count: 0
    assert_select "dialog#privacy-delete-data-dialog form[action='#{finance_financial_data_path}']"
    assert_select "dialog#privacy-delete-account-dialog form[action='#{user_registration_path}']"
    assert_equal "settings-privacy", css_select("main section.bw-panel").last["id"], "privacy is the last section"
  end

  test "settings explain both actions, warn to export first and link to the export" do
    show_in_sidebar!(@user, "reports") # the export lives in Reports, an optional module
    sign_in @user
    get finance_settings_category_path("privacy")
    assert_response :success
    assert_select "#settings-privacy" do
      assert_select "a[href='#{finance_report_path}']"
      assert_select "form[action='#{finance_financial_data_path}'] input[name='_method'][value=delete]"
      assert_select "form[action='#{user_registration_path}'] input[name='_method'][value=delete]"
      assert_select "form[action='#{user_registration_path}'] input[name='user[current_password]'][required]"
      assert_select "input[name='financial_data[confirm_email]'][required]"
    end
    assert_includes response.body, "not erased immediately"
    get finance_settings_category_path("privacy"), params: {locale: "ja"}
    assert_no_match(/translation_missing|Translation missing/, response.body)
    get finance_report_path
    assert_module_page("reports")
  end

  test "financial data is not deleted without the typed email" do
    sign_in @user
    assert_no_difference -> { Finance::Transaction.count } do
      delete finance_financial_data_path, params: {financial_data: {confirm_email: "wrong@example.com"}}
    end
    assert_redirected_to finance_settings_category_path("privacy", anchor: "settings-privacy")
    assert_includes flash[:alert], "doesn't match"
    delete finance_financial_data_path
    delete finance_financial_data_path, params: {financial_data: {confirm_email: [@user.email]}}
    assert finance_counts(@user).values.all?(&:positive?)
  end

  test "deleting financial data removes every finance record but keeps the login and other people's data" do
    sign_in @user
    other_before = finance_counts(@other)
    delete finance_financial_data_path, params: {financial_data: {confirm_email: " #{@user.email.upcase} ", current_password: PASSWORD}}
    assert_redirected_to finance_settings_category_path("privacy", anchor: "settings-privacy")
    assert_equal "Your financial data has been deleted. Your account is still active.", flash[:notice]

    assert finance_counts(@user).values.all?(&:zero?), finance_counts(@user).inspect
    assert User.exists?(@user.id)
    assert @user.reload.valid_password?(PASSWORD)
    assert_equal 1, @user.teams.count
    assert_equal other_before, finance_counts(@other)
    assert Finance::Transaction.exists?(@other_transaction.id)

    get finance_dashboard_path
    assert_response :success, "the app starts fresh with a new empty profile"
    assert_equal BigDecimal(0), Finance::Profile.find_by!(user: @user).cash_on_hand
  end

  test "financial data deletion is all or nothing" do
    sign_in @user
    # Insights are deleted after transactions, so this proves earlier deletes are rolled back.
    failing = ->(*) { raise ActiveRecord::StatementInvalid, "simulated" }
    stub_method(Finance::Insight, :where, failing) do
      delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email, current_password: PASSWORD}}
    end
    assert_includes flash[:alert], "Nothing was removed"
    assert finance_counts(@user).values.all?(&:positive?)
  end

  test "signed-out visitors cannot delete anything" do
    assert_no_difference -> { Finance::Transaction.count } do
      delete finance_financial_data_path, params: {financial_data: {confirm_email: @user.email, current_password: PASSWORD}}
    end
    assert_redirected_to new_user_session_path
    assert_no_difference -> { User.count } do
      delete user_registration_path, params: {user: {confirm_email: @user.email, current_password: PASSWORD}}
    end
  end

  test "account deletion needs the typed email and the current password" do
    sign_in @user
    assert_no_difference -> { User.count } do
      delete user_registration_path
      delete user_registration_path, params: {user: {confirm_email: @user.email, current_password: "wrong"}}
      delete user_registration_path, params: {user: {confirm_email: "x@example.com", current_password: PASSWORD}}
    end
    assert_redirected_to finance_settings_category_path("privacy", anchor: "settings-privacy")
    assert finance_counts(@user).values.all?(&:positive?)
  end

  test "deleting the account removes the user, their finance data and personal team, then signs out" do
    team = @user.teams.sole
    Invitation.create!(team: team, email: "pending@example.com", from_membership: @user.memberships.sole, membership: Membership.new(team: team, user_email: "pending@example.com"))
    other_before = finance_counts(@other)
    sign_in @user

    delete user_registration_path, params: {user: {confirm_email: @user.email, current_password: PASSWORD}}
    assert_redirected_to billie_home_path
    assert_equal "Your account and financial data have been deleted.", flash[:notice]
    refute User.exists?(@user.id)
    assert finance_counts(@user).values.all?(&:zero?)
    refute Team.exists?(team.id)
    refute Membership.where(team_id: team.id).exists?
    refute Invitation.where(team_id: team.id).exists?
    assert_equal other_before, finance_counts(@other)
    assert User.exists?(@other.id)

    get finance_dashboard_path
    assert_redirected_to new_user_session_path
  end

  test "accounts sharing a team with someone else are not deleted" do
    team = @user.teams.sole
    Membership.create!(team: team, user: @other, role_ids: [], user_email: @other.email)
    sign_in @user
    get finance_settings_category_path("privacy")
    assert_select "#privacy-account-blocked", text: /share the team/
    assert_select "form[action='#{user_registration_path}']", count: 0

    assert_no_difference -> { User.count } do
      delete user_registration_path, params: {user: {confirm_email: @user.email, current_password: PASSWORD}}
    end
    assert_includes flash[:alert], "share the team"
    assert Team.exists?(team.id)
    assert finance_counts(@user).values.all?(&:positive?)
  end

  # Before 2026-12-10 a Google-linked account was deleted by the typed email alone. Now it needs a proof
  # (test/integration/sensitive_action_reauthentication_test.rb covers the Google confirmation itself).
  test "Google-linked accounts are not deleted by the typed email alone" do
    @user.update_columns(google_uid: "google-subject-delete")
    sign_in @user
    delete user_registration_path, params: {user: {confirm_email: @user.email}}
    assert User.exists?(@user.id)
    assert_equal I18n.t("billie.reauth.required"), flash[:alert]
    delete user_registration_path, params: {user: {confirm_email: @user.email, current_password: PASSWORD}}
    refute User.exists?(@user.id)
  end

  test "Bullet Train's user and team endpoints cannot delete someone else" do
    sign_in @user
    other_team = @other.teams.sole
    assert_no_difference -> { User.count } do
      delete "/account/users/#{@other.id}"
    rescue AbstractController::ActionNotFound, ActiveRecord::RecordNotFound, CanCan::AccessDenied
      nil
    end
    assert_no_difference -> { Team.count } do
      delete "/account/teams/#{other_team.id}"
    rescue ActiveRecord::RecordNotFound, CanCan::AccessDenied
      nil
    end
    assert User.exists?(@other.id)
    assert_equal other_team, @other.teams.sole
  end
end
