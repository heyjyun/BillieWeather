require "test_helper"

# Reconciliation › Bank settlements (docs/architecture/multi-currency-ledger.md §5): a person confirms or rejects a
# suggested bank row, records the bank amount by hand, or posts an entry as entered. Owner-scoped.
class FinanceBankSettlementsTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  setup do
    @user = create(:user)
    @day = Date.current
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "CNY" => "7.2"}, provider: "Fixture",
      effective_on: @day - 3, fetched_at: ((@day - 3).to_time.utc + 3600).iso8601), synchronized_at: Time.now.utc)
    @card = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB Credit", currency: "CNY", account_type: "credit_card", opening_balance: 0)
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |p| p.currency = "CNY" }.update!(currency: "CNY")
    sign_in @user
  end

  def purchase(user: @user, account: @card)
    Finance::Transaction.create!(user: user, bank_account: account, booked_on: @day - 5, description: "AMAZON MKTPLACE", amount: -100,
      source_currency: "USD", kind: "expense", category: "Shopping", entry_origin: "manual")
  end

  test "an entry awaiting the bank is listed and takes the bank amount by hand" do
    entry = purchase
    get finance_reconciliation_path
    assert_response :success
    assert_select "#awaiting-settlement-#{entry.id}"
    post finance_relationship_decision_path, params: {settlement_entry: entry.id, decision: "record", settled_amount: "725.00", settled_currency: "CNY", settled_on: (@day - 2).iso8601}
    assert_redirected_to finance_reconciliation_path(anchor: "bank-settlements")
    entry.reload
    assert_equal ["settled", BigDecimal("-725"), "CNY"], [entry.settlement_status, entry.settled_amount, entry.settled_currency]
    assert_equal BigDecimal("-725"), @card.reload.balance
    get finance_reconciliation_path
    assert_select "#awaiting-settlement-#{entry.id}", false
    assert_select "#bank-settlements button", text: I18n.t("billie.multi_currency.settlements.reverse")
  end

  test "bad input is refused with a message and records nothing" do
    entry = purchase
    post finance_relationship_decision_path, params: {settlement_entry: entry.id, decision: "record", settled_amount: "7.25e2", settled_currency: "CNY", settled_on: @day.iso8601}
    assert_equal I18n.t("billie.multi_currency.settlements.errors.invalid_amount"), flash[:alert]
    post finance_relationship_decision_path, params: {settlement_entry: entry.id, decision: "record", settled_amount: "725", settled_currency: "CNY", settled_on: "tomorrow"}
    assert_equal I18n.t("billie.multi_currency.settlements.errors.invalid_date"), flash[:alert]
    assert_equal 0, Finance::Settlement.where(user_id: @user.id).count
  end

  test "posting as entered and confirming or rejecting a suggestion" do
    entry = purchase
    post finance_relationship_decision_path, params: {settlement_entry: entry.id, decision: "as_entered"}
    assert_equal %w[posted not_required], [entry.reload.bank_posting_status, entry.settlement_status]

    a, b = purchase, purchase
    io = StringIO.new("Date,Description,Amount\n#{(@day - 3).iso8601},AMAZON,-720.00\n")
    io.define_singleton_method(:original_filename) { "s.csv" }
    Finance::StatementImporter.new(user: @user, file: io, currency: "CNY", bank_account: @card).call
    links = Finance::TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted", status: "suggested").order(:id).to_a
    assert_equal [a.id, b.id], links.map(&:from_transaction_id)
    get finance_reconciliation_path
    assert_select "#settlement-suggestion-#{links.first.id}"
    post finance_relationship_decision_path, params: {settlement_link: links.last.id, decision: "reject"}
    assert_equal "rejected", links.last.reload.status
    post finance_relationship_decision_path, params: {settlement_link: links.first.id, decision: "confirm"}
    assert_equal "settled", a.reload.settlement_status
    assert_equal "pending", b.reload.bank_posting_status
  end

  test "another person's entry or suggestion cannot be decided" do
    other = create(:user)
    account = Finance::BankAccount.create!(user: other, manual: true, name: "Other", currency: "CNY", account_type: "credit_card", opening_balance: 0)
    entry = purchase(user: other, account: account)
    post finance_relationship_decision_path, params: {settlement_entry: entry.id, decision: "as_entered"}
    assert_response :not_found
    assert_equal "pending", entry.reload.bank_posting_status
  end
end
