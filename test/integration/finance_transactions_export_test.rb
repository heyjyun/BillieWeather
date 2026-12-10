require "test_helper"
require "csv"

# PWA-080: the Transactions page's CSV download is sent in pieces while the ledger is read, with the same bytes,
# headers that matter and filters as the original in-memory export; a search combined with a currency filter works.
class FinanceTransactionsExportTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:user)
    @profile = Finance::Profile.create!(user: @user)
    @eur = Finance::BankAccount.create!(user: @user, manual: true, name: "Euro card", account_type: "credit_card", currency: "EUR",
      opening_balance: 0, opening_balance_on: "2020-01-01", note: "Card note mentions groceries")
    statement = Finance::Statement.create!(user: @user, filename: "usd.csv", currency: "USD", sha256: "e" * 64, transaction_count: 1)
    rows = Array.new(1_205) do |i|
      {user_id: @user.id, booked_on: Date.new(2026, 3, 1) + (i % 200), description: (i % 6).zero? ? "=CMD|groceries #{i}" : "Groceries, \"aisle\" #{i}",
       original_description: "orig #{i}", amount: (i.even? ? "-12.30" : "4500"), category: "Groceries", tax_review: (i % 5).zero?,
       statement_id: i.even? ? statement.id : nil, entry_origin: i.even? ? "import" : "manual",
       bank_account_id: (i % 3).zero? ? @eur.id : nil, deleted_at: (i % 100 == 99) ? Time.current : nil}
    end
    Finance::Transaction.insert_all!(rows)
    other = create(:user)
    Finance::Transaction.create!(user: other, entry_origin: "manual", booked_on: "2026-03-02", description: "Groceries of another person", original_description: "x", amount: "1.00")
    sign_in @user
  end

  test "the download streams the original export's bytes" do
    get finance_transactions_path(format: :csv)
    assert_response :success
    assert_equal "text/csv; charset=utf-8", response.headers["Content-Type"]
    assert_match(/\Aattachment; filename="billieweather-transactions-\d{4}-\d{2}-\d{2}\.csv"/, response.headers["Content-Disposition"])
    assert_includes response.headers["Cache-Control"], "no-store"
    # The integration client adds a length after consuming the body. Inspect what the server sent.
    assert_nil controller.response.headers["Content-Length"]
    refute controller.response.stream.respond_to?(:to_ary)
    expected = reference(@user.finance_transactions.live, @profile.currency)
    assert_equal expected.b, response.body.b
    assert_equal 1_193, CSV.parse(response.body, headers: true).size
    assert_not_includes response.body, "another person"
  end

  test "filters still apply to the download" do
    get finance_transactions_path(format: :csv), params: {currency: "EUR", search: "groceries", start_date: "2026-03-01", end_date: "2026-04-30"}
    assert_response :success
    scope = Finance::OverviewData.in_currency(@user.finance_transactions.live, "EUR", @profile.currency)
      .where(booked_on: Date.new(2026, 3, 1)..Date.new(2026, 4, 30))
    expected = reference(scope, @profile.currency)
    assert_equal expected.b, response.body.b
    assert_equal 61, CSV.parse(response.body, headers: true).size
  end

  # The search matched an unqualified `note`, which the account table joined by the currency filter also has.
  test "a search combined with a currency filter lists the matching entries" do
    get finance_transactions_path, params: {currency: "EUR", search: "aisle\" 3"}
    assert_response :success
    assert_match(/aisle(&quot;|")\s3/, response.body)
    get finance_transactions_path(format: :csv), params: {currency: "EUR", search: "card note"}
    assert_response :success
    assert_equal 0, CSV.parse(response.body, headers: true).size, "an account's note is not an entry's note"
  end

  test "search folds widths while keeping normalized wildcard characters literal" do
    description = "ＢＯＸ％＿ connector"
    [description, "BOXAB plain connector"].each do |name|
      @user.finance_transactions.create!(entry_origin: "manual", booked_on: "2026-03-02",
        bank_account: @eur, description: name, original_description: name, amount: "-1.00")
    end
    ["box%_", "ＢＯＸ％＿"].each do |search|
      get finance_transactions_path(format: :csv), params: {currency: "EUR", search: search}
      assert_response :success
      assert_equal [description], CSV.parse(response.body, headers: true).map { |row| row.fetch("Description") }
    end
  end

  private

  # The original in-memory export (find_each with the list's preloads; rows in id order).
  def reference(scope, currency)
    CSV.generate do |rows|
      rows << ["Date", "Description", "Amount", "Currency", "Category", "Tax review", "Excluded"]
      scope.includes(:statement, :bank_account).find_each do |transaction|
        rows << [transaction.booked_on.iso8601, Finance::TransactionCsv.safe_text(transaction.description), transaction.amount.to_s("F"),
          transaction.statement&.currency || transaction.bank_account&.currency || currency, Finance::TransactionCsv.safe_text(transaction.category), transaction.tax_review, transaction.excluded]
      end
    end
  end
end
