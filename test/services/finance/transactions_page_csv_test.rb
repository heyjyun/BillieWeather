require "test_helper"
require "csv"

# PWA-080: the Transactions page CSV is produced while it is sent, in keyset batches, and must stay byte-identical
# to the original in-memory export. REFERENCE is that export as it was (find_each with the list's preloads; the
# list's newest-first order was ignored by find_each, so rows came in id order).
class Finance::TransactionsPageCsvTest < ActiveSupport::TestCase
  REFERENCE = lambda do |scope, currency|
    CSV.generate do |rows|
      rows << ["Date", "Description", "Amount", "Currency", "Category", "Tax review", "Excluded"]
      scope.find_each do |transaction|
        rows << [transaction.booked_on.iso8601, Finance::TransactionCsv.safe_text(transaction.description), transaction.amount.to_s("F"),
          transaction.statement&.currency || transaction.bank_account&.currency || currency, Finance::TransactionCsv.safe_text(transaction.category), transaction.tax_review, transaction.excluded]
      end
    end
  end

  setup do
    @user = create(:user)
    @eur = Finance::BankAccount.create!(user: @user, manual: true, name: "Euro card", account_type: "credit_card", currency: "EUR", opening_balance: 0, opening_balance_on: "2020-01-01")
    @jpy = Finance::BankAccount.create!(user: @user, manual: true, name: "Yen cash", account_type: "cash", currency: "JPY", opening_balance: 0, opening_balance_on: "2020-01-01")
    @statement = Finance::Statement.create!(user: @user, filename: "usd.csv", currency: "USD", sha256: "c" * 64, transaction_count: 1)
    @blank_statement = Finance::Statement.create!(user: @user, filename: "blank.csv", currency: "GBP", sha256: "d" * 64, transaction_count: 1)
    @blank_statement.update_column(:currency, "")
    texts = ["Corner shop", "=HYPERLINK(\"x\")", "+1 call", "Café, \"quoted\"", "line\nbreak", "  -minus", "東京 ラーメン", "＝full width", "@at", "plain"]
    amounts = %w[0.10 -1234.50 5 -0.01 99999.99 -7.25]
    rows = Array.new(2_345) do |i|
      {user_id: @user.id, booked_on: Date.new(2026, 1, 1) + (i * 37 % 365), description: "#{texts[i % texts.size]} #{i}", original_description: "orig #{i}",
       amount: amounts[i % amounts.size], category: (i % 13).zero? ? "=SUM(A1)" : "Groceries", tax_review: (i % 7).zero?, excluded: (i % 11).zero?,
       statement_id: [@statement.id, @blank_statement.id, nil, nil][i % 4], entry_origin: i % 4 < 2 ? "import" : "manual",
       bank_account_id: [nil, @eur.id, @jpy.id, nil, @eur.id][i % 5],
       note: (i % 9).zero? ? "kept note #{i}" : nil, deleted_at: (i % 50 == 49) ? Time.current : nil}
    end
    Finance::Transaction.insert_all!(rows)
    other = create(:user)
    Finance::Transaction.create!(user: other, entry_origin: "manual", booked_on: "2026-02-01", description: "Other person's row", original_description: "x", amount: "1.00")
  end

  def list_scope
    @user.finance_transactions.live.includes(:statement, :bank_account, :merchant, :project, :tags).order(booked_on: :desc, id: :desc)
  end

  def streamed(scope, **options)
    Finance::TransactionsPageCsv.new(scope, currency: "CHF", **options).chunks.to_a.join
  end

  test "the streamed file is byte-identical to the in-memory export across batches" do
    expected = REFERENCE.call(list_scope, "CHF")
    assert_operator expected.lines.size, :>, 2_000
    [1, 7, 1_000, 2_297, 5_000].each do |batch_size|
      assert_equal expected.b, streamed(list_scope, batch_size: batch_size).b, "batch size #{batch_size}"
    end
    filtered = Finance::OverviewData.in_currency(list_scope, "EUR", "USD").where(tax_review: true)
    assert_equal REFERENCE.call(filtered, "CHF").b, streamed(filtered, batch_size: 4).b
    assert_includes expected, "'=HYPERLINK"
    assert_not_includes expected, "Other person's row"
  end

  test "rows are read one batch at a time, with two currency lookups per batch and no preloads" do
    statements = []
    subscriber = ActiveSupport::Notifications.subscribe("sql.active_record") { |*, payload| statements << payload[:sql] unless payload[:name] == "SCHEMA" }
    chunks = Finance::TransactionsPageCsv.new(list_scope, currency: "CHF", batch_size: 1_000).chunks
    assert_equal "Date,Description,Amount,Currency,Category,Tax review,Excluded\n", chunks.next
    assert_empty statements, "nothing is read before the first batch is asked for"
    assert_equal 1_000, CSV.parse(chunks.next).size # second piece: the first batch
    assert_equal 3, statements.size # the batch, its statements' and its accounts' currencies

    statements.clear
    pieces = chunks.rewind.to_a
    assert_equal [1, 1_000, 1_000, 299], pieces.map { |piece| CSV.parse(piece).size } # header, then the 2,299 live rows
    assert_equal 3, statements.count { |sql| sql.include?(%(FROM "finance_transactions")) }
    assert_equal 3, statements.count { |sql| sql.include?(%(FROM "finance_statements")) }
    assert_equal 3, statements.count { |sql| sql.include?(%(FROM "finance_bank_accounts")) }
    assert_equal 9, statements.size
  ensure
    ActiveSupport::Notifications.unsubscribe(subscriber)
  end
end
