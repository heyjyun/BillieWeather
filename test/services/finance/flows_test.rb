require "test_helper"
require_relative "account_facts_test"

# Finance::Flows served from the materialized flow facts must return exactly what Fx::LedgerValues#grouped
# returns for the same entries: the same amounts, the same key order, the same missing and converted rows.
class Finance::FlowsTest < ActiveSupport::TestCase
  M = Finance::Materialization
  MONTH = Finance::Flows::KEYS.fetch(:month).last

  setup do
    @user = create(:user)
    @other = create(:user)
    @today = Date.new(2026, 6, 15)
    [@user, @other].each { |user| Finance::Profile.find_or_create_by!(user: user) }
    @builder = Finance::AccountFactsTest.new("builder")
    @builder.instance_variable_set(:@today, @today)
    store = Finance::Fx::Store.new
    (0..16).each do |months|
      day = (@today << months).beginning_of_month
      snapshot = Finance::Fx::Snapshot.new(base: "USD", effective_on: day.iso8601, provider: "Synthetic", fetched_at: Time.utc(day.year, day.month, day.day, 23).iso8601,
        rates: {"EUR" => format("%.4f", 0.90 + months / 100.0), "JPY" => format("%.2f", 150 + months), "GBP" => format("%.4f", 0.78 + months / 200.0)})
      store.save(snapshot, synchronized_at: Time.utc(day.year, day.month, day.day, 23))
    end
  end

  def build(seed, entries: 500)
    @accounts = @builder.build_ledger(@user, seed: seed, entries: entries)
    @builder.build_ledger(@other, seed: seed + 100, entries: 60)
    random = Random.new(seed)
    names = %w[Groceries Dining Rent Salary Travel Uncategorized Fees]
    Finance::Transaction.where(user_id: [@user.id, @other.id]).pluck(:id).each_slice(40) do |ids|
      Finance::Transaction.where(id: ids).update_all(category: names.sample(random: random), tax_review: random.rand(5).zero?)
    end
  end

  def scopes(random)
    account = @accounts.sample(random: random).id
    ranges = [[nil, nil], [@today - 400, @today], [Date.new(2026, 1, 1), Date.new(2026, 3, 31)], [Date.new(2025, 11, 17), Date.new(2026, 5, 3)],
      [Date.new(2026, 2, 10), Date.new(2026, 2, 20)], [nil, Date.new(2026, 4, 30)], [Date.new(2026, 3, 1), nil], [Date.new(2026, 5, 31), Date.new(2026, 7, 1)]]
    ranges.flat_map do |from, to|
      [
        Finance::Flows::Scope.new(user_id: @user.id, from: from, to: to),
        Finance::Flows::Scope.new(user_id: @user.id, from: from, to: to, kinds: Finance::Domain::EXPENSE_KINDS),
        Finance::Flows::Scope.new(user_id: @user.id, from: from, to: to, kinds: Finance::Domain::INCOME_KINDS, account_id: account),
        Finance::Flows::Scope.new(user_id: @user.id, from: from, to: to, counted: false),
        Finance::Flows::Scope.new(user_id: @user.id, from: from, to: to, categories: %w[Groceries Dining Nothing], kinds: %w[expense refund])
      ]
    end
  end

  def assert_flows_equal_live(label, currencies: %w[USD EUR JPY])
    random = Random.new(label.hash)
    key_sets = [[], [:category], [:kind], [:month, :kind], [:category, :bank_account_id], [:month]]
    checked = 0
    currencies.each do |currency|
      scopes(random).each do |scope|
        keys = key_sets.sample(random: random)
        live_values = Finance::Fx::LedgerValues.new(currency: currency)
        expected = live_values.grouped(scope.relation, *keys.map { |key| Finance::Flows::KEYS.fetch(key).last })
        served_values = Finance::Fx::LedgerValues.new(currency: currency)
        actual = M.with_mode("on") { Finance::Flows.new(values: served_values).grouped(scope, *keys) }
        context = "#{label} #{currency} #{scope.to_h.compact} keys=#{keys}"
        assert_equal expected.to_a, actual.to_a, context
        assert_equal live_values.missing_ids, served_values.missing_ids, "missing: #{context}"
        assert_equal live_values.evidence, served_values.evidence, "evidence: #{context}"
        checked += 1
      end
    end
    assert M.fresh?(@user.id)
    checked
  end

  test "served totals equal LedgerValues for generated ledgers, ranges, filters and reporting currencies" do
    [41, 42].each do |seed|
      [@user, @other].each do |user|
        Finance::DataDeletion.call(user: user)
        Finance::Profile.find_or_create_by!(user: user)
      end
      build(seed)
      assert_equal 120, assert_flows_equal_live("seed #{seed}")
    end
  end

  test "served totals follow writes that skip callbacks" do
    build(43, entries: 300)
    assert_flows_equal_live("built", currencies: %w[USD])
    scope = Finance::Transaction.where(user_id: @user.id)
    ids = scope.pluck(:id)
    random = Random.new(9)
    {
      "category rename" => -> { scope.where(category: "Dining").update_all(category: "Eating out") },
      "kind without updated_at" => -> { scope.where(id: ids.sample(25, random: random)).update_all(kind: "transfer") },
      "excluded" => -> { scope.where(id: ids.sample(15, random: random)).update_all(excluded: true) },
      "amount and month" => -> { scope.where(id: ids.sample(15, random: random)).update_all("amount = amount - 7.77, booked_on = booked_on + 31") },
      "sub-cent settlement" => -> { scope.where(id: ids.sample(6, random: random)).update_all(settled_amount: BigDecimal("12.3456"), settled_currency: "USD", settlement_status: "settled") },
      "trash" => -> { scope.where(id: ids.sample(10, random: random)).update_all(deleted_at: Time.current) },
      "account currency" => -> { Finance::BankAccount.where(user_id: @user.id, currency: nil).update_all(currency: "JPY") }
    }.each do |name, step|
      step.call
      assert_not M.fresh?(@user.id), "#{name} is recorded"
      assert_flows_equal_live(name, currencies: %w[USD EUR])
    end
  end

  test "with the engine off or the facts behind, Flows is LedgerValues over the same relation" do
    build(44, entries: 120)
    scope = Finance::Flows::Scope.new(user_id: @user.id, kinds: Finance::Domain::EXPENSE_KINDS)
    expected = Finance::Fx::LedgerValues.new(currency: "USD").grouped(scope.relation, :category)
    assert_equal expected.to_a, Finance::Flows.new(values: Finance::Fx::LedgerValues.new(currency: "USD")).grouped(scope, :category).to_a
    assert_not M::State.exists?(user_id: @user.id), "off: nothing was built"
    M.with_mode("shadow") do
      assert_equal expected.to_a, Finance::Flows.new(values: Finance::Fx::LedgerValues.new(currency: "USD")).grouped(scope, :category).to_a
    end
    assert_empty M::Event.where(user_id: @user.id, kind: "shadow_mismatch")
    assert_equal expected.values.sum(0.to_d), M.with_mode("on") { Finance::Flows.new(values: Finance::Fx::LedgerValues.new(currency: "USD")).sum(scope) }
  end

  test "a shadow difference is recorded and the live result is returned" do
    build(45, entries: 120)
    M.refresh(@user.id)
    M::FlowFact.where(user_id: @user.id, currency: "USD").where("exact_entries > 0").limit(1).update_all("exact_basis_sum = exact_basis_sum + 5")
    scope = Finance::Flows::Scope.new(user_id: @user.id, counted: false)
    expected = Finance::Fx::LedgerValues.new(currency: "USD").grouped(scope.relation)
    actual = M.with_mode("shadow") { Finance::Flows.new(values: Finance::Fx::LedgerValues.new(currency: "USD")).grouped(scope) }
    assert_equal expected.to_a, actual.to_a
    assert_equal 1, M::Event.where(user_id: @user.id, kind: "shadow_mismatch", reader: "flows").count
  end
end
