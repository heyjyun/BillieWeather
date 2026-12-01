require "test_helper"
require "stringio"

# Finance::ImportBatch: many statements as one import. Rows, categories, duplicate verdicts, links and the
# balance equal importing the same files one by one; the per-person reads and the follow-up happen once.
class Finance::ImportBatchTest < ActiveSupport::TestCase
  NamedIO = Class.new(StringIO) { attr_accessor :original_filename }

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.create!(user: @user, currency: "USD")
  end

  def files
    {
      "2026-09" => "Date,Description,Amount,Balance\n2026-09-01,Salary ACME,3000.00,3000.00\n2026-09-03,Starbucks Store 12,-5.40,2994.60\n2026-09-05,Zylo Gadget,-20.00,2974.60\n",
      # An overlapping export: the first row repeats September's last row (skipped as a duplicate); the
      # same merchant written differently on the same day and amount is kept for review.
      "2026-10" => "Date,Description,Amount,Balance\n2026-09-05,Zylo Gadget,-20.00,2974.60\n2026-09-03,STARBUCKS STORE 99,-5.40,2969.20\n2026-10-02,Rent October,-1200.00,1769.20\n",
      "2026-11" => "Date,Description,Amount,Balance\n2026-11-02,Rent November,-1200.00,569.20\n2026-11-04,Zylo Gadget,-20.00,549.20\n"
    }
  end

  def upload(name, csv)
    NamedIO.new(csv).tap { |file| file.original_filename = "#{name}.csv" }
  end

  def state(user)
    {rows: Finance::Transaction.where(user_id: user.id).order(:booked_on, :original_description, :amount)
      .pluck(:booked_on, :original_description, :amount, :category, :kind, :category_source, :tax_review).map { |row| row.map(&:to_s) },
     links: Finance::TransactionLink.where(user_id: user.id).count,
     statements: Finance::Statement.where(user_id: user.id).order(:filename).pluck(:filename, :transaction_count),
     balance: Finance::Profile.find_by(user_id: user.id).slice(:current_balance, :balance_source, :balance_as_of).transform_values(&:to_s)}
  end

  def import_all(user, account, batch: nil)
    files.map do |name, csv|
      Finance::StatementImporter.new(user: user, file: upload(name, csv), currency: "USD", bank_account: account, batch: batch,
        closing_balance: csv.lines.last.split(",").last.strip, closing_balance_on: Date.iso8601("#{name}-28")).call
    end
  end

  test "a batch leaves exactly the rows, categories, links and balance of one-by-one imports, with far fewer queries" do
    one_by_one = @user
    batched = create(:onboarded_user, usage_region: "US")
    Finance::Profile.create!(user: batched, currency: "USD")
    accounts = [one_by_one, batched].map { |user| Finance::BankAccount.create!(user: user, manual: true, name: "Synthetic checking", account_type: "checking") }

    queries = ->(&block) {
      count = 0
      counter = ->(*, payload) { count += 1 unless payload[:name] == "SCHEMA" }
      ActiveSupport::Notifications.subscribed(counter, "sql.active_record", &block)
      count
    }
    single = queries.call { ActiveRecord::Base.transaction { import_all(one_by_one, accounts[0]) } }
    batch = Finance::ImportBatch.new(user: batched)
    bulk = queries.call { ActiveRecord::Base.transaction { import_all(batched, accounts[1], batch: batch).tap { batch.finish! } } }

    assert_equal state(one_by_one), state(batched)
    assert_equal 1, Finance::TransactionLink.where(user_id: batched.id, link_type: "duplicate_of", status: "suggested").count, "the near match is kept for review"
    assert_equal 7, Finance::Transaction.where(user_id: batched.id).count, "the overlapping row is skipped"
    assert_equal 3, batch.statements
    assert_operator bulk, :<, single, "batched #{bulk} queries vs #{single}"
  end

  test "the follow-up runs once, at finish" do
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Synthetic checking", account_type: "checking")
    calls = 0
    original = Finance::Categorizer.method(:recategorize_uncategorized!)
    Finance::Categorizer.define_singleton_method(:recategorize_uncategorized!) do |**options|
      calls += 1
      original.call(**options)
    end
    begin
      batch = Finance::ImportBatch.new(user: @user)
      ActiveRecord::Base.transaction do
        import_all(@user, account, batch: batch)
        assert_equal 0, calls
        batch.finish!
      end
    ensure
      Finance::Categorizer.define_singleton_method(:recategorize_uncategorized!, original)
    end
    assert_equal 1, calls
    assert_equal "statement", Finance::Profile.find_by(user_id: @user.id).balance_source
  end

  test "a batch never reads another person's rows" do
    other = create(:onboarded_user, usage_region: "US")
    other_account = Finance::BankAccount.create!(user: other, manual: true, name: "Other", account_type: "checking")
    Finance::Profile.create!(user: other, currency: "USD")
    Finance::StatementImporter.new(user: other, file: upload("2026-09", files["2026-09"]), currency: "USD", bank_account: other_account).call
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Synthetic checking", account_type: "checking")
    batch = Finance::ImportBatch.new(user: @user)
    ActiveRecord::Base.transaction do
      Finance::StatementImporter.new(user: @user, file: upload("2026-09", files["2026-09"]), currency: "USD", bank_account: account, batch: batch).call
      batch.finish!
    end
    assert_equal 3, Finance::Transaction.where(user_id: @user.id).count, "the other person's identical rows are not duplicates of mine"
    assert_equal 0, Finance::TransactionLink.where(user_id: @user.id).count
  end
end
