require "test_helper"

# AccountTableData#recent reads each account's latest entries with one index probe per account. The ranking
# query it replaced (ROW_NUMBER over the whole ledger) is kept here as the reference.
class Finance::AccountTableRecentTest < ActiveSupport::TestCase
  def reference(user, accounts, profile, limit)
    ranked = user.finance_transactions.live.where.not(bank_account_id: nil)
      .select("finance_transactions.*, ROW_NUMBER() OVER (PARTITION BY bank_account_id ORDER BY booked_on DESC, id DESC) AS position")
    by_id = accounts.index_by(&:id)
    Finance::Transaction.from(ranked, :finance_transactions).where("position <= ?", limit).order(:bank_account_id, booked_on: :desc, id: :desc).each_with_object({}) do |entry, out|
      account = by_id[entry.bank_account_id]
      next unless account
      (out[account.id.to_s] ||= []) << {date: entry.booked_on.iso8601, description: entry.description.to_s.first(80), amount: (entry.amount.to_d * 100).round.to_i,
                                        currency: account.currency.presence || profile.currency}
    end
  end

  def ledger(user, seed)
    random = Random.new(seed)
    now = Time.current
    accounts = 6.times.map do |n|
      Finance::BankAccount.create!(user: user, manual: true, name: "A#{n}", account_type: %w[checking cash credit_card].sample(random: random), currency: [nil, "USD", "EUR"].sample(random: random),
        opening_balance: 0, sort_order: n)
    end
    rows = []
    accounts.each_with_index do |account, index|
      next if index == 5 # an account without entries
      count = [0, 1, 4, 5, 6, 40][random.rand(6)]
      count.times do |n|
        # Few distinct days, so the id decides between entries of the same day.
        rows << {user_id: user.id, bank_account_id: account.id, booked_on: Date.new(2026, 7, 1) + random.rand(4), description: "#{account.name}-#{n}", original_description: "x",
                 amount: BigDecimal(random.rand(-9999..9999)) / 100, kind: "expense", category: "Groceries", entry_origin: "manual",
                 deleted_at: ((random.rand(5) == 0) ? now : nil), created_at: now, updated_at: now}
      end
    end
    # Entries on no account never appear.
    3.times { |n| rows << {user_id: user.id, bank_account_id: nil, booked_on: Date.new(2026, 8, 1), description: "loose-#{n}", original_description: "x", amount: 1, kind: "expense", category: "Groceries", entry_origin: "manual", deleted_at: nil, created_at: now, updated_at: now} }
    Finance::Transaction.insert_all!(rows) if rows.any?
    # Superseded and settled-away entries are not live.
    live = user.finance_transactions.where(deleted_at: nil).where.not(bank_account_id: nil).order(:id).to_a
    if live.size > 4
      live.first(live.size - 1).sample(3, random: random).each_with_index do |entry, n|
        # Only a receipt entry can be superseded (check constraint).
        entry.update_columns(n.even? ? {superseded_by_id: live.last.id, entry_origin: "receipt"} : {settled_into_id: live.last.id})
      end
    end
    accounts
  end

  test "the latest entries per account equal the ranking query's, ties and non-live entries included" do
    [1, 2, 3, 5, 8, 13].each do |seed|
      user = create(:user)
      other = create(:user)
      profile = Finance::Profile.find_or_create_by!(user: user)
      accounts = ledger(user, seed)
      ledger(other, seed + 100)
      table = Finance::AccountTableData.new(user: user, profile: profile, today: Date.new(2026, 9, 1))
      [1, 5, 7].each do |limit|
        expected = reference(user, accounts, profile, limit)
        actual = table.recent(limit: limit)
        assert_equal expected, actual, "seed #{seed}, limit #{limit}"
        assert_equal expected.keys, actual.keys, "account order, seed #{seed}"
      end
      assert table.recent.values.all? { |entries| entries.size <= 5 }
      assert_empty table.recent.keys & other.finance_bank_accounts.pluck(:id).map(&:to_s), "never another person's account"
    end
  end

  # PWA-029: an entry is shown in the amount and currency it resolves to (Amounts::Sql BASIS): the settled amount
  # when there is one, else the recorded amount in its own (source) currency, never relabelled as the account's.
  test "a foreign-currency entry is shown in its settled or denominated currency" do
    user = create(:user)
    profile = Finance::Profile.find_or_create_by!(user: user)
    card = Finance::BankAccount.create!(user: user, manual: true, name: "Card", account_type: "credit_card", currency: "CNY", opening_balance: 0)
    now = Time.current
    base = {user_id: user.id, bank_account_id: card.id, original_description: "x", kind: "expense", category: "Groceries", entry_origin: "manual", created_at: now, updated_at: now}
    Finance::Transaction.insert_all!([
      base.merge(booked_on: Date.new(2026, 7, 3), description: "settled", amount: -12.5, source_currency: "EUR", settled_amount: -98.76, settled_currency: "CNY",
        settlement_status: "settled"),
      base.merge(booked_on: Date.new(2026, 7, 2), description: "unsettled", amount: -12.5, source_currency: "EUR", settled_amount: nil, settled_currency: nil,
        settlement_status: "unsettled"),
      base.merge(booked_on: Date.new(2026, 7, 1), description: "home", amount: -20, source_currency: nil, settled_amount: nil, settled_currency: nil,
        settlement_status: "not_required")
    ])
    table = Finance::AccountTableData.new(user: user, profile: profile, today: Date.new(2026, 9, 1))
    assert_equal [{date: "2026-07-03", description: "settled", amount: -9876, currency: "CNY"},
      {date: "2026-07-02", description: "unsettled", amount: -1250, currency: "EUR"},
      {date: "2026-07-01", description: "home", amount: -2000, currency: "CNY"}], table.recent[card.id.to_s]
  end

  # The database ties an entry's account to the entry's owner (fk_transactions_bank_account_owner), so the
  # owner filter on both sides of the join is a second guard, not the only one.
  test "another person's accounts and entries never appear" do
    user = create(:user)
    other = create(:user)
    profile = Finance::Profile.find_or_create_by!(user: user)
    mine = Finance::BankAccount.create!(user: user, manual: true, name: "Mine", account_type: "cash", currency: "USD", opening_balance: 0)
    theirs = Finance::BankAccount.create!(user: other, manual: true, name: "Theirs", account_type: "cash", currency: "USD", opening_balance: 0)
    now = Time.current
    base = {booked_on: Date.new(2026, 7, 1), original_description: "x", amount: 5, kind: "expense", category: "Groceries", entry_origin: "manual", created_at: now, updated_at: now}
    Finance::Transaction.insert_all!([base.merge(user_id: user.id, bank_account_id: mine.id, description: "mine"), base.merge(user_id: other.id, bank_account_id: theirs.id, description: "theirs")])
    table = Finance::AccountTableData.new(user: user, profile: profile, today: Date.new(2026, 9, 1))
    assert_equal({mine.id.to_s => [{date: "2026-07-01", description: "mine", amount: 500, currency: "USD"}]}, table.recent)
  end
end
