require "test_helper"

# Store#latest_many is a batched Store#latest: same sheet for every date, in one query.
class Finance::Fx::StoreLatestManyTest < ActiveSupport::TestCase
  setup do
    @store = Finance::Fx::Store.new
    @day = Date.new(2026, 11, 20)
    save(@day - 10, "Fixture", "7.0", synchronized_at: Time.utc(2026, 11, 10, 12))
    save(@day - 3, "Fixture", "7.1", synchronized_at: Time.utc(2026, 11, 17, 12))
    save(@day - 3, "Frankfurter", "7.2", synchronized_at: Time.utc(2026, 11, 17, 11)) # preferred provider on the same day
    save(@day, "Fixture", "7.3", synchronized_at: Time.utc(2026, 11, 20, 12))
  end

  def save(on, provider, cny, synchronized_at:)
    @store.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "CNY" => cny}, provider: provider,
      effective_on: on, fetched_at: (on.to_time.utc + 3600).iso8601), synchronized_at: synchronized_at)
  end

  test "every date gets exactly the sheet latest(on:) returns, including dates before any sheet" do
    dates = [@day - 20, @day - 10, @day - 5, @day - 3, @day - 1, @day, @day + 4]
    many = @store.latest_many(dates + [@day, nil])
    assert_equal dates.sort, many.keys.sort
    dates.each do |date|
      assert_equal [@store.latest(on: date)&.id], [many[date]&.id], date.to_s
    end
    assert_nil many[@day - 20]
    assert_equal "Frankfurter", many[@day - 1].provider
  end

  test "a published partial sheet supersedes the same-day preferred provider and survives a failed refresh" do
    day = @day - 3
    original = @store.latest(on: day)
    stamp = Time.utc(2026, 11, 17, 14)
    partial = Finance::Fx::Snapshot.new(base: "USD", rates: {"EUR" => "0.8"}, provider: "Synthetic",
      effective_on: day, fetched_at: stamp.iso8601)
    @store.with_lock { @store.publish(partial, synchronized_at: stamp) }
    assert_equal partial.id, @store.latest(on: day).id
    assert_equal partial.id, @store.latest_many([day]).fetch(day).id
    assert_equal original.id, @store.latest(on: day, id: original.id).id
    history = Finance::Fx::History.new(store: @store)
    assert_nil history.convert(on: day, amount: "10", from: "USD", to: "CNY")[:converted_amount]
    assert_equal "72.00", history.convert(on: day, amount: "10", from: "USD", to: "CNY", snapshot_id: original.id)[:converted_amount]

    assert_raises(RuntimeError) do
      @store.with_lock do
        @store.publish(original, synchronized_at: stamp + 1.hour)
        raise "synthetic interruption"
      end
    end
    assert_equal partial.id, @store.latest(on: day).id
    assert_equal 1, @store.archive_records([@store.record_on(on: day)]).first.fetch(:selection_revision)

    @store.with_lock { @store.publish(partial, synchronized_at: stamp + 2.hours) }
    assert_equal 1, @store.archive_records([@store.record_on(on: day)]).first.fetch(:selection_revision)
    @store.with_lock { @store.publish(original, synchronized_at: stamp + 3.hours) }
    assert_equal original.id, @store.latest(on: day).id
    assert_equal 2, @store.archive_records([@store.record_on(on: day)]).first.fetch(:selection_revision)
  end

  test "one query regardless of the number of dates, none for no dates" do
    queries = 0
    sub = ActiveSupport::Notifications.subscribe("sql.active_record") { |event| queries += 1 unless event.payload[:name] == "SCHEMA" }
    @store.latest_many((0..60).map { |offset| @day - offset })
    assert_equal 1, queries
    assert_equal({}, @store.latest_many([]))
    assert_equal 1, queries
  ensure
    ActiveSupport::Notifications.unsubscribe(sub)
  end

  test "ledger values convert with the batched sheets exactly as before" do
    user = create(:onboarded_user, usage_region: "US")
    account = user.finance_bank_accounts.create!(name: "CNY Card", account_type: "checking", currency: "CNY", manual: true, opening_balance: 0)
    ledger = Finance::Ledger.new(user)
    [@day - 4, @day - 2, @day].each_with_index do |on, index|
      ledger.create({kind: "expense", amount: (71 + index).to_s, booked_on: on.iso8601, account_id: account.id, category: "Groceries"}, actor: "user", origin: "manual")
    end
    scope = user.finance_transactions.live
    batched = Finance::Fx::LedgerValues.new(currency: "USD").grouped(scope, :booked_on)
    one_by_one = scope.to_a.group_by(&:booked_on).transform_values do |rows|
      rows.sum(0.to_d) do |row|
        sheet = @store.latest(on: row.booked_on)
        BigDecimal(Finance::Fx::Valuation.new(snapshot: sheet, on: row.booked_on).convert(amount: row.amount, from: "CNY", to: "USD")[:converted_amount])
      end
    end
    assert_equal one_by_one.keys.sort, batched.keys.sort
    one_by_one.each { |on, value| assert_equal value, batched[on], on.to_s }
  end
end
