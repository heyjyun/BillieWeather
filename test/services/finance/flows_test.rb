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

  # evidence: false reads through the converted facts (Materialization::Valued); totals, key order and
  # missing ids must still be LedgerValues', only the per-entry evidence is not produced.
  def assert_flows_equal_live(label, currencies: %w[USD EUR JPY], evidence: true)
    random = Random.new(label.hash)
    key_sets = [[], [:category], [:kind], [:month, :kind], [:category, :bank_account_id], [:month]]
    checked = 0
    currencies.each do |currency|
      scopes(random).each do |scope|
        keys = key_sets.sample(random: random)
        live_values = Finance::Fx::LedgerValues.new(currency: currency)
        expected = live_values.grouped(scope.relation, *keys.map { |key| Finance::Flows::KEYS.fetch(key).last })
        served_values = Finance::Fx::LedgerValues.new(currency: currency)
        actual = M.with_mode("on") { Finance::Flows.new(values: served_values, evidence: evidence).grouped(scope, *keys) }
        context = "#{label} #{currency} #{scope.to_h.compact} keys=#{keys} evidence=#{evidence}"
        assert_equal expected.to_a, actual.to_a, context
        assert_equal live_values.missing_ids, served_values.missing_ids, "missing: #{context}"
        assert_equal live_values.evidence, served_values.evidence, "evidence: #{context}" if evidence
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

  # --- converted facts (Materialization::Valued) ---

  def statements_on_the_ledger
    count = 0
    ActiveRecord::Base.connection.clear_query_cache # a statement answered by the query cache is not a read
    subscriber = ActiveSupport::Notifications.subscribe("sql.active_record") do |event|
      count += 1 if !event.payload[:cached] && event.payload[:sql].match?(/FROM "finance_transactions"/)
    end
    yield
    count
  ensure
    ActiveSupport::Notifications.unsubscribe(subscriber)
  end

  def sheet(day, eur, synchronized_at: nil)
    snapshot = Finance::Fx::Snapshot.new(base: "USD", effective_on: day.iso8601, provider: "Synthetic", fetched_at: Time.utc(day.year, day.month, day.day, 22).iso8601,
      rates: {"EUR" => eur, "JPY" => "151.25", "GBP" => "0.8011"})
    Finance::Fx::Store.new.save(snapshot, synchronized_at: synchronized_at || Time.utc(day.year, day.month, day.day, 22))
    snapshot
  end

  test "converted facts give LedgerValues' totals, order and missing ids, and whole months are no longer converted row by row" do
    [51, 52].each do |seed|
      [@user, @other].each do |user|
        Finance::DataDeletion.call(user: user)
        Finance::Profile.find_or_create_by!(user: user)
      end
      build(seed)
      assert_equal 120, assert_flows_equal_live("seed #{seed}", evidence: false)
      assert_equal %w[EUR JPY USD], M::Valued::Period.where(user_id: @user.id).distinct.pluck(:target).sort
      assert_empty M::Valued::Period.where(user_id: @other.id), "another owner's months are theirs to compute"
      assert_equal "ok", M.verify(@user.id).status
    end
    scope = Finance::Flows::Scope.new(user_id: @user.id, kinds: Finance::Domain::EXPENSE_KINDS)
    values = Finance::Fx::LedgerValues.new(currency: "EUR")
    statements = statements_on_the_ledger { M.with_mode("on") { Finance::Flows.new(values: values, evidence: false).grouped(scope, :month, :category) } }
    assert_equal 0, statements, "every month is whole and stored: the ledger is not read"
    assert_empty values.evidence
  end

  test "converted facts follow ledger writes, including ones that skip callbacks" do
    build(53, entries: 300)
    assert_flows_equal_live("built", currencies: %w[USD JPY], evidence: false)
    scope = Finance::Transaction.where(user_id: @user.id)
    foreign = scope.joins(:bank_account).where(finance_bank_accounts: {currency: "EUR"}).pluck(:id)
    random = Random.new(3)
    {
      "amount" => -> { scope.where(id: foreign.sample(10, random: random)).update_all("amount = amount * 2") },
      "month" => -> { scope.where(id: foreign.sample(10, random: random)).update_all("booked_on = booked_on - 45") },
      "quote" => lambda {
        row = scope.find(foreign.sample(random: random))
        scope.where(id: row.id).update_all(settlement_fx: {from: "EUR", to: "USD", rate: "1.2345", source: "Bank", on: row.booked_on.iso8601})
      },
      "settled in another currency" => -> { scope.where(id: foreign.sample(4, random: random)).update_all(settled_amount: BigDecimal("900"), settled_currency: "JPY", settlement_status: "settled") },
      "trash" => -> { scope.where(id: foreign.sample(8, random: random)).update_all(deleted_at: Time.current) },
      "insert" => lambda {
        Finance::Transaction.insert_all!(3.times.map do |i|
          {user_id: @user.id, bank_account_id: scope.find(foreign.first).bank_account_id, booked_on: @today - 70 - i, description: "bulk #{i}", original_description: "bulk #{i}",
           amount: BigDecimal("-10.10"), kind: "expense", category: "Travel", entry_origin: "manual", created_at: Time.current, updated_at: Time.current}
        end)
      },
      "account currency" => -> { Finance::BankAccount.where(user_id: @user.id, currency: "EUR").limit(1).update_all(currency: "GBP") }
    }.each do |name, step|
      step.call
      assert_not M.fresh?(@user.id), "#{name} is recorded"
      assert_flows_equal_live(name, currencies: %w[USD JPY], evidence: false)
    end
    assert_equal "ok", M.verify(@user.id).status
  end

  test "a rate sheet that is added, replaced or removed ends the months it can value, and only those" do
    build(54, entries: 300)
    assert_flows_equal_live("built", currencies: %w[USD], evidence: false)
    current = -> { M::Valued::Period.where(user_id: @user.id, target: "USD").where("stamp = #{M::Valued.stamp_sql("finance_flow_valued_periods.period")}").pluck(:period).sort }
    all = current.call
    assert_operator all.size, :>, 6

    added = sheet(Date.new(2026, 3, 28), "0.5000") # reaches entries up to 4 April
    assert_equal all - [Date.new(2026, 3, 1), Date.new(2026, 4, 1)], current.call
    assert_flows_equal_live("sheet added", currencies: %w[USD], evidence: false)
    assert_equal all, current.call, "the two months were computed again"

    sheet(Date.new(2026, 3, 28), "0.7000", synchronized_at: Time.utc(2026, 3, 29)) # same day, synchronized later: it wins
    assert_equal all - [Date.new(2026, 3, 1), Date.new(2026, 4, 1)], current.call
    assert_flows_equal_live("sheet replaced", currencies: %w[USD], evidence: false)

    Finance::Fx::Store::Sheet.where(id: added.id).delete_all
    assert_flows_equal_live("sheet removed", currencies: %w[USD], evidence: false)

    Finance::Fx::Store::Sheet.where(effective_on: Date.new(2025, 9, 1)..Date.new(2025, 12, 31)).delete_all
    values = Finance::Fx::LedgerValues.new(currency: "USD")
    M.with_mode("on") { Finance::Flows.new(values: values, evidence: false).grouped(Finance::Flows::Scope.new(user_id: @user.id, counted: false), :month) }
    assert_operator values.missing_ids.size, :>, 0, "entries without a usable sheet are reported, not valued"
    assert_flows_equal_live("sheets missing", currencies: %w[USD], evidence: false)
    assert_equal "ok", M.verify(@user.id).status
  end

  test "an assumed valuation day or a substituted store is never served from converted facts" do
    build(55, entries: 150)
    assert_flows_equal_live("built", currencies: %w[USD], evidence: false)
    scope = Finance::Flows::Scope.new(user_id: @user.id, counted: false)
    day = Date.new(2026, 6, 1)
    snapshot = Finance::Fx::Store.new.latest(on: day)
    expected = Finance::Fx::LedgerValues.new(currency: "USD", assumption_on: day, snapshot: snapshot).grouped(scope.relation, :category)
    actual = M.with_mode("on") { Finance::Flows.new(values: Finance::Fx::LedgerValues.new(currency: "USD", assumption_on: day, snapshot: snapshot), evidence: false).grouped(scope, :category) }
    assert_equal expected.to_a, actual.to_a
    assert_not_equal Finance::Fx::LedgerValues.new(currency: "USD").grouped(scope.relation, :category).to_a, expected.to_a, "the assumption changes values in this ledger"
  end

  test "verification finds a damaged converted fact, deletes its month, and the next read computes it again" do
    build(56, entries: 200)
    assert_flows_equal_live("built", currencies: %w[USD], evidence: false)
    fact = M::Valued::Fact.where(user_id: @user.id, target: "USD").where.not(value_sum: nil).first
    M::Valued::Fact.where(id: fact.id).update_all("value_sum = value_sum + 1")
    result = M.verify(@user.id)
    assert_equal "repaired", result.status
    assert_equal ["valued:USD:#{fact.period}"], result.buckets
    assert_not M::Valued::Period.exists?(user_id: @user.id, target: "USD", period: fact.period)
    assert_equal 1, M::Event.where(user_id: @user.id, kind: "repair", reader: "valued").count
    assert_flows_equal_live("after repair", currencies: %w[USD], evidence: false)
    assert_equal "ok", M.verify(@user.id).status
    Finance::DataDeletion.call(user: @user)
    assert_empty M::Valued::Fact.where(user_id: @user.id)
    assert_empty M::Valued::Period.where(user_id: @user.id)
  end

  # The facts restate two model scopes in SQL of their own. A change to either scope must be made in
  # Materialization::Facts and Flows#facts_where too; this pins the scopes so that it cannot go unnoticed.
  test "the facts' row filters are Transaction.live and Transaction.included" do
    plain = ->(relation) { relation.to_sql.split(" WHERE ", 2).last.delete('"').gsub("finance_transactions.", "") }
    assert_equal M::Facts::LIVE.gsub("t.", ""), plain.call(Finance::Transaction.live)
    kinds = Finance::Domain::COUNTED_KINDS.map { |kind| "'#{kind}'" }.join(", ")
    assert_equal "#{M::Facts::LIVE.gsub("t.", "")} AND excluded = FALSE AND kind IN (#{kinds}) AND bank_posting_status != 'cancelled'", plain.call(Finance::Transaction.included)
  end

  test "entry counts and the date range come from the facts for whole-month ranges and equal the ledger's" do
    build(57, entries: 400)
    Finance::Transaction.where(user_id: @user.id).where("id % 7 = 0").update_all(category: "Uncategorized")
    Finance::Transaction.where(user_id: @user.id).where("id % 11 = 0").update_all(excluded: true)
    Finance::Transaction.where(user_id: @user.id).where("id % 13 = 0").update_all(bank_posting_status: "cancelled")
    account = @accounts.first.id
    ranges = [[nil, nil], [Date.new(2026, 1, 1), Date.new(2026, 3, 31)], [nil, Date.new(2026, 4, 30)], [Date.new(2026, 3, 1), nil],
      [Date.new(2026, 2, 10), Date.new(2026, 4, 20)], [Date.new(2027, 1, 1), Date.new(2027, 1, 31)]]
    ranges.product([nil, account]).each do |(from, to), account_id|
      scope = Finance::Flows::Scope.new(user_id: @user.id, from: from, to: to, account_id: account_id)
      expected = Finance::Flows.stats(scope)
      statements = statements_on_the_ledger { assert_equal expected, M.with_mode("on") { Finance::Flows.stats(scope) }, scope.to_h.compact.inspect }
      whole = (from.nil? || from.day == 1) && (to.nil? || to == to.end_of_month)
      assert_equal whole ? 0 : 7, statements, "whole months are answered without reading the ledger: #{scope.to_h.compact}"
    end
    assert_equal Finance::Transaction.live.where(user_id: @user.id).count, Finance::Flows.stats(Finance::Flows::Scope.new(user_id: @user.id)).fetch(:transaction_count)
    M.with_mode("shadow") { Finance::Flows.stats(Finance::Flows::Scope.new(user_id: @user.id)) }
    assert_empty M::Event.where(user_id: @user.id, kind: "shadow_mismatch")
  end
end
