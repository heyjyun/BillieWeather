require "test_helper"
require "digest"

# RecurringDetector loads only the columns it reads. Its output must equal the previous implementation (full
# models), which the reference below keeps verbatim.
class Finance::RecurringDetectorScalingTest < ActiveSupport::TestCase
  class Reference
    MIN_OCCURRENCES = 3
    LOOKBACK_DAYS = 400

    def initialize(user)
      @user = user
    end

    def call
      state = Finance::Profile.find_by(user_id: @user.id)&.assistant_state || {}
      candidates.filter_map { |key, rows| suggestion_for(key, rows) }
        .reject { |s| dismissed?(state, s.dismiss_key) }
        .sort_by { |s| -s.confidence }
    end

    def dismissed?(state, dismiss_key)
      entry = state["discover:#{dismiss_key}"]
      return false unless entry.is_a?(Hash)
      return true if entry["status"] == "dismissed"
      entry["status"] == "deferred" && entry["until"].to_i > Time.current.to_i * 1000
    end

    def candidates
      scope = @user.finance_transactions.live.where(kind: %w[expense income transfer], recurring_rule_id: nil)
        .where(booked_on: (@user.finance_today - LOOKBACK_DAYS)..@user.finance_today)
      scope.group_by { |row| [row.bank_account_id, row.kind, group_key(row)] }.select { |_, rows| rows.size >= MIN_OCCURRENCES }
    end

    def group_key(row)
      row.merchant_id ? "merchant:#{row.merchant_id}" : "desc:#{row.description.to_s.strip.downcase.gsub(/[0-9]+/, "#")}"
    end

    def suggestion_for(key, rows)
      account_id, kind, group = key
      dates = rows.map(&:booked_on).sort
      gaps = dates.each_cons(2).map { |a, b| (b - a).to_i }
      return nil if gaps.empty?
      median_gap = gaps.sort[gaps.size / 2]
      return nil unless median_gap.positive?
      tolerance = [median_gap * 0.3, 4].max
      return nil unless gaps.all? { |g| (g - median_gap).abs <= tolerance }

      frequency, interval = frequency_for(median_gap)
      return nil unless frequency

      amounts = rows.map { |r| r.amount.abs }
      min, max = amounts.minmax
      mean = amounts.sum / amounts.size
      variable = max > 0 && (max - min) / max > BigDecimal("0.02")

      consistency = 1 - (gaps.map { |g| (g - median_gap).abs }.sum.to_f / gaps.size / [median_gap, 1].max)
      confidence = (consistency.clamp(0, 1) * 0.7 + [rows.size / 6.0, 1].min * 0.3).round(2)

      sample = rows.max_by(&:booked_on)
      signature = Digest::SHA256.hexdigest("#{@user.id}|#{account_id}|#{kind}|#{group}")[0, 24]
      Finance::RecurringDetector::Suggestion.new(
        signature: signature, dismiss_key: signature.to_i(16) % (10**15) + 1,
        name: sample.merchant&.name.presence || sample.description.to_s.first(60),
        kind: kind, category: sample.category, account_id: account_id,
        estimated_amount: Finance::Fx::Registry.fixed(mean.to_r, 2),
        amount_range: variable ? {min: Finance::Fx::Registry.fixed(min.to_r, 2), max: Finance::Fx::Registry.fixed(max.to_r, 2)} : nil,
        frequency: frequency, interval: interval,
        next_expected_date: Finance::Domain.next_occurrence(dates.first, dates.last, frequency, interval).iso8601,
        confidence: confidence, supporting_transaction_ids: rows.sort_by(&:booked_on).last(10).map(&:id)
      )
    end

    def frequency_for(median_gap)
      case median_gap
      when 0..2 then ["daily", 1]
      when 3..10 then ["weekly", 1]
      when 11..20 then ["weekly", 2]
      when 21..45 then ["monthly", 1]
      when 46..135 then ["monthly", (median_gap / 30.0).round]
      when 136..420 then ["yearly", 1]
      end
    end
  end

  def build(user, seed:)
    random = Random.new(seed)
    now = Time.current
    today = user.finance_today
    accounts = 2.times.map { |i| Finance::BankAccount.create!(user: user, name: "D#{seed}-#{i}", account_type: "checking", kind: "cash", manual: true, opening_balance: 0) }
    merchants = ["Netflix", "Gym Club", "Landlord"].map { |name| Finance::Merchant.create!(user: user, name: "#{name} #{seed}") }
    rows = []
    add = lambda do |account:, date:, desc:, amount:, kind: "expense", merchant: nil, category: "Subscriptions", deleted: false, rule: nil|
      rows << {user_id: user.id, bank_account_id: account&.id, merchant_id: merchant&.id, booked_on: date, description: desc, original_description: desc, amount: amount, kind: kind,
               category: category, entry_origin: "manual", deleted_at: (deleted ? now : nil), recurring_rule_id: rule, created_at: now, updated_at: now}
    end
    # monthly, fixed amount, merchant; one row per month for 8 months; a same-day duplicate and a deleted row
    8.times { |m| add.call(account: accounts[0], date: today - 10 - 30 * m, desc: "NETFLIX.COM #{m}", amount: -15.49, merchant: merchants[0]) }
    add.call(account: accounts[0], date: today - 10, desc: "NETFLIX.COM dup", amount: -15.49, merchant: merchants[0], category: "Entertainment")
    add.call(account: accounts[0], date: today - 40, desc: "NETFLIX deleted", amount: -99, merchant: merchants[0], deleted: true)
    # weekly, variable amount, description key with digits, no merchant
    10.times { |w| add.call(account: accounts[0], date: today - 3 - 7 * w, desc: "Coffee Shop ##{random.rand(100..999)}", amount: -BigDecimal(random.rand(300..900)) / 100, category: "Dining") }
    # same descriptions on another account, and as income
    4.times { |m| add.call(account: accounts[1], date: today - 5 - 31 * m, desc: "Landlord rent", amount: -1200, merchant: merchants[2], category: "Housing") }
    4.times { |m| add.call(account: accounts[1], date: today - 2 - 14 * m, desc: "Payroll 2026-#{m}", amount: 2500.55, kind: "income", category: "Income") }
    # irregular gaps (rejected), two occurrences (rejected), yearly, nil account, card_payment kind (ignored), boundary dates
    [0, 3, 40, 41].each { |d| add.call(account: accounts[1], date: today - d * 2, desc: "Random vendor", amount: -20) }
    2.times { |m| add.call(account: accounts[1], date: today - 30 * m, desc: "Twice only", amount: -9) }
    3.times { |y| add.call(account: accounts[0], date: today - 365 * y, desc: "Annual fee", amount: -95, merchant: merchants[1], kind: "transfer") }
    3.times { |m| add.call(account: nil, date: today - 30 * m - 1, desc: "No account", amount: -7) }
    3.times { |m| add.call(account: accounts[0], date: today - 30 * m, desc: "Card pay", amount: -70, kind: "card_payment") }
    [today - 400, today - 401, today + 1].each { |d| add.call(account: accounts[0], date: d, desc: "Edge #{d}", amount: -3) }
    [today - 399, today - 369, today - 339].each { |d| add.call(account: accounts[0], date: d, desc: "Edge in", amount: -3.5) }
    [today - 400, today - 370, today - 340].each { |d| add.call(account: accounts[0], date: d, desc: "Edge on", amount: -3.5) }
    Finance::Transaction.insert_all!(rows)
  end

  test "suggestions equal the previous implementation" do
    seen = 0
    [5, 29].each do |seed|
      user = create(:user)
      other = create(:user)
      [user, other].each { |u| Finance::Profile.find_or_create_by!(user: u) }
      build(user, seed: seed)
      build(other, seed: seed + 100)
      [user, other].each do |u|
        expected = Reference.new(u).call.map(&:to_h)
        actual = Finance::RecurringDetector.new(u).call.map(&:to_h)
        assert_equal expected, actual
        seen += actual.size
      end
    end
    assert_operator seen, :>=, 8
  end
end
