require "test_helper"
require "digest"

# ReconciliationReport#balance_checks (prefix sums + binary search per account) and #suspect_income_count (pluck
# instead of model instances) must return exactly what the previous implementations returned. The reference
# below keeps those two methods as they were before the change.
class Finance::ReconciliationReportScalingTest < ActiveSupport::TestCase
  class ReferenceReport < Finance::ReconciliationReport
    def suspect_income_count
      Finance::Transaction.live.where(user_id: user.id, kind: "income").where.not("jsonb_exists(user_locked_fields, 'kind')").includes(:bank_account, statement: :bank_account).to_a
        .count { |entry| Finance::Domain.suspect_income(kind: entry.kind, amount: entry.amount, account_type: entry.account_type, description: entry.original_description) }
    end

    def balance_checks
      accounts = user.finance_bank_accounts.includes(:statements).to_a
      statement_account = accounts.flat_map { |account| account.statements.map { |statement| [statement.id, account.id] } }.to_h
      daily = Hash.new { |hash, key| hash[key] = Hash.new(0.to_d) }
      if statement_account.any?
        bank_rows.where(statement_id: statement_account.keys).group(:statement_id, :booked_on).sum(:amount).each do |(statement_id, booked_on), amount|
          daily[statement_account.fetch(statement_id)][booked_on] += amount
        end
      end
      accounts.flat_map do |account|
        balances = account.statements.select { |statement| statement.closing_balance && statement.closing_balance_on }.sort_by(&:closing_balance_on)
        days = daily.fetch(account.id, {})
        balances.each_cons(2).filter_map do |previous, current|
          next if previous.closing_balance_on == current.closing_balance_on
          range = (previous.closing_balance_on + 1)..current.closing_balance_on
          movements = days.sum(0.to_d) { |booked_on, amount| range.cover?(booked_on) ? amount : 0 }
          movements = -movements if account.liability?
          expected = previous.closing_balance + movements
          Finance::ReconciliationReport::BalanceCheck.new(account: account, from_on: previous.closing_balance_on, to_on: current.closing_balance_on, opening: previous.closing_balance,
            closing: current.closing_balance, movements: movements, difference: current.closing_balance - expected)
        end
      end
    end
  end

  DESCRIPTIONS = ["Payroll ACME", "Refund Amazon", "Transfer from savings", "Payment thank you", "Interest", "Venmo cashout", "Card payment received", "Salary", "Deposit"].freeze

  setup { @today = Date.new(2026, 6, 15) }

  def build(user, seed:)
    random = Random.new(seed)
    now = Time.current
    types = %w[checking credit_card savings loan checking]
    accounts = types.each_with_index.map do |type, i|
      Finance::BankAccount.create!(user: user, name: "A#{seed}-#{i}", account_type: type, kind: "cash", manual: false, bank_name: "Bank", last4: format("%04d", i),
        identity_key: Digest::SHA256.hexdigest("rr-#{user.id}-#{i}"), opening_balance: 0)
    end
    base = @today - 80
    statements = accounts.flat_map.with_index do |account, a|
      dates = Array.new(2 + random.rand(6)) { base + random.rand(0..70) }
      dates << dates.first if a.zero? # same-day pair
      dates << base + 70 << base # explicit extremes
      dates.each_with_index.map do |date, n|
        Finance::Statement.insert_all!([{user_id: user.id, filename: "s-#{a}-#{n}.csv", currency: "USD", sha256: Digest::SHA256.hexdigest("rr-st-#{user.id}-#{a}-#{n}-#{seed}"),
                                         transaction_count: 1, bank_account_id: account.id, closing_balance: (random.rand(6).zero? ? nil : BigDecimal(random.rand(-90_000..90_000)) / 100),
                                         closing_balance_on: (random.rand(8).zero? ? nil : date), created_at: now - n.minutes, updated_at: now}], returning: %w[id]).rows.flatten.then { |ids| [Finance::Statement.find(ids.first), account] }
      end
    end
    rows = Array.new(700) do |n|
      statement, account = statements.sample(random: random)
      boundary = statement.closing_balance_on && random.rand(3).zero?
      date = boundary ? statement.closing_balance_on + random.rand(-1..1) : base + random.rand(-5..80)
      linked = random.rand(12).nonzero?
      {user_id: user.id, bank_account_id: (random.rand(10).zero? ? nil : account.id), statement_id: (linked ? statement.id : nil), booked_on: date,
       description: "E#{n}", original_description: DESCRIPTIONS.sample(random: random), amount: BigDecimal(random.rand(-90_000..90_000)) / 100,
       kind: %w[expense income income refund transfer].sample(random: random), category: "Uncategorized", entry_origin: (linked ? "import" : "manual"),
       deleted_at: (random.rand(15).zero? ? now : nil), superseded_by_id: nil, user_locked_fields: (random.rand(9).zero? ? ["kind"] : []), created_at: now, updated_at: now}
    end
    Finance::Transaction.insert_all!(rows)
    # A row on an account with a statement that belongs to another account (bank_account wins for the type), and one with no account at all.
    statements.first(2).each { |statement, account| Finance::Transaction.insert_all!([{user_id: user.id, bank_account_id: nil, statement_id: statement.id, booked_on: base + 3, description: "x", original_description: "Payroll", amount: 10, kind: "income", category: "Uncategorized", entry_origin: "import", created_at: now, updated_at: now}]) }
    Finance::Transaction.insert_all!([{user_id: user.id, bank_account_id: nil, statement_id: nil, booked_on: base, description: "x", original_description: "Payroll", amount: 10, kind: "income", category: "Uncategorized", entry_origin: "manual", created_at: now, updated_at: now}])
  end

  def summary(checks)
    checks.map { |c| [c.account.id, c.from_on, c.to_on, c.opening, c.closing, c.movements, c.difference] }
  end

  test "balance_checks and suspect_income_count equal the previous implementations" do
    total = 0
    suspects = 0
    [3, 17, 91].each do |seed|
      user = create(:user)
      other = create(:user)
      build(user, seed: seed)
      build(other, seed: seed + 1)
      [user, other].each do |u|
        expected = ReferenceReport.new(u, today: @today)
        actual = Finance::ReconciliationReport.new(u, today: @today)
        assert_equal summary(expected.balance_checks), summary(actual.balance_checks), "balance checks, seed #{seed}"
        assert_equal expected.suspect_income_count, actual.suspect_income_count, "suspect income, seed #{seed}"
        assert_equal expected.discrepancy_count, actual.discrepancy_count
        total += actual.balance_checks.size
        suspects += actual.suspect_income_count
      end
    end
    assert_operator total, :>, 20
    assert_operator suspects, :>, 5
  end
end
