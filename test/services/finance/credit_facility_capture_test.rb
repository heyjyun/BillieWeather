require "test_helper"

# Structured credit lines (finance_credit_facility_profiles / _instruments) written by Finance::AccountCapture:
# one liability per shared line, cards as payment instruments with their currency subledger and settlement,
# unknown values never turned into 0, database constraints as the last line of defence.
class Finance::CreditFacilityCaptureTest < ActiveSupport::TestCase
  setup do
    travel_to Time.zone.local(2026, 12, 2, 12)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @capture = Finance::AccountCapture.new(@user, "USD")
  end

  teardown { travel_back }

  def line(**extra)
    {"name" => "CMB Credit", "type" => "credit_card", "currency" => "CNY", "institution" => "China Merchants Bank", "last4" => "", "amount" => "", "date" => "",
     "credit_limit" => "170000", "available_credit" => "99251.30", "shared_credit" => "true", "installments" => "true",
     "cards" => [{"currency" => "CNY", "label" => "CNY card"}, {"currency" => "USD", "label" => "USD card", "settles_into" => "CNY", "settlement_mode" => "partial"}]}.merge(extra)
  end

  def create!(rows) = @capture.call(key: SecureRandom.uuid, rows: rows, source: "text", confirmed: true)

  test "a shared line is ONE liability with structured facts, two linked cards and a USD subledger" do
    ids = create!([line])
    account = @user.finance_bank_accounts.find(ids.first)
    assert_equal [1, "credit_card", true, BigDecimal("170000"), nil], [ids.size, account.account_type, account.balance_pending, account.credit_limit, account.note]
    profile = Finance::CreditFacilityProfile.find_by!(bank_account: account)
    assert_equal({shared: true, credit_limit: "170000.00", available_credit: "99251.30", available_credit_on: "2026-12-02", utilized_credit: "70748.70",
      outstanding_known: false, installments: "present",
      cards: [{label: "CNY card", currency: "CNY"}, {label: "USD card", currency: "USD", settles_into: "CNY", settlement_mode: "partial"}]}, profile.summary)
    assert_equal %w[CNY USD], account.currency_ledgers.order(:currency_code).pluck(:currency_code)
    assert_equal 2, account.payment_instruments.count
    assert_nil Finance::BankAccount.balances_for(@user)[account.id], "the amount owed stays unknown"
  end

  test "unknown available credit stays unknown; utilized credit is then unknown too" do
    ids = create!([line("available_credit" => "", "cards" => nil, "shared_credit" => nil).compact])
    profile = Finance::CreditFacilityProfile.find_by!(bank_account_id: ids.first)
    assert_nil profile.available_credit
    assert_nil profile.available_credit_on
    assert_nil profile.utilized_credit
    assert_equal false, profile.shared
  end

  test "a stated amount owed is known" do
    ids = create!([line("amount" => "1200.50", "date" => "2026-12-01")])
    profile = Finance::CreditFacilityProfile.find_by!(bank_account_id: ids.first)
    assert_equal "known", profile.outstanding_status
    assert_equal BigDecimal("-1200.50"), @user.finance_bank_accounts.find(ids.first).opening_balance
  end

  test "available credit above the limit, a card settling into its own currency, or facility fields on an asset are refused; nothing is written" do
    [line("available_credit" => "200000"), line("cards" => [{"currency" => "CNY", "label" => "x", "settles_into" => "CNY", "settlement_mode" => "full"}]),
     line("type" => "savings")].each do |row|
      assert_raises(Finance::AccountCapture::Invalid) { create!([row]) }
    end
    assert_equal 0, @user.finance_bank_accounts.count
    assert_equal 0, Finance::CreditFacilityProfile.count
  end

  test "database constraints hold even without the model" do
    ids = create!([line])
    profile = Finance::CreditFacilityProfile.find_by!(bank_account_id: ids.first)
    link = profile.instrument_links.first
    violations = [-> { profile.update_columns(available_credit: 1, available_credit_on: nil) }, -> { profile.update_columns(outstanding_status: "zero") },
      -> { link.update_columns(settles_into_currency: "USD", settlement_mode: nil) }]
    violations.each do |violation|
      assert_raises(ActiveRecord::StatementInvalid) { ActiveRecord::Base.transaction(requires_new: true) { violation.call } }
    end
  end

  test "undo removes the line, its profile, cards and links; deleting the account cascades" do
    key = SecureRandom.uuid
    ids = @capture.call(key: key, rows: [line], source: "text", confirmed: true)
    @capture.undo(key)
    assert_equal 0, @user.finance_bank_accounts.where(id: ids).count
    assert_equal 0, Finance::CreditFacilityProfile.count
    assert_equal 0, Finance::CreditFacilityInstrument.count
    assert_equal 0, Finance::PaymentInstrument.where(user_id: @user.id).count
  end

  test "another person's account cannot carry this person's profile" do
    other = create(:onboarded_user)
    foreign = other.finance_bank_accounts.create!(manual: true, name: "X", account_type: "credit_card", currency: "USD")
    profile = Finance::CreditFacilityProfile.new(user: @user, bank_account: foreign, source: "manual")
    refute profile.valid?
    assert_includes profile.errors.details[:bank_account].map { |d| d[:error] }, :same_owner
  end
end
