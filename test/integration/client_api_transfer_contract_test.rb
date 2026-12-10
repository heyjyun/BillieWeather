require "test_helper"

# The versioned financial transfer contract (docs/architecture/financial-transfer-contract.md): a statement sent
# from a local book keeps each row's lifecycle, currency, settlements and relationships, or is refused as a whole.
# It never becomes a set of posted rows in the statement's currency (NIGHTLY_REVIEW F5). Synthetic data only.
class ClientApiTransferContractTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"
  ACCOUNT = {institution: "Synthetic Bank", last4: "4321", kind: "credit_card"}.freeze

  setup do
    @user = create(:onboarded_user, password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    @auth = {"Authorization" => "Bearer #{response.parsed_body["token"]}"}
  end

  def row(description, amount, on: "2026-10-05", **facts)
    {booked_on: on, description: description, amount: amount, category: "Shopping", tax_review: false, excluded: false, uuid: SecureRandom.uuid}.merge(facts)
  end

  def upload(rows, version: 2, sha: "c" * 64, **statement)
    body = {filename: "card.csv", currency: "USD", sha256: sha, transactions: rows}.merge(statement)
    body[:contract_version] = version if version
    post "/api/client/v1/finance/statements", headers: @auth, as: :json, params: {statement: body}
  end

  def stored(uuid) = Finance::Transaction.find_by!(user_id: @user.id, uuid: uuid)

  def download
    get "/api/client/v1/finance/transactions", headers: @auth, as: :json
    assert_response :success
    response.parsed_body.fetch("transactions")
  end

  def nothing_stored
    -> { [Finance::Statement, Finance::Transaction, Finance::Settlement, Finance::TransactionLink, Finance::BankAccount, Finance::Merchant, Finance::Tag].sum(&:count) }
  end

  LIFECYCLE_ROWS = lambda do |test|
    [
      test.row("POSTED GROCER", "-20.00"),
      test.row("PENDING HOTEL", "-80.00", bank_posting_status: "pending"),
      test.row("CANCELLED ORDER", "-45.00", bank_posting_status: "cancelled"),
      test.row("PARIS CAFE", "-12.00", source_currency: "EUR"),
      test.row("LONDON SHOP", "-33.00", original_amount: "-26.1000", original_currency: "GBP")
    ]
  end

  test "the summary names the contract versions the server accepts" do
    get "/api/client/v1/finance", headers: @auth, as: :json
    assert_equal({"current" => 2, "supported" => [1, 2]}, response.parsed_body["transfer_contract"])
  end

  test "version 2 keeps pending, cancelled and foreign-currency rows as they are" do
    rows = LIFECYCLE_ROWS.call(self)
    upload(rows)
    assert_response :created
    assert_equal 2, response.parsed_body["contract_version"]
    posted, pending, cancelled, euro, pound = rows.map { |r| stored(r[:uuid]) }
    assert_equal %w[posted pending cancelled posted posted], [posted, pending, cancelled, euro, pound].map(&:bank_posting_status)
    assert_equal "EUR", euro.denominated_currency
    assert_equal "USD", posted.denominated_currency
    assert_equal [BigDecimal("-26.1"), "GBP"], [pound.original_amount, pound.original_currency]
    # Cancelled rows are not counted; the EUR row is not part of the USD total.
    included = Finance::Transaction.included.where(user_id: @user.id)
    assert_equal 4, included.count
    by_currency = included.to_a.group_by(&:denominated_currency).transform_values { |list| list.sum(&:amount) }
    assert_equal({"USD" => BigDecimal("-133"), "EUR" => BigDecimal("-12")}, by_currency)
    assert_equal 1, Finance::Transaction.where(user_id: @user.id).pending_settlement.count
  end

  test "restoring a version 2 book leaves open destination receipts for review" do
    lines = ["CORNER BISTRO", "12 Main St", "11/16/2026 7:10 PM", "PASTA 40.00", "SUBTOTAL 40.00",
      "TAX 3.60", "TOTAL 43.60", "VISA **** 4321"].map { |text| {text: text, confidence: 0.99} }
    receipt = Finance::ReceiptIngestion.call(user: @user, source: "app", lines: lines).receipt
    assert receipt.confident?
    status = receipt.status
    entry = row("CORNER BISTRO #22", "-43.60", on: "2026-11-16")
    upload([entry])
    assert_response :created
    assert_equal status, receipt.reload.status
    assert_empty receipt.confirmed_matches
    assert_equal BigDecimal("-43.60"), stored(entry[:uuid]).amount
  end

  test "version 1 uploads from older apps are stored exactly as before" do
    rows = LIFECYCLE_ROWS.call(self)
    upload(rows, version: nil)
    assert_response :created
    assert_nil response.parsed_body["contract_version"]
    assert_equal ["posted"], @user.finance_transactions.distinct.pluck(:bank_posting_status)
    assert_equal [nil], @user.finance_transactions.distinct.pluck(:source_currency)
  end

  test "an old app's upload (no contract_version, version 1 keys only) gets the answers it always got" do
    # Exactly what an app from before the contract sends: no identifiers, no lifecycle, no links.
    old = [{booked_on: "2026-10-05", description: "POSTED GROCER", amount: "-20.00", category: "Shopping", tax_review: false, excluded: false, kind: "expense", original_description: "POSTED GROCER"}]
    upload(old, version: nil, account: ACCOUNT)
    assert_response :created
    assert_equal %w[created flagged_duplicates id skipped_duplicates], response.parsed_body.keys.sort
    id = response.parsed_body["id"]
    assert_equal [["upload", "posted", "not_required", "unreconciled", nil]],
      @user.finance_transactions.pluck(:entry_origin, :bank_posting_status, :settlement_status, :reconciliation_status, :source_currency)
    assert_equal 0, Finance::Settlement.where(user_id: @user.id).count
    # The same file again: the answer an old app knows, without new keys.
    upload(old, version: nil, account: ACCOUNT)
    assert_response :ok
    assert_equal({"id" => id, "created" => false}, response.parsed_body)
    # Every row already there under another file: the 409 an old app treats as "skipped".
    upload(old, version: nil, sha: "d" * 64, account: ACCOUNT)
    assert_response :conflict
    assert_equal({"error" => "all_duplicates", "skipped" => 1}, response.parsed_body)
    # The summary only gains a key; everything an old app reads is still there.
    get "/api/client/v1/finance", headers: @auth, as: :json
    assert response.parsed_body.key?("version")
    assert_equal 1, response.parsed_body["statement_count"]
  end

  test "a version 2 upload that adds nothing keeps none of its dimensions" do
    rows = [row("POSTED GROCER", "-20.00", merchant: "Synthetic Grocer")]
    upload(rows, account: ACCOUNT)
    assert_response :created
    again = [rows.first.merge(uuid: SecureRandom.uuid, merchant: "Another Synthetic Name")]
    assert_no_difference nothing_stored do
      upload(again, sha: "d" * 64, account: ACCOUNT)
    end
    assert_response :conflict
    assert_equal "all_duplicates", response.parsed_body["error"]
  end

  test "one payout that settles two entries is recorded as one settlement through the recorder" do
    payout = row("PROCESSOR PAYOUT", "-150.00", on: "2026-10-08", reconciliation_status: "reconciled")
    shared = SecureRandom.uuid
    entries = [["-40.0000", "-60.0000"], ["-50.0000", "-90.0000"]].map.with_index do |(original, settled), i|
      row("INVOICE #{i}", original.to_d.to_s("F"), on: "2026-10-02", source_currency: "EUR", original_amount: original, original_currency: "EUR",
        bank_posting_status: "posted", settlement_status: "settled", reconciliation_status: "reconciled",
        settled_amount: settled, settled_currency: "USD", settled_on: "2026-10-08",
        settlement_allocations: [{settled_amount: settled, settled_currency: "USD", settlement_date: "2026-10-08", original_amount: original,
                                  rate_source: "none", source: payout[:uuid], settlement: shared, settlement_parts: 2}])
    end
    payout[:settled_into] = entries.first[:uuid]
    conflicting = entries.deep_dup
    conflicting.last[:settlement_allocations].first[:settlement_date] = "2026-10-09"
    assert_no_difference nothing_stored do
      upload([*conflicting, payout], account: ACCOUNT)
    end
    assert_response :unprocessable_entity
    assert_equal "settlement_mismatch", response.parsed_body["error"]
    incomplete = entries.deep_dup
    incomplete.each { |entry| entry[:settlement_allocations].first[:settlement_parts] = 4 }
    assert_no_difference nothing_stored do
      upload([*incomplete, payout], account: ACCOUNT)
    end
    assert_response :unprocessable_entity
    assert_equal "settlement_evidence_missing", response.parsed_body["error"]
    legacy = entries.deep_dup
    legacy.each { |entry| entry[:settlement_allocations].first.delete(:settlement_parts) }
    [legacy, [entries.first, legacy.last]].each do |rows|
      assert_no_difference nothing_stored do
        upload([*rows, payout], account: ACCOUNT)
      end
      assert_response :unprocessable_entity
      assert_equal "settlement_evidence_missing", response.parsed_body["error"]
    end
    upload([payout, *entries.reverse], account: ACCOUNT)
    assert_response :created, response.body
    settlement = Finance::Settlement.find_by!(user_id: @user.id)
    assert_equal [BigDecimal("-150"), "USD", "import", stored(payout[:uuid]).id], [settlement.settled_amount, settlement.settled_currency, settlement.decided_by, settlement.source_transaction_id]
    assert_equal stored(entries.first[:uuid]).id, stored(payout[:uuid]).settled_into_id
    assert_equal 2, settlement.allocations.count
    entries.each { |entry| assert_equal ["settled", "posted"], stored(entry[:uuid]).then { |t| [t.settlement_status, t.bank_posting_status] } }
    # The payout is evidence, not a second expense.
    assert_equal 2, Finance::Transaction.live.where(user_id: @user.id).count
    allocations = download.flat_map { |transaction| transaction.fetch("settlement_allocations") }
    assert_equal [[2, payout[:uuid]], [2, payout[:uuid]]], allocations.map { |allocation| allocation.values_at("settlement_parts", "source_uuid") }
    # A shared settlement with only one of its rows in the upload is refused, and nothing remains.
    lone = row("INVOICE LONE", "-41.00", on: "2026-10-04", source_currency: "EUR", original_amount: "-41.0000", original_currency: "EUR",
      bank_posting_status: "posted", settlement_status: "settled", reconciliation_status: "reconciled",
      settled_amount: "-61.0000", settled_currency: "USD", settled_on: "2026-10-08",
      settlement_allocations: [{settled_amount: "-61.0000", settled_currency: "USD", settlement_date: "2026-10-08", rate_source: "none", settlement: SecureRandom.uuid}])
    assert_no_difference nothing_stored do
      upload([lone], sha: "e" * 64, account: ACCOUNT)
    end
    assert_response :unprocessable_entity
    assert_equal "settlement_evidence_missing", response.parsed_body["error"]
  end

  test "a version this server does not implement is refused and nothing is stored" do
    assert_no_difference nothing_stored do
      upload(LIFECYCLE_ROWS.call(self), version: 3)
    end
    assert_response :unprocessable_entity
    assert_equal({"error" => "unsupported_contract_version", "supported" => [1, 2]}, response.parsed_body)
    [0, "2", 2.5, [2]].each do |bad|
      upload(LIFECYCLE_ROWS.call(self), version: bad)
      assert_response :unprocessable_entity
    end
  end

  test "a lifecycle status this server does not know refuses the whole statement, naming the row" do
    rows = LIFECYCLE_ROWS.call(self) + [row("NEW STATE", "-5.00", bank_posting_status: "voided")]
    assert_no_difference nothing_stored do
      upload(rows, account: ACCOUNT, categories: [{name: "Synthetic new category", parent: nil, kind: "expense"}])
    end
    assert_response :unprocessable_entity
    assert_equal "unrepresentable", response.parsed_body["error"]
    assert_equal [{"index" => 5, "reason" => "unknown_lifecycle"}], response.parsed_body["rows"]
    assert_nil Finance::Category.lookup(@user, "Synthetic new category")
  end

  test "an unknown currency and malformed facts are refused, never guessed" do
    assert_no_difference nothing_stored do
      upload([row("ODD MONEY", "-5.00", source_currency: "QQQ")])
      assert_equal [{"index" => 0, "reason" => "unsupported_currency"}], response.parsed_body["rows"]
      [{source_currency: "eur"}, {bank_posting_status: 7}, {original_amount: -26.1, original_currency: "GBP"}, {original_amount: "-26.1"}, {uuid: "not-a-uuid"},
        {settlement_allocations: "x"}, {settled_on: "2026-13-40"}, {tags: ["a" * 61]}, {reverses: 5}].each do |facts|
        upload([row("MALFORMED", "-5.00", **facts)])
        assert_response :unprocessable_entity
        assert_equal "invalid", response.parsed_body["error"], facts.inspect
      end
    end
  end

  def settled_pair
    entry = row("BERLIN HOTEL", "-100.00", on: "2026-10-03", source_currency: "EUR", original_amount: "-100.0000", original_currency: "EUR",
      bank_posting_status: "posted", settlement_status: "settled", reconciliation_status: "reconciled",
      settled_amount: "-108.5000", settled_currency: "USD", settled_on: "2026-10-06")
    bank = row("BERLIN HOTEL EUR 100.00", "-108.50", on: "2026-10-06", reconciliation_status: "reconciled", settled_into: entry[:uuid])
    entry[:settlement_allocations] = [{settled_amount: "-108.5000", settled_currency: "USD", settlement_date: "2026-10-06", original_amount: "-100.0000",
                                       rate: "1.085", rate_from: "EUR", rate_source: "derived", source: bank[:uuid]}]
    [entry, bank]
  end

  test "a settled entry arrives settled: the recorder records the settlement and sets the bank row aside" do
    entry, bank = settled_pair
    upload([entry, bank, row("POSTED GROCER", "-20.00")], account: ACCOUNT)
    assert_response :created, response.body
    assert_equal 0, response.parsed_body["reconciliation_reset"]
    record = stored(entry[:uuid])
    assert_equal ["posted", "settled", "reconciled", BigDecimal("-108.5"), "USD", Date.new(2026, 10, 6)],
      [record.bank_posting_status, record.settlement_status, record.reconciliation_status, record.settled_amount, record.settled_currency, record.settled_on]
    settlement = Finance::Settlement.find_by!(user_id: @user.id)
    assert_equal ["confirmed", "derived", "import", stored(bank[:uuid]).id], [settlement.status, settlement.rate_source, settlement.decided_by, settlement.source_transaction_id]
    assert_equal BigDecimal("1.085"), settlement.effective_fx_rate
    assert_equal record.id, stored(bank[:uuid]).settled_into_id
    # The purchase is counted once: the entry is live, its bank row is evidence.
    assert_equal 2, Finance::Transaction.live.where(user_id: @user.id).count
    # And it downloads with the same facts and identifiers it was uploaded with.
    sent = download.index_by { |t| t["uuid"] }
    assert_equal ["settled", "-108.5", "USD", "EUR", "-100.0", "EUR"], sent[entry[:uuid]].values_at("settlement_status", "settled_amount", "settled_currency", "source_currency", "original_amount", "original_currency")
    assert_equal entry[:uuid], sent[bank[:uuid]]["settled_into_uuid"]
    allocation = sent[entry[:uuid]]["settlement_allocations"].first
    assert_equal ["-108.5", "USD", "2026-10-06", "derived", bank[:uuid]], allocation.values_at("settled_amount", "settled_currency", "settlement_date", "rate_source", "source_uuid")
  end

  test "a settled entry that cannot be recorded as stated is refused and leaves nothing behind" do
    entry, bank = settled_pair
    # No account: a settlement has no subledger to post to.
    assert_no_difference nothing_stored do
      upload([entry, bank])
    end
    assert_equal [{"index" => 0, "reason" => "settlement_needs_account"}], response.parsed_body["rows"]
    # The cache without the allocations that explain it.
    assert_no_difference nothing_stored do
      upload([entry.except(:settlement_allocations), bank], account: ACCOUNT)
    end
    assert_equal [{"index" => 0, "reason" => "settlement_evidence_missing"}], response.parsed_body["rows"]
    # Allocations that do not add up to the cache.
    assert_no_difference nothing_stored do
      upload([entry.merge(settled_amount: "-110.0000"), bank], account: ACCOUNT)
    end
    assert_equal [{"index" => 0, "reason" => "inconsistent_lifecycle"}], response.parsed_body["rows"]
    # The evidence row is not in the upload and not in the cloud: the failure happens after the rows were inserted,
    # and the whole upload is rolled back (the account, the statement, the rows, the dimension).
    assert_no_difference nothing_stored do
      upload([entry.merge(merchant: "Synthetic Hotel")], account: ACCOUNT)
    end
    assert_response :unprocessable_entity
    assert_equal "settlement_evidence_missing", response.parsed_body["error"]
    # The same statement, complete, is then accepted; sending it again changes nothing.
    upload([entry, bank], account: ACCOUNT)
    assert_response :created
    assert_no_difference nothing_stored do
      upload([entry, bank], account: ACCOUNT)
    end
    assert_response :success
    assert_equal false, response.parsed_body["created"]
  end

  test "a bank row whose entry did not travel stays live, like in the device download" do
    bank = row("BERLIN HOTEL EUR 100.00", "-108.50", reconciliation_status: "reconciled", settled_into: SecureRandom.uuid)
    upload([bank], account: ACCOUNT)
    assert_response :created
    record = stored(bank[:uuid])
    assert_nil record.settled_into_id
    assert_equal "unreconciled", record.reconciliation_status
    assert_equal 1, response.parsed_body["reconciliation_reset"]
  end

  test "refunds, reversals, notes and dimensions travel; a relationship to a row that is not there is counted" do
    purchase = row("ZXQ OUTFITTERS", "-80.00", on: "2026-10-03", kind: "expense", note: "Synthetic note", merchant: "ZXQ Outfitters", project: "Trip", tags: %w[travel gear])
    refund = row("ZXQ OUTFITTERS RETURN", "30.00", on: "2026-10-15", kind: "refund")
    charge = row("DOUBLE CHARGE", "-9.00", bank_posting_status: "reversed")
    offset = row("DOUBLE CHARGE REVERSAL", "9.00", reverses: charge[:uuid])
    links = [{type: "refund_of", from: refund[:uuid], to: purchase[:uuid], amount: "30.00", status: "confirmed", decided_by: "user"},
      {type: "refund_of", from: refund[:uuid], to: SecureRandom.uuid, amount: "30.00", status: "suggested", decided_by: "auto"},
      {type: "duplicate_of", from: refund[:uuid], to: purchase[:uuid], amount: nil, status: "suggested", decided_by: "auto"}]
    upload([purchase, refund, charge, offset], account: ACCOUNT, links: links)
    assert_response :created, response.body
    assert_equal 1, response.parsed_body["relationships_dropped"]
    link = Finance::TransactionLink.find_by!(user_id: @user.id, link_type: "refund_of")
    assert_equal [stored(refund[:uuid]).id, stored(purchase[:uuid]).id, "confirmed"], [link.from_transaction_id, link.to_transaction_id, link.status]
    assert_equal 1, Finance::TransactionLink.where(user_id: @user.id).count
    assert_equal stored(charge[:uuid]).id, stored(offset[:uuid]).reverses_transaction_id
    assert_equal "reversed", stored(charge[:uuid]).bank_posting_status
    record = stored(purchase[:uuid])
    assert_equal ["Synthetic note", "ZXQ Outfitters", "Trip", %w[gear travel]], [record.note, record.merchant.name, record.project.name, record.tags.map(&:name).sort]
    sent = download.index_by { |t| t["uuid"] }
    assert_equal [{"type" => "refund_of", "to_uuid" => purchase[:uuid], "amount" => "30.0", "status" => "confirmed", "decided_by" => "user"}], sent[refund[:uuid]]["links"]
    assert_equal charge[:uuid], sent[offset[:uuid]]["reverses_uuid"]
    assert_equal "Synthetic note", sent[purchase[:uuid]]["note"]
  end

  test "identifiers and relationships stay inside the owner's book" do
    other = create(:onboarded_user)
    foreign = Finance::Transaction.create!(user: other, booked_on: Date.new(2026, 10, 1), description: "OTHER PERSON", amount: -1, entry_origin: "manual", category: "Uncategorized")
    mine = row("MINE", "-7.00", uuid: foreign.uuid)
    refund = row("MINE BACK", "7.00", kind: "refund", reverses: foreign.uuid)
    upload([mine, refund], links: [{type: "refund_of", from: refund[:uuid], to: foreign.uuid, amount: "7.00", status: "confirmed", decided_by: "user"}])
    assert_response :created, response.body
    assert_equal 1, response.parsed_body["identifiers_reissued"]
    assert_equal other.id, Finance::Transaction.find_by!(uuid: foreign.uuid).user_id
    assert_equal 2, @user.finance_transactions.count
    # Inside this upload the uploaded identifier still names the uploaded row, never the other person's.
    link = Finance::TransactionLink.find_by!(user_id: @user.id)
    assert_equal @user.id, link.to_transaction.user_id
    assert_equal "MINE", link.to_transaction.description
    assert_equal "MINE", @user.finance_transactions.find_by!(description: "MINE BACK").reverses_transaction.description
    assert_equal 0, Finance::TransactionLink.where(user_id: other.id).count
  end

  test "another person's row is never settlement evidence or a settled-into target" do
    other = create(:onboarded_user)
    foreign = Finance::Transaction.create!(user: other, booked_on: Date.new(2026, 10, 6), description: "OTHER BANK ROW", amount: -108.5, entry_origin: "manual", category: "Uncategorized")
    entry, _bank = settled_pair
    entry[:settlement_allocations] = [entry[:settlement_allocations].first.merge(source: foreign.uuid)]
    assert_no_difference nothing_stored do
      upload([entry], account: ACCOUNT)
    end
    assert_response :unprocessable_entity
    assert_equal "settlement_evidence_missing", response.parsed_body["error"]
    # A bank row naming another person's entry as its settlement stays a live row of this person.
    bank = row("BANK ROW", "-9.00", settled_into: foreign.uuid)
    upload([bank], sha: "f" * 64, account: ACCOUNT)
    assert_response :created
    assert_nil stored(bank[:uuid]).settled_into_id
    assert_nil foreign.reload.settled_into_id
    assert_equal 0, Finance::Settlement.where(user_id: other.id).count
  end

  test "round trip: what was uploaded downloads with the same balances per currency and lifecycle" do
    rows = LIFECYCLE_ROWS.call(self)
    upload(rows)
    summary = ->(list) { list.group_by { |r| [r["source_currency"] || r[:source_currency] || "USD", r["bank_posting_status"] || r[:bank_posting_status] || "posted"] }.transform_values { |g| g.sum { |r| BigDecimal(r["amount"] || r[:amount]) } } }
    assert_equal summary.call(rows), summary.call(download)
    assert_equal rows.map { |r| r[:uuid] }.sort, download.map { |r| r["uuid"] }.sort
  end
end
