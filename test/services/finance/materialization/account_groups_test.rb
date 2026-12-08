require "test_helper"
require_relative "../account_facts_test"

# The whole Finance::AccountFacts equivalence suite again, with the materialization engine serving the facts:
# every reader must still return exactly what its pre-AccountFacts reference queries return.
class Finance::Materialization::AccountFactsServedTest < Finance::AccountFactsTest
  setup { Thread.current[:finance_materialization_mode] = "on" }
  teardown { Thread.current[:finance_materialization_mode] = nil }

  test "the engine is the one serving these facts" do
    build_ledger(@user, seed: 5)
    facts = Finance::AccountFacts.new(user: @user, today: @today, profile_currency: @profile.currency)
    assert_includes facts.sql, "finance_account_period_facts"
    facts.groups
    assert Finance::Materialization.fresh?(@user.id)
  end
end

# The materialized rows against the whole-ledger statement, directly, while the ledger is changed through
# paths that skip Active Record callbacks and updated_at.
class Finance::Materialization::AccountGroupsTest < ActiveSupport::TestCase
  Builder = Finance::AccountFactsTest

  setup do
    @user = create(:user)
    @other = create(:user)
    @today = Date.new(2026, 6, 15)
    [@user, @other].each { |user| Finance::Profile.find_or_create_by!(user: user) }
    @profile = Finance::Profile.find_by(user: @user)
    @builder = Builder.new("builder")
    @builder.instance_variable_set(:@today, @today)
  end

  def live_and_served(today = @today)
    facts = Finance::AccountFacts.new(user: @user, today: today, profile_currency: @profile.currency)
    live = Finance::Transaction.connection.select_all(facts.send(:live_sql)).to_a
    groups = Finance::Materialization::AccountGroups.new(user_id: @user.id, today: today, profile_currency: @profile.currency, cutoffs: facts.send(:cutoffs))
    Finance::Materialization.refresh(@user.id)
    fresh, rows = groups.call
    assert fresh, "facts are fresh after a refresh"
    [Finance::AccountFacts.comparable(live), Finance::AccountFacts.comparable(rows)]
  end

  def assert_served_equals_live(message = nil)
    [@today, @today - 37, @today - 400, @today + 40, Date.new(2026, 6, 1), Date.new(2026, 5, 31)].each do |day|
      live, served = live_and_served(day)
      assert_equal live, served, "#{message} (today = #{day})"
    end
  end

  test "materialized rows equal the whole-ledger statement for generated ledgers" do
    [1, 2, 3].each do |seed|
      Finance::DataDeletion.call(user: @user)
      Finance::Profile.find_or_create_by!(user: @user)
      @builder.build_ledger(@user, seed: seed, entries: 400)
      assert_served_equals_live("seed #{seed}")
    end
  end

  test "facts follow writes that skip callbacks and updated_at" do
    @builder.build_ledger(@user, seed: 11, entries: 300)
    @builder.build_ledger(@other, seed: 12, entries: 50)
    assert_served_equals_live("built")
    random = Random.new(4)
    scope = Finance::Transaction.where(user_id: @user.id)
    ids = scope.pluck(:id)
    steps = {
      "amount by update_all" => -> { scope.where(id: ids.sample(9, random: random)).update_all("amount = amount + 1.25") },
      "date by update_all" => -> { scope.where(id: ids.sample(9, random: random)).update_all("booked_on = booked_on - 45") },
      "trash by update_columns" => -> { scope.find(ids.sample(random: random)).update_columns(deleted_at: Time.current) },
      "restore by raw SQL" => -> { Finance::Transaction.connection.execute("UPDATE finance_transactions SET deleted_at = NULL WHERE user_id = #{@user.id} AND deleted_at IS NOT NULL") },
      "kind without updated_at" => -> { scope.where(id: ids.sample(20, random: random)).update_all(kind: "adjustment") },
      "posting status" => -> { scope.where(id: ids.sample(12, random: random)).update_all(bank_posting_status: "pending") },
      "hard delete by raw SQL" => -> {
        gone = ids.sample(7, random: random)
        scope.where(settled_into_id: gone).update_all(settled_into_id: nil)
        scope.where(superseded_by_id: gone).update_all(superseded_by_id: nil)
        scope.where(reverses_transaction_id: gone).update_all(reverses_transaction_id: nil)
        Finance::Transaction.connection.execute("DELETE FROM finance_transactions WHERE id IN (#{gone.join(",")})")
      },
      "account currency" => -> { Finance::BankAccount.where(user_id: @user.id, currency: "EUR").limit(1).update_all(currency: "GBP") },
      "statement currency" => -> { Finance::Statement.where(user_id: @user.id, currency: "USD").limit(2).update_all(currency: "EUR") },
      "opening date" => -> { Finance::BankAccount.where(user_id: @user.id, balance_snapshot: true).update_all("opening_balance_on = opening_balance_on - 20") },
      "another owner's rows" => -> { Finance::Transaction.where(user_id: @other.id).update_all("amount = amount * 2") }
    }
    steps.each do |name, step|
      step.call
      assert_not Finance::Materialization.fresh?(@user.id), "#{name}: the change is recorded" unless ["opening date", "another owner's rows"].include?(name)
      assert_served_equals_live(name)
    end
    assert Finance::Materialization.fresh?(@user.id)
  end

  test "an unchanged ledger is not recomputed and display edits invalidate nothing" do
    @builder.build_ledger(@user, seed: 21, entries: 120)
    assert_equal :built, Finance::Materialization.refresh(@user.id)
    assert_equal :current, Finance::Materialization.refresh(@user.id)
    Finance::Transaction.where(user_id: @user.id).limit(5).update_all(description: "renamed", updated_at: Time.current)
    assert Finance::Materialization.fresh?(@user.id), "a description is not an input of any fact"
    assert_equal :refreshed, Finance::Materialization.refresh(@user.id)
    assert_equal 1, Finance::Materialization::State.find_by(user_id: @user.id).refresh_count
  end
end
