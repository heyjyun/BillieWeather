require "test_helper"

# Finance::Ledger#bulk: the same entries, transfer links, audit events and balances as one #create per
# entry, the same refusals at the entry that is wrong, in a few INSERTs.
class Finance::LedgerBulkTest < ActiveSupport::TestCase
  def book(bulk:)
    user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.create!(user: user, currency: "USD")
    checking = Finance::BankAccount.create!(user: user, manual: true, name: "Checking", account_type: "checking", opening_balance: 1000)
    euro = Finance::BankAccount.create!(user: user, manual: true, name: "Euro", account_type: "checking", currency: "EUR", opening_balance: 100)
    card = Finance::BankAccount.create!(user: user, manual: true, name: "Card", account_type: "credit_card")
    ledger = Finance::Ledger.new(user)
    ledger.tree # the default categories, seeded on first read
    @inserts = 0
    entries = [
      {kind: "expense", amount: "80.00", booked_on: "2026-10-09", account_id: card.id, category: "Shopping", merchant_name: "ZXQ Outfitters"},
      {kind: "expense", amount: "12.00", booked_on: "2026-10-10", account_id: card.id, merchant_name: "zxq outfitters"},
      {kind: "income", amount: "2000", booked_on: "2026-10-30", account_id: checking.id, category: "Income"},
      {kind: "transfer", amount: "50", booked_on: "2026-10-28", account_id: checking.id, to_account_id: card.id},
      {kind: "transfer", amount: "100", booked_on: "2026-10-29", account_id: checking.id, to_account_id: euro.id, destination_amount: "92.50"},
      {kind: "adjustment", amount: "-3.25", booked_on: "2026-10-31", account_id: checking.id},
      {kind: "expense", amount: "0", booked_on: "2026-10-31", account_id: checking.id},
      {kind: "expense", amount: "5", booked_on: "2026-10-31", account_id: checking.id, category: "No such category"}
    ]
    refused = []
    run = -> {
      entries.each { |params|
        begin
          ledger.create(params)
        rescue
          refused << $!.codes
        end
      }
    }
    counter = ->(*, payload) { @inserts += 1 if payload[:sql].start_with?("INSERT") }
    ActiveSupport::Notifications.subscribed(counter, "sql.active_record") { bulk ? ledger.bulk(&run) : run.call }
    {user: user, refused: refused, accounts: [checking, euro, card]}
  end

  def described(result)
    user = result[:user]
    names = result[:accounts].to_h { |account| [account.id, account.name] }
    {entries: Finance::Transaction.where(user_id: user.id).order(:booked_on, :amount)
      .map { |row| [row.booked_on, row.amount.to_s, row.kind, row.category, row.description, row.category_source, row.user_locked_fields, row.source_currency, names[row.bank_account_id], row.merchant&.name] },
     links: Finance::TransactionLink.where(user_id: user.id).order(:link_type).map { |link| [link.link_type, link.status, link.fx_details&.except("rate")] },
     audits: Finance::AuditEvent.where(user_id: user.id).map { |event| [event.action, event.actor, event.subject_type, event.summary, ids_named(event.changes_data, names)] }
       .sort_by(&:to_s),
     balances: Finance::BankAccount.balances_for(user).transform_keys { |id| names[id] },
     refused: result[:refused]}
  end

  def ids_named(changes, names)
    after = changes["after"].dup
    after["bank_account_id"] = names[after["bank_account_id"]] if after.key?("bank_account_id")
    after["merchant_id"] = Finance::Merchant.find(after["merchant_id"]).name if after.key?("merchant_id")
    changes.merge("after" => after)
  end

  test "bulk entries equal one create per entry" do
    one = described(book(bulk: false))
    many = described(book(bulk: true))
    assert_equal one, many
    assert_equal 2, many[:refused].size, "a zero amount and an unknown category are refused at their own create"
    assert_equal 8, many[:entries].size, "two legs per transfer"
  end

  test "bulk writes in a few statements and audits every entry" do
    result = book(bulk: true)
    queries = @inserts
    events = Finance::AuditEvent.where(user_id: result[:user].id, subject_type: "Transaction")
    assert_equal Finance::Transaction.where(user_id: result[:user].id).count, events.count
    assert events.all? { |event| Finance::Transaction.exists?(id: event.subject_id, user_id: result[:user].id) }
    assert_operator queries, :<=, 5, "entries, links, audit events and the merchant with its audit event"
  end
end
