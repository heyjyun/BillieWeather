require "test_helper"

class BillieFinanceSignalTest < ActiveSupport::TestCase
  def connection = ActiveRecord::Base.connection

  def log(user) = connection.select_rows("SELECT domain, effect, account_key, period FROM finance_change_log WHERE user_id = #{user.id} ORDER BY id")

  test "the test database carries the signal of this version" do
    assert BillieFinanceSignal.installed?(connection), "run bin/rails db:test:prepare (the triggers are installed after the schema loads)"
    assert_equal :current, BillieFinanceSignal.install!(connection)
  end

  test "every finance table is classified on purpose" do
    tables = connection.tables.grep(/\Afinance_/)
    assert_empty tables - BillieFinanceSignal.classified, "new finance tables: add them to TOUCH, VIA or EXCLUDED in lib/billie_finance_signal.rb"
    assert_empty BillieFinanceSignal.classified - tables, "tables that no longer exist"
    assert_equal BillieFinanceSignal.classified.uniq.size, BillieFinanceSignal.classified.size, "a table is listed twice"
    BillieFinanceSignal::TOUCH.values.flatten.each { |table| assert connection.column_exists?(table, :user_id), "#{table} has no user_id" }
    BillieFinanceSignal::VIA.each do |table, (_, parent, column)|
      assert connection.column_exists?(table, column), "#{table}.#{column}"
      assert connection.column_exists?(parent, :user_id), "#{parent}.user_id"
    end
  end

  test "every transaction column is either a fact input or declared display-only" do
    columns = connection.columns("finance_transactions").map(&:name)
    listed = BillieFinanceSignal::TRANSACTION_FACT_COLUMNS + BillieFinanceSignal::TRANSACTION_DISPLAY_COLUMNS
    assert_empty columns - listed, "new finance_transactions columns: decide whether they change a materialized fact"
    assert_empty listed - columns
    assert_empty BillieFinanceSignal::TRANSACTION_FACT_COLUMNS & BillieFinanceSignal::TRANSACTION_DISPLAY_COLUMNS
  end

  test "ledger writes are recorded with their buckets, whatever the write path" do
    user = create(:user)
    Finance::Profile.find_or_create_by!(user: user)
    account = Finance::BankAccount.create!(user: user, name: "Signal", manual: true, account_type: "cash", currency: "USD")
    connection.execute("DELETE FROM finance_change_log WHERE user_id = #{user.id}")
    day = user.finance_today - 40
    moved = day + 35
    first, second = day.beginning_of_month, moved.beginning_of_month
    entry = Finance::Ledger.new(user).create(kind: "expense", amount: "4.50", booked_on: day, description: "Coffee", account_id: account.id)
    assert_includes log(user), ["ledger", "keys", account.id, first]

    connection.execute("DELETE FROM finance_change_log WHERE user_id = #{user.id}")
    Finance::Transaction.where(id: entry.id).update_all(description: "Flat white")
    assert_equal [["ledger", "touch", nil, nil]], log(user), "a display edit moves the revision only"

    connection.execute("DELETE FROM finance_change_log WHERE user_id = #{user.id}")
    Finance::Transaction.where(id: entry.id).update_all(booked_on: moved)
    assert_equal [["ledger", "keys", account.id, first], ["ledger", "keys", account.id, second], ["ledger", "touch", nil, nil]].sort_by(&:to_s), log(user).sort_by(&:to_s)

    connection.execute("DELETE FROM finance_change_log WHERE user_id = #{user.id}")
    connection.execute("DELETE FROM finance_transactions WHERE id = #{entry.id}")
    assert_equal [["ledger", "keys", account.id, second]], log(user)

    connection.execute("DELETE FROM finance_change_log WHERE user_id = #{user.id}")
    Finance::BankAccount.where(id: account.id).update_all(sort_order: 9)
    assert_equal [["ledger", "touch", nil, nil]], log(user)
    Finance::BankAccount.where(id: account.id).update_all(currency: "EUR")
    assert_includes log(user), ["ledger", "all", nil, nil]
  end

  test "other domains, child tables without user_id and cascades are recorded; unrelated tables are not" do
    user = create(:user)
    Finance::Profile.find_or_create_by!(user: user)
    account = Finance::BankAccount.create!(user: user, name: "Signal", manual: true, account_type: "cash", currency: "USD")
    connection.execute("DELETE FROM finance_change_log WHERE user_id = #{user.id}")
    connection.execute("INSERT INTO finance_currency_balances (bank_account_id, currency, amount, observed_on, created_at, updated_at) VALUES (#{account.id}, 'EUR', 5, '2026-01-01', now(), now())")
    assert_equal [["ledger", "touch", nil, nil]], log(user), "a child row is attributed to the owner of its parent"

    connection.execute("DELETE FROM finance_change_log WHERE user_id = #{user.id}")
    Finance::Tag.create!(user: user, name: "signal")
    assert_equal [["classification", "touch", nil, nil]], log(user)

    connection.execute("DELETE FROM finance_change_log WHERE user_id = #{user.id}")
    Finance::AuditEvent.where(user_id: user.id).delete_all
    assert_empty log(user), "audit rows feed no figure"

    connection.execute("DELETE FROM finance_bank_accounts WHERE id = #{account.id}")
    assert_includes log(user), ["ledger", "touch", nil, nil], "the cascade to finance_currency_balances fired its trigger"
  end

  test "a rolled back write leaves no record" do
    user = create(:user)
    Finance::Profile.find_or_create_by!(user: user)
    connection.execute("DELETE FROM finance_change_log WHERE user_id = #{user.id}")
    ActiveRecord::Base.transaction(requires_new: true) do
      Finance::BankAccount.create!(user: user, name: "Gone", manual: true, account_type: "cash", currency: "USD")
      raise ActiveRecord::Rollback
    end
    assert_empty log(user)
  end

  test "TRUNCATE starts a new epoch" do
    before = Finance::Materialization.current_epoch
    connection.execute("TRUNCATE finance_tag_rule_suppressions")
    assert_operator Finance::Materialization.current_epoch, :>, before
  end

  test "a missing or disabled trigger is detected" do
    connection.execute("ALTER TABLE finance_tags DISABLE TRIGGER finance_mz_upd")
    assert_not BillieFinanceSignal.installed?(connection)
    connection.execute("ALTER TABLE finance_tags ENABLE TRIGGER finance_mz_upd")
    assert BillieFinanceSignal.installed?(connection)
    connection.execute("DROP TRIGGER finance_mz_del ON finance_tags")
    assert_not BillieFinanceSignal.installed?(connection)
    assert_not Finance::Materialization.signal?
    assert_equal :installed, BillieFinanceSignal.install!(connection)
    assert Finance::Materialization.signal?
  end
end
