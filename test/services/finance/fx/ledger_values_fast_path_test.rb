require "test_helper"

# Fx::LedgerValues#grouped sums identity rows (reporting currency, no rounding needed) in the database and
# converts the rest row by row. The result, the missing ids and the evidence must equal the row-by-row pass over
# every row, which is kept here as the reference (the method as of 51f121d3).
class Finance::Fx::LedgerValuesFastPathTest < ActiveSupport::TestCase
  class Reference < Finance::Fx::LedgerValues
    def grouped(scope, *keys)
      grouped = Hash.new(0.to_d)
      relation = scope.left_outer_joins(:statement, :bank_account)
      columns = keys + [:id, :booked_on, Arel.sql(AMOUNT), Arel.sql(SOURCE), :settlement_fx, :confirmed_fx, Arel.sql("finance_transactions.settled_currency IS NOT NULL")]
      rows = relation.pluck(*columns)
      rows.each do |values|
        id, date, amount, from, settlement, confirmed, settled = values.last(7)
        settlement = confirmed = nil if settled
        labels = values.first(keys.size)
        key = keys.one? ? labels.first : labels
        converted = convert(date, amount, from, settlement, confirmed)
        if converted[:converted_amount]
          grouped[key] += BigDecimal(converted[:converted_amount])
          @evidence[id] = converted unless from == @currency
        else
          @missing_ids.add(id)
        end
      end
      grouped
    end
  end

  setup do
    @user = create(:user)
    @other = create(:user)
    @today = Date.new(2026, 6, 15)
    [@today, @today - 40, @today - 200].each do |day|
      snapshot = Finance::Fx::Snapshot.new(base: "USD", effective_on: day.iso8601, provider: "Synthetic", fetched_at: Time.utc(day.year, day.month, day.day, 23).iso8601,
        rates: {"EUR" => "0.9137", "JPY" => "151.37", "GBP" => "0.7811", "BHD" => "0.376"})
      Finance::Fx::Store.new.save(snapshot, synchronized_at: Time.utc(day.year, day.month, day.day, 23))
    end
    build_ledger(@user, 31)
    build_ledger(@other, 32)
  end

  def build_ledger(user, seed)
    random = Random.new(seed)
    now = Time.current
    Finance::BankAccount.insert_all!([["USD", true], ["EUR", true], ["JPY", true], [nil, true], ["USD", false], ["BHD", true]].each_with_index.map { |(currency, manual), i|
      {user_id: user.id, name: "A#{i}", account_type: "checking", kind: "cash", currency: currency, manual: manual, bank_name: (manual ? nil : "Bank"), last4: (manual ? nil : "000#{i}"),
       identity_key: (manual ? nil : Digest::SHA256.hexdigest("lv-#{user.id}-#{i}")), sort_order: i, created_at: now, updated_at: now}
    })
    accounts = Finance::BankAccount.where(user_id: user.id).order(:sort_order).to_a
    Finance::Statement.insert_all!(%w[USD EUR].each_with_index.map { |currency, i|
      {user_id: user.id, filename: "lv-#{i}.csv", currency: currency, sha256: Digest::SHA256.hexdigest("lv-st-#{user.id}-#{i}"), transaction_count: 1, bank_account_id: accounts[4].id,
       closing_balance: 1, closing_balance_on: @today, created_at: now, updated_at: now}
    })
    statements = Finance::Statement.where(user_id: user.id).to_a
    quote = ->(from, on) { {from: from, to: "USD", rate: "1.0931", source: "bank", on: on.iso8601} }
    rows = 700.times.map do |n|
      account = (random.rand(30).zero? ? nil : accounts.sample(random: random))
      statement = (account == accounts[4] || (account.nil? && random.rand(2).zero?)) ? statements.sample(random: random) : nil
      booked_on = @today - random.rand(0..260)
      shape = random.rand(100)
      settled = shape < 8
      amount = BigDecimal(random.rand(-300_00..300_00)) / 100
      {user_id: user.id, bank_account_id: account&.id, statement_id: statement&.id, booked_on: booked_on, description: "Entry #{n}", original_description: "Entry #{n}",
       amount: amount, kind: %w[expense expense expense income refund transfer].sample(random: random),
       category: %w[Groceries Dining Travel Housing Uncategorized].sample(random: random), entry_origin: statement ? "import" : "manual",
       deleted_at: (random.rand(30).zero? ? now : nil), excluded: random.rand(25).zero?,
       settlement_status: settled ? "settled" : "not_required",
       # Four decimals: some need rounding at two places (including exact halves), some do not.
       settled_amount: (settled ? [amount, amount + BigDecimal("0.005"), amount + BigDecimal("0.0049"), amount - BigDecimal("0.015"), (amount * BigDecimal("0.9137")).round(4)].sample(random: random) : nil),
       settled_currency: (settled ? %w[USD USD EUR JPY].sample(random: random) : nil),
       source_currency: (shape.between?(8, 16) ? %w[EUR GBP JPY XXX].sample(random: random) : nil),
       settlement_fx: (shape.between?(17, 19) ? quote.call(account&.currency || "EUR", booked_on) : nil),
       confirmed_fx: (shape.between?(20, 21) ? quote.call("EUR", booked_on + random.rand(0..1)) : nil),
       created_at: now, updated_at: now}
    end
    Finance::Transaction.insert_all!(rows)
  end

  def assert_same(scope, keys, currency:, **options)
    reference = Reference.new(currency: currency, **options)
    current = Finance::Fx::LedgerValues.new(currency: currency, **options)
    expected = reference.grouped(scope, *keys)
    actual = current.grouped(scope, *keys)
    context = "#{currency} #{keys.inspect} #{options.keys.inspect}"
    assert_equal expected, actual, context
    assert actual.values.all?(BigDecimal), context
    assert_equal expected.keys.to_set, actual.keys.to_set, context
    assert_equal reference.missing_ids, current.missing_ids, context
    assert_equal reference.evidence, current.evidence, context
    assert_equal 0.to_d, actual[:no_such_key], "missing keys still read as zero"
    [expected, reference]
  end

  test "grouped equals the row-by-row pass for every key shape, currency and scope" do
    live = @user.finance_transactions.live
    month = Arel.sql("to_char(finance_transactions.booked_on, 'YYYY-MM')")
    scopes = [live, live.included, live.included.expense_kind, live.where(booked_on: (@today - 60)..@today), live.where(category: "Groceries"), live.none,
      live.order(:booked_on), live.limit(40), live.where(bank_account_id: nil)]
    key_sets = [[], [:category], [:kind, :category], [:booked_on], [month], [month, :kind, :category], [:bank_account_id]]
    populated = 0
    %w[USD EUR JPY BHD].each do |currency|
      scopes.each do |scope|
        key_sets.each do |keys|
          expected, reference = assert_same(scope, keys, currency: currency)
          populated += 1 if expected.any? && reference.missing_ids.any? && reference.evidence.any?
        end
      end
    end
    assert_operator populated, :>, 50, "the fixture exercises sums, missing rows and evidence"
  end

  test "sum, the assumption-date mode and an unknown reporting currency are unchanged" do
    live = @user.finance_transactions.live
    sheet = Finance::Fx::Store.new.latest(on: @today)
    assert_same(live.included, [:category], currency: "USD", assumption_on: @today, snapshot: sheet)
    assert_same(live.included, [:booked_on], currency: "EUR", assumption_on: @today, snapshot: sheet)
    assert_same(live, [:category], currency: "ZZZ")
    assert_equal Reference.new(currency: "USD").sum(live.included.expense_kind), Finance::Fx::LedgerValues.new(currency: "USD").sum(live.included.expense_kind)
    assert_equal 0.to_d, Finance::Fx::LedgerValues.new(currency: "USD").sum(live.none)
  end

  test "amounts finer than the currency's minor unit keep half-even rounding per entry" do
    account = @user.finance_bank_accounts.order(:sort_order).first
    now = Time.current
    base = {user_id: @user.id, bank_account_id: account.id, booked_on: @today, description: "h", original_description: "h", amount: 1, kind: "expense", category: "Halves",
            entry_origin: "manual", settlement_status: "settled", settled_currency: "USD", created_at: now, updated_at: now}
    Finance::Transaction.insert_all!(%w[0.125 0.135 0.145 -0.125 -0.135 2.5 0.1].map { |value| base.merge(settled_amount: BigDecimal(value)) })
    scope = @user.finance_transactions.live.where(category: "Halves")
    # Per entry, half to even: 0.12 + 0.14 + 0.14 - 0.12 - 0.14 + 2.50 + 0.10 = 2.74; the plain sum would be 2.745.
    assert_equal BigDecimal("2.74"), Finance::Fx::LedgerValues.new(currency: "USD").grouped(scope, :category)["Halves"]
    assert_same(scope, [:category], currency: "USD")
  end

  test "one person's result never includes another person's entries" do
    before = Finance::Fx::LedgerValues.new(currency: "USD").grouped(@user.finance_transactions.live, :category)
    Finance::Transaction.where(user_id: @other.id).update_all("amount = amount + 500")
    assert_equal before, Finance::Fx::LedgerValues.new(currency: "USD").grouped(@user.finance_transactions.live, :category)
  end

  test "a one-currency ledger is summed without loading its rows" do
    user = create(:user)
    account = Finance::BankAccount.create!(user: user, manual: true, name: "Only", account_type: "cash", currency: "USD", opening_balance: 0)
    now = Time.current
    Finance::Transaction.insert_all!(300.times.map { |n|
      {user_id: user.id, bank_account_id: account.id, booked_on: @today - (n % 90), description: "e", original_description: "e", amount: BigDecimal(n) / 100 - 1, kind: "expense",
       category: "C#{n % 5}", entry_origin: "manual", created_at: now, updated_at: now}
    })
    scope = user.finance_transactions.live
    loaded = 0
    subscriber = ActiveSupport::Notifications.subscribe("sql.active_record") { |event| loaded += event.payload[:row_count].to_i if event.payload[:sql].include?("finance_transactions") }
    values = Finance::Fx::LedgerValues.new(currency: "USD")
    result = values.grouped(scope, :category)
    ActiveSupport::Notifications.unsubscribe(subscriber)
    assert_equal Reference.new(currency: "USD").grouped(scope, :category), result
    assert_equal 5, loaded, "five groups come back, not 300 rows"
    assert_empty values.missing_ids
    assert_empty values.evidence
  end
end
