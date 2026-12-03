require "test_helper"

# Finance::AccountCapture: reviewed accounts from the Accounts & Assets assistant (text, screenshot, Billie AI)
# and from Quick Add ("manual"). Currency is the account's own and independent of the person's region.
class Finance::AccountCaptureTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @capture = Finance::AccountCapture.new(@user, "USD")
  end

  def row(**attrs) = {"name" => "Everyday", "type" => "checking", "currency" => "USD", "institution" => "", "last4" => "", "amount" => "", "date" => ""}.merge(attrs.transform_keys(&:to_s))

  # Dates are the person's own today (User#finance_today), which is what AccountCapture compares with:
  # Date.current is the UTC date and is "tomorrow" for a person west of UTC during the first hours of the UTC day.
  def create!(rows, source: "manual") = @capture.call(key: SecureRandom.uuid, rows: rows, source: source, confirmed: true)

  test "Quick Add keeps any registered currency, independent of the region, and an empty balance stays unknown" do
    ids = create!([row(name: "Yen", currency: "JPY"), row(name: "Euro savings", type: "savings", currency: "EUR", amount: "1500.25", date: @user.finance_today.iso8601)])
    yen, euro = @user.finance_bank_accounts.where(id: ids).order(:id)
    assert_equal ["JPY", true, nil], [yen.currency, yen.balance_pending, yen.balance]
    assert_equal ["EUR", false, BigDecimal("1500.25")], [euro.currency, euro.balance_pending, euro.balance]
    assert_raises(Finance::AccountCapture::Invalid) { create!([row(name: "Bad", currency: "XYZ")]) }
    assert_raises(Finance::AccountCapture::Invalid) { create!([row(name: "Bad", currency: "usd")]) }
  end

  test "reviewed balances and facility amounts must fit the currency and storage precision" do
    yen = row(type: "credit_card", currency: "JPY", date: @user.finance_today.iso8601)
    %w[amount credit_limit available_credit].each do |field|
      assert_raises(Finance::AccountCapture::Invalid) { create!([yen.merge(field => "1.25")]) }
    end
    assert_empty @user.finance_bank_accounts
    id = create!([yen.merge("amount" => "30.000", "credit_limit" => "100", "available_credit" => "70.00")]).first
    assert_equal(-30, @user.finance_bank_accounts.find(id).balance)
  end

  test "manual classification is tenant-scoped, atomic, and replayed once" do
    category = Finance::AccountCategory.find_or_create_for(user: @user, name: "Portfolio")
    tag = Finance::Tag.find_or_create_for(user: @user, name: "Joint")
    details = {
      "institution_name" => "Member Cooperative", "account_category_id" => category.id, "tag_ids" => [tag.id],
      "crypto_kind" => "exchange", "holdings" => [{"asset" => "btc", "quantity" => "0.0000000001", "cost_basis" => "42.31"}]
    }
    key = SecureRandom.uuid
    input = row(type: "investment", classification: details)
    call = -> { @capture.call(key: key, rows: [input], source: "manual", confirmed: true) }
    id = call.call.sole
    assert_equal [id], call.call
    account = @user.finance_bank_accounts.find(id)
    assert_equal [category.id, false, [tag.id], "Member Cooperative", "exchange"],
      [account.account_category_id, account.category_auto_assigned, account.tag_ids, account.user_institution.name, account.crypto_kind]
    holding = account.crypto_holdings.sole
    assert_equal [BigDecimal("0.0000000001"), BigDecimal("42.31")], [holding.quantity, holding.cost_basis]
    holding.update!(quantity: "2")
    assert_raises(Finance::AccountCapture::Invalid) { @capture.undo(key) }

    foreign_tag = Finance::Tag.find_or_create_for(user: create(:onboarded_user), name: "Foreign")
    assert_no_difference("Finance::BankAccount.count") do
      assert_raises(Finance::AccountCapture::Invalid) { create!([row(name: "Malformed", classification: {"account_category_id" => [category.id]})]) }
      assert_raises(Finance::AccountCapture::Invalid) { create!([row(name: "Other", classification: {"tag_ids" => [foreign_tag.id]})]) }
    end
  end

  test "a typed balance is an opening balance that later entries move; a balance read from a screenshot is a dated snapshot" do
    typed = @user.finance_bank_accounts.find(create!([row(name: "Typed", amount: "100", date: @user.finance_today.iso8601)]).first)
    read = @user.finance_bank_accounts.find(create!([row(name: "Read", amount: "100", date: @user.finance_today.iso8601)], source: "screenshot").first)
    assert_equal [false, true], [typed.balance_snapshot, read.balance_snapshot]
    [typed, read].each { |a| @user.finance_transactions.create!(bank_account: a, booked_on: @user.finance_today, description: "Coffee", original_description: "Coffee", amount: -12.5, category: "Uncategorized", kind: "expense", entry_origin: "manual") }
    assert_equal [BigDecimal("87.5"), BigDecimal("100")], [typed.reload.balance, read.reload.balance]
  end

  test "a liability is entered as the amount owed, its credit limit is not an asset, and only liabilities take one" do
    ids = create!([row(name: "Card", type: "credit_card", amount: "300", date: @user.finance_today.iso8601, credit_limit: "5000", include: "true")])
    card = @user.finance_bank_accounts.find(ids.first)
    assert_equal [BigDecimal("-300"), BigDecimal("5000"), true], [card.balance, card.credit_limit, card.include_in_net_worth]
    assert_raises(Finance::AccountCapture::Invalid) { create!([row(name: "Savings with limit", credit_limit: "100")]) }
    excluded = create!([row(name: "Not counted", include: "false")])
    assert_not @user.finance_bank_accounts.find(excluded.first).include_in_net_worth
  end

  test "sources are limited, and a balance needs its date" do
    %w[text screenshot ai manual].each_with_index { |source, i| create!([row(name: "From #{source} #{i}")], source: source) }
    assert_raises(Finance::AccountCapture::Invalid) { create!([row(name: "Bank feed")], source: "bank") }
    assert_raises(Finance::AccountCapture::Invalid) { create!([row(name: "No date", amount: "10")]) }
    assert_raises(Finance::AccountCapture::Invalid) { create!([row(name: "Future", amount: "10", date: (@user.finance_today + 2).iso8601)]) }
    assert_raises(Finance::AccountCapture::Invalid) { create!([row(name: "Long suffix", last4: "123456")]) }
  end

  test "duplicates are refused by name or by institution, last four digits and type" do
    create!([row(name: "Everyday", institution: "Chase", last4: "1234")])
    assert_raises(Finance::AccountCapture::Duplicate) { create!([row(name: "everyday")]) }
    assert_raises(Finance::AccountCapture::Duplicate) { create!([row(name: "Other name", institution: "Chase", last4: "1234")]) }
  end

  test "a balance dated on the person's own today is accepted at any hour, and tomorrow is refused" do
    @user.update!(time_zone: "International Date Line West")
    travel_to Time.utc(2026, 12, 2, 7, 49) do
      assert_equal Date.new(2026, 12, 1), @user.finance_today
      assert create!([row(name: "Today", amount: "10", date: "2026-12-01")]).one?
      assert_raises(Finance::AccountCapture::Invalid) { create!([row(name: "Tomorrow", amount: "10", date: "2026-12-02")]) }
    end
  end
end
