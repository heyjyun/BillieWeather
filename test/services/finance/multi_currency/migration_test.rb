require "test_helper"

# Backfill and verification of existing data (docs/architecture/multi-currency-ledger.md §8).
class FinanceMultiCurrencyMigrationTest < ActiveSupport::TestCase
  M = Finance::Amounts::Migration

  setup do
    @user = create(:user)
    @day = Date.new(2026, 10, 1)
    @checking = Finance::BankAccount.create!(user: @user, manual: true, name: "Checking", currency: "USD", account_type: "checking", opening_balance: 1000)
    @card = Finance::BankAccount.create!(user: @user, manual: true, name: "Card", currency: "CNY", account_type: "credit_card")
    Finance::Fx::Portfolio::Pocket.create!(bank_account: @checking, currency: "EUR", amount: 200, observed_on: @day)
    # Rows as they exist before the migration: every lifecycle column at its default.
    insert = ->(account, amount, currency, origin) do
      Finance::Transaction.insert_all!([{user_id: @user.id, bank_account_id: account.id, booked_on: @day, description: "row", original_description: "row",
                                         amount: amount, source_currency: currency, kind: "expense", category: "Uncategorized", entry_origin: origin,
                                         created_at: Time.current, updated_at: Time.current}])
    end
    insert.call(@checking, -40, "USD", "manual")
    insert.call(@checking, -10, "USD", "manual")
    insert.call(@card, -300, "CNY", "manual")
    insert.call(@card, -20, "USD", "manual") # a legacy row whose currency differs from its account
    @legacy = [@checking, @card].to_h { |a| [a.id, M.legacy_balance(a)] }
  end

  test "backfill is deterministic and idempotent and never changes a same-currency balance" do
    first = M.backfill!(user_ids: [@user.id])
    assert_equal({primary: 2, observation: 1, posting: 1, originals: 4}, first.slice(:primary, :observation, :posting, :originals))
    second = M.backfill!(user_ids: [@user.id])
    assert_equal 0, second[:primary] + second[:observation] + second[:posting] + second[:originals]
    codes = Finance::AccountCurrencyLedger.where(user_id: @user.id).order(:bank_account_id, :currency_code).pluck(:bank_account_id, :currency_code, :origin)
    assert_equal [[@checking.id, "EUR", "observation"], [@checking.id, "USD", "primary"], [@card.id, "CNY", "primary"], [@card.id, "USD", "posting"]], codes
    assert_equal @legacy[@checking.id], @checking.reload.balance
    assert_equal BigDecimal(950), @checking.balance
  end

  test "verification explains every difference and reports it" do
    M.backfill!(user_ids: [@user.id])
    report = M.verify(user_ids: [@user.id])
    assert report[:ok], report.inspect
    assert_equal 1, report[:unchanged]
    card = report[:explained].sole
    assert_equal [@card.id, "-320.0", "-300.0", "-20.0"], card.values_at(:account_id, :legacy, :native, :other_currency_rows)
    assert_equal({"CNY" => BigDecimal("-300"), "USD" => BigDecimal("-20")}, @card.native_balances.to_h { |b| [b[:currency], b[:amount]] })
  end

  test "imported rows keep an unknown original; nothing is inferred from market rates" do
    statement = Finance::Statement.create!(user: @user, filename: "s.csv", currency: "CNY", sha256: "a" * 64, transaction_count: 1, bank_account: @card)
    Finance::Transaction.insert_all!([{user_id: @user.id, statement_id: statement.id, bank_account_id: @card.id, booked_on: @day, description: "POS",
                                       original_description: "POS", amount: -725, kind: "expense", category: "Uncategorized", entry_origin: "import", created_at: Time.current, updated_at: Time.current}])
    M.backfill!(user_ids: [@user.id])
    row = Finance::Transaction.find_by!(statement_id: statement.id)
    assert_nil row.original_amount
    assert_nil row.original_currency
    assert_nil row.settled_amount
  end

  test "the migration is additive: defaults keep the existing meaning" do
    columns = Finance::Transaction.columns_hash
    assert_equal "posted", columns["bank_posting_status"].default
    assert_equal "not_required", columns["settlement_status"].default
    assert columns["original_amount"].null
    migration = Rails.root.join("db/migrate/20261202150000_unified_multi_currency_ledger.rb").read
    refute_match(/\b(drop_table|remove_column|rename_column|change_column|execute)\b/, migration)
  end

  test "cross-tenant verification only reads the requested owner" do
    other = create(:user)
    Finance::BankAccount.create!(user: other, manual: true, name: "x", currency: "USD", account_type: "checking", opening_balance: 5)
    assert_equal 2, M.verify(user_ids: [@user.id])[:accounts]
  end
end
