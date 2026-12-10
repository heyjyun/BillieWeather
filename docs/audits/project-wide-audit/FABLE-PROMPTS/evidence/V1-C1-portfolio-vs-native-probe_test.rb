require "test_helper"

class V1C1Test < ActiveSupport::TestCase
  setup do
    @user = create(:user)
    @day = Date.new(2026, 11, 20)
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "CNY" => "8"}, provider: "Fixture", effective_on: @day - 1,
      fetched_at: ((@day - 1).to_time.utc + 3600).iso8601), synchronized_at: Time.now.utc)
    Finance::Profile.create!(user: @user, currency: "USD") rescue nil
    @a = Finance::BankAccount.create!(user: @user, manual: true, name: "A", currency: "USD", account_type: "checking", opening_balance: 100, opening_balance_on: @day - 30)
    @b = Finance::BankAccount.create!(user: @user, manual: true, name: "B", currency: "USD", account_type: "checking", opening_balance: 0, opening_balance_on: @day - 30)
    Finance::Fx::Portfolio::Pocket.create!(bank_account: @a, currency: "CNY", amount: 800, observed_on: @day - 10)
    tx(@a, -80, "CNY", @day - 5)   # after observation
    tx(@b, 160, "CNY", @day - 5)   # foreign posting, no observation
  end

  def tx(acct, amount, cur, on)
    Finance::Transaction.create!(user: @user, bank_account: acct, booked_on: on, description: "X", amount: amount,
      source_currency: cur, kind: (amount.negative? ? "expense" : "income"), category: (amount.negative? ? "Shopping" : "Income"), entry_origin: "manual").tap { |t| t.update_columns(bank_posting_status: "posted", settlement_status: "not_required") }
  end

  test "probe" do
    natives = Finance::Amounts::NativeBalances.new(user: @user, as_of: @day).by_account
    puts "\nNATIVE A: #{natives[@a.id].map { |r| [r.currency, r.amount.to_s('F')] }.inspect}"
    puts "NATIVE B: #{natives[@b.id].map { |r| [r.currency, r.amount.to_s('F')] }.inspect}"
    r = Finance::Fx::Portfolio.new(user: @user, on: @day).value(to: "USD")
    puts "PORTFOLIO rows: #{r[:rows].map { |x| [x[:account], x[:original_currency], x[:original_amount], x[:converted_amount]] }.inspect}"
    puts "PORTFOLIO net_worth: #{r.dig(:totals, :net_worth)} complete=#{r[:complete]}"
  end
end
class V1C1Test
  test "rows" do
    puts Finance::Transaction.where(user_id: @user.id).map { |t| [t.bank_account_id, t.amount.to_s, t.source_currency, t.bank_posting_status, t.settlement_status, t.booked_on.to_s, t.original_currency, t.original_amount&.to_s].inspect }
  end
end
