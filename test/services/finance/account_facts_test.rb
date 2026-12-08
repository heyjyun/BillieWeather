require "test_helper"
require "digest"

# Finance::AccountFacts replaces the separate SUM queries of the balance readers with one pass over the ledger.
# Every reader must return exactly what its own queries returned. The reference implementations below are the
# queries as they were before AccountFacts (OverviewData#balances at 5e9f3e85) or the code paths that still
# exist without facts (BankAccount#balance, NativeBalances, BalanceSync.ledger_balances).
class Finance::AccountFactsTest < ActiveSupport::TestCase
  # OverviewData#balances as it was: one grouped SUM, one DISTINCT, one SUM for snapshot accounts and one SUM
  # per statement-based account.
  class ReferenceBalances
    def initialize(user:, profile:, accounts:, account:, currency:, today:)
      @user, @profile, @accounts, @account, @currency, @today = user, profile, accounts, account, currency, today
    end

    def balances
      scoped = scoped_accounts
      movements = rows.where(booked_on: ..@today).group(:bank_account_id).sum(Finance::Amounts::Sql.posted_amount)
      mixed_accounts = @user.finance_transactions.live.joins(:statement, :bank_account)
        .where("finance_statements.currency <> COALESCE(finance_bank_accounts.currency, ?)", @profile.currency)
        .distinct.pluck(:bank_account_id)
      observed = (scoped.any? { |a| !a.manual? }) ? Finance::BalanceSync.summary(user: @user, as_of: @today)[:accounts].index_by { |row| row[:account].id } : {}
      scoped.map do |a|
        from_statement = false
        amount = if (a.balance_pending? && a.manual?) || mixed_accounts.include?(a.id) || (a.opening_balance_on && a.opening_balance_on > @today)
          nil
        elsif a.balance_snapshot?
          a.balance_pending? ? nil : a.opening_balance + snapshot_movements(scoped).fetch(a.id, 0)
        elsif !a.balance_pending? && (a.manual? || a.opening_balance_on.present?)
          a.opening_balance + movements.fetch(a.id, 0)
        else
          from_statement = true
          statement_balance(a, observed[a.id])
        end
        {account: a.id, amount: amount, observation: (observed[a.id]&.slice(:as_of, :status, :balance) if from_statement && !amount.nil?)}
      end
    end

    private

    def snapshot_movements(accounts)
      ids = accounts.select(&:balance_snapshot?).map(&:id)
      return {} if ids.empty?
      Finance::Transaction.live.left_outer_joins(:statement, :bank_account).where(bank_account_id: ids)
        .where("booked_on > finance_bank_accounts.opening_balance_on").where("booked_on <= ?", @today)
        .where("finance_bank_accounts.currency IS NULL OR #{Finance::Amounts::Sql.currency} = finance_bank_accounts.currency")
        .group(:bank_account_id).sum(Finance::Amounts::Sql.posted_amount)
    end

    def scoped_accounts
      @accounts.select { |a| (@account.nil? || a == @account) && (a.currency.presence || @profile.currency) == @currency }
    end

    def rows
      scope = Finance::OverviewData.in_currency(@user.finance_transactions.live, @currency, @profile.currency)
      @account ? scope.where(bank_account_id: @account.id) : scope
    end

    def statement_balance(account, row)
      return unless row && row[:as_of] && row[:as_of] <= @today && row[:statement].currency == @currency
      if account.liability?
        return unless row[:credit_balance] && row[:statement].closing_balance_on == row[:as_of]
        opening = -row[:credit_balance]
      else
        return unless row[:status] == "known"
        opening = row[:balance]
      end
      opening + rows.where(bank_account_id: account.id, booked_on: (row[:as_of] + 1)..@today).sum(Finance::Amounts::Sql.posted_amount)
    end
  end

  setup do
    @user = create(:user)
    @other = create(:user)
    @today = Date.new(2026, 6, 15)
    [@user, @other].each { |user| Finance::Profile.find_or_create_by!(user: user) }
    @profile = Finance::Profile.find_by(user: @user)
  end

  # A ledger with every shape the readers distinguish, built from a seed so that failures reproduce.
  def build_ledger(user, seed:, entries: 500)
    random = Random.new(seed)
    now = Time.current
    shapes = [
      {manual: true, account_type: "checking", currency: "USD", balance_snapshot: true, opening_balance_on: @today - 200, opening_balance: 1000},
      {manual: true, account_type: "savings", currency: "USD", balance_snapshot: true, opening_balance_on: @today + 5, opening_balance: 50},
      {manual: true, account_type: "cash", currency: "USD", opening_balance: 20},
      {manual: true, account_type: "cash", currency: "USD", balance_pending: true},
      {manual: true, account_type: "cash", currency: "EUR", balance_snapshot: true, opening_balance_on: @today - 30, opening_balance: 300},
      {manual: true, account_type: "investment", currency: nil, opening_balance: 5},
      {manual: true, account_type: "loan", currency: "USD", balance_snapshot: true, opening_balance_on: @today - 400, opening_balance: -9000, archived_at: now},
      {manual: false, account_type: "checking", currency: "USD"},
      {manual: false, account_type: "savings", currency: "USD"},
      {manual: false, account_type: "credit_card", currency: "USD"},
      {manual: false, account_type: "checking", currency: "EUR"},
      {manual: false, account_type: "checking", currency: nil},
      {manual: false, account_type: "checking", currency: "USD", opening_balance_on: @today - 100, opening_balance: 75},
      {manual: false, account_type: "savings", currency: "USD", balance_snapshot: true, opening_balance_on: @today - 60, opening_balance: 640}
    ]
    account_rows = shapes.each_with_index.map do |shape, i|
      type = shape.fetch(:account_type)
      kind = if Finance::Domain.liability?(type) then "credit"
      elsif %w[checking savings].include?(type) then "cash"
      else
        "unknown"
      end
      {user_id: user.id, name: "Account #{i}", custom_name: nil, account_type: type, kind: kind, currency: nil, manual: true, bank_name: (shape[:manual] ? nil : "Bank"),
       last4: (shape[:manual] ? nil : format("%04d", i)), identity_key: (shape[:manual] ? nil : Digest::SHA256.hexdigest("facts-#{user.id}-#{i}")),
       opening_balance: 0, opening_balance_on: nil, balance_snapshot: false, balance_pending: false, archived_at: nil, sort_order: i,
       created_at: now, updated_at: now}.merge(shape)
    end
    Finance::BankAccount.insert_all!(account_rows)
    accounts = Finance::BankAccount.where(user_id: user.id).order(:sort_order).to_a

    statement_rows = []
    accounts.reject(&:manual?).each do |account|
      dates = [@today - 150, @today - 90, @today - 45, @today - 12, @today + 20].sample(1 + random.rand(4), random: random)
      dates.each_with_index do |date, n|
        currency = (random.rand(6).zero? ? "EUR" : account.currency) || "USD"
        dated = random.rand(8) != 0
        statement_rows << {user_id: user.id, filename: "s-#{account.id}-#{n}.csv", currency: currency, sha256: Digest::SHA256.hexdigest("st-#{account.id}-#{n}-#{seed}"),
                           transaction_count: 1, bank_account_id: account.id, closing_balance: (random.rand(5).zero? ? nil : BigDecimal(random.rand(-500_00..900_00)) / 100),
                           closing_balance_on: (dated ? date : nil), balance_observed_on: (random.rand(4).zero? ? date + random.rand(0..3) : nil),
                           created_at: now - n.minutes, updated_at: now}
      end
    end
    statement_rows << {user_id: user.id, filename: "unassigned.csv", currency: "USD", sha256: Digest::SHA256.hexdigest("unassigned-#{user.id}-#{seed}"), transaction_count: 1,
                       bank_account_id: nil, closing_balance: 10, closing_balance_on: @today - 3, balance_observed_on: nil, created_at: now, updated_at: now}
    Finance::Statement.insert_all!(statement_rows)
    statements = Finance::Statement.where(user_id: user.id).where.not(bank_account_id: nil).group_by(&:bank_account_id)

    rows = entries.times.map do |n|
      account = (random.rand(40).zero? ? nil : accounts.sample(random: random))
      statement = (account && !account.manual? && random.rand(4) != 0) ? statements[account.id]&.sample(random: random) : nil
      amount = BigDecimal(random.rand(-400_00..400_00)) / 100
      shape = random.rand(100)
      settled = shape.between?(0, 5)
      foreign = shape.between?(6, 11)
      pending = shape.between?(12, 15)
      status = if shape.between?(16, 17) then "cancelled"
      elsif shape == 18 then "reversed"
      elsif pending then "pending"
      else
        "posted"
      end
      settlement = if settled then "settled"
      elsif shape.between?(19, 21) then "unsettled"
      elsif shape == 22 then "partially_settled"
      else
        "not_required"
      end
      partial = settlement == "partially_settled"
      {user_id: user.id, bank_account_id: account&.id, statement_id: statement&.id,
       booked_on: @today - random.rand(-12..420), description: "Entry #{n}", original_description: "Entry #{n}", amount: amount,
       kind: %w[expense expense expense income refund transfer adjustment card_payment].sample(random: random), category: "Uncategorized",
       entry_origin: statement ? "import" : "manual", deleted_at: (random.rand(25).zero? ? now : nil), bank_posting_status: status, settlement_status: settlement,
       settled_amount: ((settled || partial) ? (amount * BigDecimal("0.9137")).round(4) : nil), settled_currency: ((settled || partial) ? %w[USD EUR JPY].sample(random: random) : nil),
       settled_on: (settled ? @today - random.rand(0..400) : nil), source_currency: (foreign ? %w[EUR GBP].sample(random: random) : nil),
       original_amount: (foreign ? amount.abs : nil), original_currency: (foreign ? "EUR" : nil), excluded: random.rand(30).zero?, created_at: now, updated_at: now}
    end
    Finance::Transaction.insert_all!(rows)
    accounts
  end

  def facts_for(user, today, accounts: nil)
    Finance::AccountFacts.new(user: user, today: today, profile_currency: Finance::Profile.find_by(user: user).currency, accounts: accounts)
  end

  def new_balances(user, profile, accounts, account, currency, today, facts: nil)
    Finance::OverviewData.new(user: user, profile: profile, accounts: accounts, account: account, currency: currency, period: nil, today: today, facts: facts)
      .balances.map { |row| {account: row[:account].id, amount: row[:amount], observation: row[:observation]&.slice(:as_of, :status, :balance)} }
  end

  def queries
    statements = []
    subscriber = ActiveSupport::Notifications.subscribe("sql.active_record") do |event|
      statements << event.payload[:sql] unless event.payload[:cached] || event.payload[:name] == "SCHEMA"
    end
    ActiveRecord::Base.uncached { yield }
    statements
  ensure
    ActiveSupport::Notifications.unsubscribe(subscriber)
  end

  test "overview balances equal the per-reader queries for every currency, scope and day" do
    [11, 23, 47].each do |seed|
      user = create(:user)
      profile = Finance::Profile.find_or_create_by!(user: user)
      accounts = build_ledger(user, seed: seed)
      [@today, @today - 40, @today - 200, @today + 30].each do |today|
        shared = facts_for(user, today, accounts: accounts)
        %w[USD EUR JPY].each do |currency|
          ([nil] + accounts.select { |a| (a.currency.presence || profile.currency) == currency }.first(4)).each do |account|
            expected = ReferenceBalances.new(user: user, profile: profile, accounts: accounts, account: account, currency: currency, today: today).balances
            context = "seed #{seed}, #{today}, #{currency}, account #{account&.sort_order.inspect}"
            assert_equal expected, new_balances(user, profile, accounts, account, currency, today), "own facts: #{context}"
            assert_equal expected, new_balances(user, profile, accounts, account, currency, today, facts: shared), "shared facts: #{context}"
          end
        end
      end
      assert accounts.count { |a| new_balances(user, profile, accounts, a, a.currency.presence || profile.currency, @today).first[:amount] }.positive?, "the ledger has known balances"
    end
  end

  test "a snapshot account's overview balance is BankAccount#balance on that day" do
    accounts = build_ledger(@user, seed: 5)
    [@today, @today - 31, @today - 250].each do |today|
      facts = facts_for(@user, today, accounts: accounts)
      accounts.select(&:balance_snapshot?).reject(&:balance_pending?).each do |account|
        next if account.opening_balance_on > today
        assert_equal account.balance(as_of: today), account.opening_balance + facts.snapshot_movement(account), "account #{account.sort_order} on #{today}"
      end
    end
  end

  test "the reconciliation evidence and its ledger balances equal BalanceSync's own queries" do
    [3, 8, 21, 34].each do |seed|
      user = create(:user)
      Finance::Profile.find_or_create_by!(user: user)
      accounts = build_ledger(user, seed: seed)
      facts = facts_for(user, user.finance_today, accounts: accounts)
      expected = Finance::BalanceSync.reconciliation_evidence(user)
      actual = Finance::BalanceSync.reconciliation_evidence(user, facts: facts)
      assert_equal expected.keys.sort, actual.keys.sort, "seed #{seed}"
      assert_equal expected.transform_values { |row| row.slice(:balance, :as_of, :status) }, actual.transform_values { |row| row.slice(:balance, :as_of, :status) }
      pairs = facts.evidence_dates.map { |id, as_of| [accounts.find { |a| a.id == id }, as_of] }
      ledger = Finance::BalanceSync.ledger_balances(pairs)
      pairs.each do |account, as_of|
        assert_equal ledger[account.id], facts.evidence_balance(account), "seed #{seed}, account #{account.sort_order}"
        if as_of && !(account.balance_snapshot? && account.opening_balance_on.nil?)
          assert_equal account.balance(as_of: as_of), facts.evidence_balance(account), "seed #{seed}, account #{account.sort_order} vs #balance"
        end
      end
    end
  end

  test "native currency balances equal NativeBalances' own queries" do
    [2, 13, 29].each do |seed|
      user = create(:user)
      Finance::Profile.find_or_create_by!(user: user)
      accounts = build_ledger(user, seed: seed)
      Finance::Fx::Portfolio::Pocket.insert_all!([
        {bank_account_id: accounts[0].id, currency: "EUR", amount: 120, observed_on: @today - 20, created_at: Time.current, updated_at: Time.current},
        {bank_account_id: accounts[7].id, currency: "JPY", amount: 9000, observed_on: @today - 300, created_at: Time.current, updated_at: Time.current}
      ])
      [@today, @today - 75].each do |today|
        ids = accounts.map(&:id)
        expected = Finance::Amounts::NativeBalances.new(user: user, as_of: today, account_ids: ids).by_account.transform_values { |rows| rows.map(&:to_h) }
        facts = facts_for(user, today, accounts: accounts)
        actual = Finance::Amounts::NativeBalances.new(user: user, as_of: today, account_ids: ids, facts: facts, accounts: accounts).by_account.transform_values { |rows| rows.map(&:to_h) }
        assert_equal expected, actual, "seed #{seed}, #{today}"
        subset = ids.first(3)
        assert_equal Finance::Amounts::NativeBalances.new(user: user, as_of: today, account_ids: subset).by_account.transform_values { |rows| rows.map(&:to_h) },
          Finance::Amounts::NativeBalances.new(user: user, as_of: today, account_ids: subset, facts: facts).by_account.transform_values { |rows| rows.map(&:to_h) }
      end
      # Facts for another day are not used: the reader falls back to its own query.
      stale = facts_for(user, @today - 1, accounts: accounts)
      assert_equal Finance::Amounts::NativeBalances.new(user: user, as_of: @today, account_ids: accounts.map(&:id)).by_account.transform_values { |rows| rows.map(&:to_h) },
        Finance::Amounts::NativeBalances.new(user: user, as_of: @today, account_ids: accounts.map(&:id), facts: stale).by_account.transform_values { |rows| rows.map(&:to_h) }
    end
  end

  test "entry counts and the newest entry and adjustment dates equal the grouped queries" do
    accounts = build_ledger(@user, seed: 77)
    facts = facts_for(@user, @today, accounts: accounts)
    live = @user.finance_transactions.live
    counts = live.group(:bank_account_id).count
    last_entry = live.group(:bank_account_id).maximum(:booked_on)
    last_adjustment = live.where(kind: "adjustment", booked_on: ..@today).group(:bank_account_id).maximum(:booked_on)
    accounts.each do |account|
      assert_equal counts.fetch(account.id, 0), facts.entry_count(account.id)
      assert_equal last_entry[account.id], facts.last_entry_on(account.id)
      assert_equal last_adjustment[account.id], facts.last_adjustment_on(account.id)
    end
    assert_equal live.distinct.pluck(:bank_account_id).compact.sort, accounts.select { |a| facts.entry_count(a.id).positive? }.map(&:id).sort
  end

  test "facts never contain another person's accounts, entries or statements" do
    mine = build_ledger(@user, seed: 1)
    theirs = build_ledger(@other, seed: 1)
    facts = facts_for(@user, @today)
    assert_equal [], facts.groups.keys & theirs.map(&:id)
    assert facts.groups.keys.all? { |id| mine.map(&:id).include?(id) }
    assert facts.statements.all? { |statement| statement.user_id == @user.id }
    assert_equal [], (facts.observed.keys | facts.evidence_dates.keys) & theirs.map(&:id)
    # Accounts handed in by a caller are filtered to the owner.
    mixed = facts_for(@user, @today, accounts: mine + theirs)
    assert_equal mine.map(&:id).sort, mixed.accounts.map(&:id).sort
    before = new_balances(@user, @profile, mine, nil, "USD", @today)
    Finance::Transaction.where(user_id: @other.id).update_all("amount = amount + 1000")
    assert_equal before, new_balances(@user, @profile, mine, nil, "USD", @today)
  end

  test "entries booked on, before and after the statement date fall on the right side of it" do
    now = Time.current
    day = @today - 10
    rows = %w[checking credit_card savings].each_with_index.map do |type, i|
      {user_id: @user.id, name: "Checking", account_type: type, kind: ((type == "credit_card") ? "credit" : "cash"), currency: "USD", manual: false, bank_name: "Bank",
       last4: format("%04d", i), identity_key: Digest::SHA256.hexdigest("edge-#{i}"), sort_order: i, balance_snapshot: i == 2, opening_balance: ((i == 2) ? 40 : 0),
       opening_balance_on: ((i == 2) ? day - 1 : nil), created_at: now, updated_at: now}
    end
    Finance::BankAccount.insert_all!(rows)
    accounts = Finance::BankAccount.where(user_id: @user.id).order(:sort_order).to_a
    Finance::Statement.insert_all!(accounts.map { |account|
      {user_id: @user.id, filename: "e-#{account.id}.csv", currency: "USD", sha256: Digest::SHA256.hexdigest("e-#{account.id}"), transaction_count: 1, bank_account_id: account.id,
       closing_balance: 500, closing_balance_on: day, created_at: now, updated_at: now}
    })
    amounts = {-2 => 1, -1 => 2, 0 => 4, 1 => 8, 2 => 16}
    Finance::Transaction.insert_all!(accounts.flat_map { |account|
      amounts.map { |offset, amount|
        {user_id: @user.id, bank_account_id: account.id, booked_on: day + offset, description: "d", original_description: "d", amount: amount, kind: "income",
         category: "Uncategorized", entry_origin: "manual", created_at: now, updated_at: now}
      }
    })
    expected = ReferenceBalances.new(user: @user, profile: @profile, accounts: accounts, account: nil, currency: "USD", today: @today).balances
    assert_equal expected, new_balances(@user, @profile, accounts, nil, "USD", @today)
    # Statement 500 on `day`, then only the entries after it: 8 + 16. The card reads its printed balance as owed.
    assert_equal [BigDecimal(524), BigDecimal(-476)], expected.first(2).map { |row| row[:amount] }
    facts = facts_for(@user, @today, accounts: accounts)
    ledger = Finance::BalanceSync.ledger_balances(accounts.map { |account| [account, day] })
    known = accounts.select { |account| facts.evidence_dates.key?(account.id) }
    assert_equal %w[checking savings], known.map(&:account_type)
    known.each { |account| assert_equal ledger[account.id], facts.evidence_balance(account), account.account_type }
    # Only accounts with a known statement have an evidence balance; asking for another is an error, not a 0.
    assert_raises(KeyError) { facts.evidence_balance(accounts[1]) }
    # Up to and including the statement date: 1 + 2 + 4; the snapshot account only after its opening date: 40 + 4.
    assert_equal [BigDecimal(7), BigDecimal(44)], [facts.evidence_balance(accounts[0]), facts.evidence_balance(accounts[2])]
    assert_equal Finance::BalanceSync.reconciliation_evidence(@user).keys.sort, Finance::BalanceSync.reconciliation_evidence(@user, facts: facts).keys.sort
  end

  test "amounts stay exact decimals" do
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "Exact", account_type: "cash", currency: "USD", opening_balance: BigDecimal("0.10"),
      opening_balance_on: @today - 10, balance_snapshot: true)
    now = Time.current
    entry = {user_id: @user.id, bank_account_id: account.id, booked_on: @today, description: "x", original_description: "x", amount: BigDecimal("0.10"), kind: "income",
             category: "Uncategorized", entry_origin: "manual", settlement_status: "not_required", settled_amount: nil, settled_currency: nil, created_at: now, updated_at: now}
    Finance::Transaction.insert_all!(3.times.map { |n| entry.merge(booked_on: @today - n) } +
      [entry.merge(amount: BigDecimal(5), settlement_status: "settled", settled_amount: BigDecimal("0.3333"), settled_currency: "USD")])
    amount = new_balances(@user, @profile, [account], nil, "USD", @today).first[:amount]
    assert_kind_of BigDecimal, amount
    assert_equal BigDecimal("0.7333"), amount
    assert_equal account.balance(as_of: @today), amount
  end

  test "an empty ledger and an owner without statements read as nothing, not as an error" do
    facts = facts_for(@user, @today)
    assert_equal({}, facts.groups)
    assert_equal({}, facts.native_sums)
    assert_equal [], facts.mixed_account_ids
    account = Finance::BankAccount.create!(user: @user, manual: true, name: "New", account_type: "cash", currency: "USD", opening_balance: 12)
    assert_equal [{account: account.id, amount: BigDecimal(12), observation: nil}], new_balances(@user, @profile, [account], nil, "USD", @today)
  end

  test "the accounts table reads the ledger once, however many statement-based accounts there are" do
    build_ledger(@user, seed: 9)
    count = lambda do
      table = Finance::AccountTableData.new(user: @user, profile: @profile, today: @user.finance_today)
      queries {
        table.rows
        table.positions
        table.consolidated
      }
    end
    count.call # the user's associations are loaded once per object, not per table
    statements = count.call
    ledger_reads = statements.select { |sql| sql.include?("finance_transactions") }
    assert_equal 1, ledger_reads.size, ledger_reads.map { |sql| sql.first(160) }.join("\n")
    assert_equal 1, statements.count { |sql| sql.match?(/FROM "finance_statements"/) }
    before = statements.size
    build_ledger(create(:user), seed: 9) # someone else's ledger changes nothing
    now = Time.current
    Finance::BankAccount.insert_all!(6.times.map { |n|
      {user_id: @user.id, name: "Checking", account_type: "checking", kind: "cash", currency: "USD", manual: false, bank_name: "Bank", last4: format("%04d", 9000 + n),
       identity_key: Digest::SHA256.hexdigest("more-#{n}"), sort_order: 100 + n, created_at: now, updated_at: now}
    })
    Finance::Statement.insert_all!(Finance::BankAccount.where(user_id: @user.id).where("sort_order >= 100").map { |account|
      {user_id: @user.id, filename: "m-#{account.id}.csv", currency: "USD", sha256: Digest::SHA256.hexdigest("m-#{account.id}"), transaction_count: 1, bank_account_id: account.id,
       closing_balance: 100, closing_balance_on: @user.finance_today - 3, created_at: now, updated_at: now}
    })
    assert_equal before, count.call.size, "the number of statements does not grow with the number of accounts"
  end
end
