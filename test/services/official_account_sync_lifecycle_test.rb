require "test_helper"
require "support/admin_test_helpers"
require "support/community_support_helpers"

# PWA-023 / A04a-02 / OD-A2: the official account transfer must carry the multi-currency lifecycle
# (docs/architecture/multi-currency-ledger.md §3, §5) without loss. Pending, cancelled and reversed entries,
# statement rows retired as settlement evidence, settlements and their allocations, payment instruments and
# currency subledgers arrive exactly as they left, or the transfer is refused.
#
# There is one test database, so the same official account plays source and destination in turn: the ledger
# is exported, its facts are recorded, every row is removed (UUIDs are globally unique), and the archive is
# previewed and applied into the now empty account.
class OfficialAccountSyncLifecycleTest < ActiveSupport::TestCase
  include AdminTestHelpers
  include CommunitySupportHelpers

  Workflow = OfficialAccountSync::Workflow
  Catalog = OfficialAccountSync::Catalog
  Refused = OfficialAccountSync::Refused
  Recorder = Finance::Settlements::Recorder
  EMAIL = "noreply@billieweather.com"

  DEV_KEY = OpenSSL::PKey::RSA.generate(3072)
  PROD_KEY = OpenSSL::PKey::RSA.generate(3072)
  ENV_CONFIG = {
    "development" => {target_id: "sync-lifecycle-dev", own: DEV_KEY, peer_public: PROD_KEY.public_key},
    "production" => {target_id: "sync-lifecycle-prod", own: PROD_KEY, peer_public: DEV_KEY.public_key}
  }.freeze
  # The transactions field list of archive format 1 (before the lifecycle was carried).
  FORMAT_1_TRANSACTION_FIELDS = %w[uuid statement_id booked_on description amount category tax_review excluded kind
    original_description bank_account_id entry_origin deleted_at category_source category_confidence category_model
    user_locked_fields note merchant_id project_id occurred_at_time recurring_rule_id recurring_on superseded_by_id
    source_currency settlement_fx confirmed_fx].freeze

  setup do
    @admin = create(:onboarded_user, usage_region: "US")
    grant_admin!(@admin)
    @official = create(:onboarded_user, usage_region: "US", email: EMAIL)
    @day = Date.new(2026, 11, 20)
    connection.execute("CREATE SCHEMA IF NOT EXISTS billie_release")
    connection.execute("CREATE TABLE IF NOT EXISTS billie_release.target (singleton boolean, target_id text, environment text)")
    build_ledger
  end

  teardown { connection.execute("DROP SCHEMA IF EXISTS billie_release CASCADE") }

  def connection = ActiveRecord::Base.connection

  def as_environment(name, &block)
    config = ENV_CONFIG.fetch(name)
    connection.execute("DELETE FROM billie_release.target")
    connection.execute("INSERT INTO billie_release.target (singleton, target_id, environment) VALUES " \
      "(true, #{connection.quote(config[:target_id])}, #{connection.quote(name)})")
    with_env("BILLIE_DB_ENV" => name, "BILLIE_DB_TARGET_ID" => config[:target_id],
      "BILLIE_SYNC_PRIVATE_KEY" => config[:own].to_pem, "BILLIE_SYNC_PEER_PUBLIC_KEY" => config[:peer_public].to_pem, &block)
  end

  def entry(description, amount, currency: "CNY", account: @card, **attributes)
    Finance::Transaction.create!(user: @official, bank_account: account, booked_on: @day, description: description, amount: amount,
      source_currency: currency, kind: "expense", category: "Shopping", entry_origin: "manual", **attributes)
  end

  def import_csv(rows, account: @card, currency: "CNY", name: "cmb.csv")
    csv = "Date,Description,Amount\n" + rows.map { |r| r.join(",") }.join("\n") + "\n"
    io = StringIO.new(csv)
    io.define_singleton_method(:original_filename) { name }
    Finance::StatementImporter.new(user: @official, file: io, currency: currency, bank_account: account).call
  end

  # One row of every lifecycle state the transfer used to flatten into "posted".
  def build_ledger
    @card = Finance::BankAccount.create!(user: @official, manual: true, name: "CMB Credit", currency: "CNY", account_type: "credit_card", opening_balance: 0)
    @instrument = Finance::PaymentInstrument.create!(user: @official, bank_account: @card, last4: "4321", instrument_type: "virtual_card", label: "Travel card")
    @posted = entry("GROCER", -20, payment_instrument: @instrument)
    @pending = entry("HOTEL HOLD", -100, currency: "USD")
    @cancelled = entry("CANCELLED ORDER", -30)
    @cancelled.update!(bank_posting_status: "cancelled")
    @reversed = entry("CHARGED TWICE", -40)
    @reversed.update_columns(bank_posting_status: "reversed")
    @offset = entry("CHARGED TWICE REVERSAL", 40, kind: "refund", reverses_transaction: @reversed)
    # A purchase entered by hand and later settled by the imported statement row, which is retired as evidence.
    @settled = entry("AMAZON", -50)
    @settled.update_columns(bank_posting_status: "pending", settlement_status: "unsettled")
    import_csv([["2026-11-23", "AMAZON MKTPLACE CN", "-50.00"]])
    @bank_row = Finance::Transaction.where(user_id: @official.id, entry_origin: "import").sole
    unless @bank_row.reload.settled_into_id
      Recorder.attach!(transaction: @settled.reload, amount: -50, currency: "CNY", on: @bank_row.booked_on, source_row: @bank_row)
    end
    # A foreign purchase the bank posted in its own currency: opens a USD subledger on the card.
    @foreign = entry("AIRLINE", -70, currency: "USD")
    Recorder.attach!(transaction: @foreign.reload, amount: -70, currency: "USD", on: @day + 2, bank_reference: "REF-USD-1")
    # A partial allocation with a posted lifecycle before settlement. A later reversal must restore both.
    @partial = entry("PARTIAL INVOICE", -120, currency: "USD")
    @partial.update_columns(bank_posting_status: "posted", settlement_status: "unsettled")
    @partial_settlement = Recorder.attach!(transaction: @partial.reload, amount: -70, currency: "CNY", on: @day + 2,
      original_portion: -10, final: false)
    # A settlement that was reversed: its allocation stays for the audit trail and must not count.
    @unsettled_again = entry("TAXI", -15, currency: "USD")
    Recorder.reverse!(Recorder.attach!(transaction: @unsettled_again.reload, amount: -108, currency: "CNY", on: @day + 1, bank_reference: "REF-TAXI"))
  end

  def transactions = Finance::Transaction.where(user_id: @official.id)

  def decimal(value) = value&.to_d&.to_s("F")

  # Everything a reader of the ledger can observe, with database ids replaced by business keys.
  def ledger_facts
    uuids = transactions.pluck(:id, :uuid).to_h
    accounts = Finance::BankAccount.where(user_id: @official.id).pluck(:id, :uuid).to_h
    settlements = Finance::Settlement.where(user_id: @official.id).pluck(:id, :uuid).to_h
    ledgers = Finance::AccountCurrencyLedger.where(user_id: @official.id).to_h { |l| [l.id, [accounts[l.bank_account_id], l.currency_code]] }
    {
      live_count: transactions.live.count,
      included_count: transactions.included.count,
      live_sums: transactions.live.group(:source_currency).sum(:amount).transform_values { |v| decimal(v) }.sort_by(&:to_json),
      included_sums: transactions.included.group(:source_currency).sum(:amount).transform_values { |v| decimal(v) }.sort_by(&:to_json),
      pending_settlement: transactions.live.pending_settlement.pluck(:uuid).sort,
      lifecycle: transactions.order(:uuid).map { |t|
        [t.uuid, t.description, t.bank_posting_status, t.settlement_status, t.reconciliation_status, decimal(t.original_amount), t.original_currency,
          decimal(t.settled_amount), t.settled_currency, t.settled_on, uuids[t.settled_into_id], uuids[t.reverses_transaction_id],
          t.payment_instrument&.uuid]
      },
      resolved: transactions.order(:uuid).map { |t| [t.uuid, t.resolved_amounts.slice(:confirmed, :estimated, :effective_rate)] },
      settlements: Finance::Settlement.where(user_id: @official.id).order(:uuid).map { |s|
        [s.uuid, accounts[s.bank_account_id], ledgers[s.account_currency_ledger_id], decimal(s.settled_amount), s.settled_currency, s.settlement_date,
          decimal(s.effective_fx_rate), s.rate_from_currency, s.rate_source, decimal(s.fee_amount), s.status, settlements[s.reverses_settlement_id],
          s.bank_reference, s.source_statement&.sha256, uuids[s.source_transaction_id], s.source_document_reference, s.decided_by, s.fingerprint]
      },
      allocations: Finance::SettlementAllocation.where(user_id: @official.id).map { |a|
        [settlements[a.settlement_id], uuids[a.transaction_id], decimal(a.settled_amount), decimal(a.original_amount), a.final, a.prior_lifecycle]
      }.sort_by(&:to_json),
      ledgers: Finance::AccountCurrencyLedger.where(user_id: @official.id).map { |l| [accounts[l.bank_account_id], l.currency_code, l.uuid, l.status, l.origin] }.sort,
      instruments: Finance::PaymentInstrument.where(user_id: @official.id).order(:uuid).map { |i|
        [i.uuid, accounts[i.bank_account_id], i.instrument_type, i.label, i.last4, i.identity_key, i.archived_at]
      },
      balances: Finance::BankAccount.where(user_id: @official.id).order(:uuid).map { |a|
        [a.uuid, decimal(a.balance), a.native_balances.map { |b| [b[:currency], decimal(b[:amount])] }.sort]
      }
    }
  end

  # The source environment's rows leave this database; only the archive remains.
  def remove_source_ledger!
    scope = {user_id: @official.id}
    Finance::SettlementAllocation.where(scope).delete_all
    Finance::Settlement.where(scope).delete_all
    Finance::TransactionLink.where(scope).delete_all
    transactions.update_all(settled_into_id: nil, reverses_transaction_id: nil, superseded_by_id: nil)
    transactions.delete_all
    Finance::Statement.where(scope).delete_all
    Finance::PaymentInstrument.where(scope).delete_all
    Finance::AccountCurrencyLedger.where(scope).delete_all
    Finance::BankAccount.where(scope).delete_all
    assert_equal 0, transactions.count
  end

  def export(groups) = as_environment("development") { Workflow.new(@admin).export(EMAIL, groups) }

  def preview(blob, mode = "merge") = as_environment("production") { Workflow.new(@admin).preview(blob, mode) }

  def apply(run) = as_environment("production") { Workflow.new(@admin).apply(run.id) }

  test "the fixture holds every lifecycle state" do
    assert_equal %w[pending unsettled], [@pending.reload.bank_posting_status, @pending.settlement_status]
    assert_equal "cancelled", @cancelled.reload.bank_posting_status
    assert_equal ["reversed", @reversed.id], [@reversed.reload.bank_posting_status, @offset.reload.reverses_transaction_id]
    assert_equal %w[posted settled reconciled], [@settled.reload.bank_posting_status, @settled.settlement_status, @settled.reconciliation_status]
    assert_equal @settled.id, @bank_row.reload.settled_into_id
    assert_equal %w[pending unsettled], [@unsettled_again.reload.bank_posting_status, @unsettled_again.settlement_status]
    assert_equal %w[pending partially_settled], [@partial.reload.bank_posting_status, @partial.settlement_status]
    assert_equal %w[confirmed confirmed confirmed reversed], Finance::Settlement.where(user_id: @official.id).order(:status).pluck(:status)
    assert_equal %w[CNY USD], Finance::AccountCurrencyLedger.where(bank_account_id: @card.id).order(:currency_code).pluck(:currency_code)
  end

  test "a complete transfer keeps every lifecycle, settlement and balance fact" do
    source = ledger_facts
    source_report = Finance::Amounts::Migration.verify(user_ids: [@official.id])
    assert_empty source_report[:cache_mismatches]
    blob = export(Catalog::TABLES.keys)
    remove_source_ledger!

    run = apply(preview(blob))

    assert_equal "applied", run.status
    report = Finance::Amounts::Migration.verify(user_ids: [@official.id])
    assert_empty report[:cache_mismatches], "finance:multi_currency:verify: settlement caches must match allocations after a copy"
    assert_empty report[:unexplained]
    assert_equal source_report.except(:accounts, :unchanged, :explained), report.except(:accounts, :unchanged, :explained)
    destination = ledger_facts
    source.each_key { |fact| assert_equal source.fetch(fact), destination.fetch(fact), "#{fact} changed in transit" }
    retired = transactions.find_by!(uuid: @bank_row.uuid)
    assert_equal @settled.uuid, retired.settled_into.uuid, "the retired statement row must not come back as a live purchase"
    assert_equal "cancelled", transactions.find_by!(uuid: @cancelled.uuid).bank_posting_status
    assert_equal "pending", transactions.find_by!(uuid: @pending.uuid).bank_posting_status
  end

  test "reversing a transferred partial settlement restores the original lifecycle" do
    blob = export(Catalog::TABLES.keys)
    remove_source_ledger!
    apply(preview(blob))
    transferred = Finance::Settlement.find_by!(user_id: @official.id, uuid: @partial_settlement.uuid)

    assert_equal false, transferred.allocations.sole.final
    assert_equal "posted", transferred.allocations.sole.prior_lifecycle.fetch("bank_posting_status")
    Recorder.reverse!(transferred)

    restored = transactions.find_by!(uuid: @partial.uuid)
    assert_equal %w[posted unsettled unreconciled], [restored.bank_posting_status, restored.settlement_status, restored.reconciliation_status]
  end

  test "a complete transfer can be rolled back to the empty destination" do
    blob = export(Catalog::TABLES.keys)
    remove_source_ledger!
    run = apply(preview(blob))
    assert_operator transactions.count, :>, 0

    as_environment("production") { Workflow.new(@admin).rollback(run.id) }

    assert_equal 0, transactions.count
    assert_equal 0, Finance::Settlement.where(user_id: @official.id).count
    assert_equal 0, Finance::SettlementAllocation.where(user_id: @official.id).count
    assert_equal 0, Finance::AccountCurrencyLedger.where(user_id: @official.id).count
    assert_equal 0, Finance::PaymentInstrument.where(user_id: @official.id).count
  end

  test "applying the same archive twice changes nothing the second time" do
    blob = export(Catalog::TABLES.keys)
    remove_source_ledger!
    apply(preview(blob))
    facts = ledger_facts

    again = preview(blob)

    assert again.summary.values.all? { |counts| counts.values.all?(&:zero?) }, again.summary.inspect
    apply(again)
    assert_equal facts, ledger_facts
  end

  test "settled entries are refused when their settlements are neither selected nor already at the destination" do
    without_settlements = Catalog::TABLES.keys - %w[settlements settlement_allocations]
    blob = export(without_settlements)
    remove_source_ledger!
    run = preview(blob)

    error = assert_raises(Refused) { apply(run) }

    assert_match(/would not match its bank settlements/, error.message)
    assert_equal 0, transactions.count, "a refused transfer writes nothing"
    assert_equal "preview", run.reload.status
  end

  test "transactions alone are accepted when their settlements are already at the destination" do
    blob = export(Catalog::TABLES.keys)
    remove_source_ledger!
    apply(preview(blob))
    facts = ledger_facts
    transactions.find_by!(uuid: @posted.uuid).update_columns(note: "edited at the source")
    only_transactions = export(%w[transactions])
    transactions.find_by!(uuid: @posted.uuid).update_columns(note: nil)

    run = apply(preview(only_transactions))

    assert_equal "applied", run.status
    assert_equal "edited at the source", transactions.find_by!(uuid: @posted.uuid).note
    assert_equal facts, ledger_facts
  end

  test "a subledger the destination opened itself is matched by account and currency, not duplicated" do
    source = ledger_facts
    blob = export(Catalog::TABLES.keys)
    remove_source_ledger!
    account = Finance::BankAccount.create!(user: @official, uuid: @card.uuid, manual: true, name: "CMB Credit", currency: "CNY", account_type: "credit_card", opening_balance: 0)
    local = Finance::AccountCurrencyLedger.ensure!(account, "CNY", origin: "primary")

    apply(preview(blob))

    assert_equal source, ledger_facts
    assert_equal local.id, Finance::AccountCurrencyLedger.find_by!(bank_account_id: account.id, currency_code: "CNY").id
  end

  test "transactions are refused when the payment instrument they name is neither selected nor present" do
    blob = export(Catalog::TABLES.keys - %w[payment_instruments])
    remove_source_ledger!
    run = preview(blob)

    assert_raises(Refused) { apply(run) }
    assert_equal 0, transactions.count
  end

  test "a settlement cache that disagrees with the allocations is refused" do
    blob = export(Catalog::TABLES.keys)
    remove_source_ledger!
    run = preview(blob)
    contents = run.contents
    row = contents.fetch("incoming").fetch("transactions").find { |r| r.fetch("uuid") == @pending.uuid }
    row.merge!("settled_amount" => "-100.0", "settled_currency" => "USD", "settled_on" => @day.iso8601)
    run.contents = contents
    run.save!

    error = assert_raises(Refused) { apply(run) }

    assert_match(/#{@pending.uuid}.*would not match its bank settlements/, error.message)
    assert_equal 0, transactions.count
  end

  test "applying a transfer of ledger rows reconciles the Business journal afterwards" do
    blob = export(Catalog::TABLES.keys)
    remove_source_ledger!
    book = Finance::Book.find_or_create_by!(user: @official, default_book: true, book_type: "business") { |b| b.name = "Business"; b.base_currency = "CNY" }

    run = preview(blob)
    reconciled = []
    Finance::ReconcileBookJob.stub(:perform_later, ->(id) { reconciled << [id, transactions.count] }) { apply(run) }

    assert_equal [[book.id, transactions.count]], reconciled, "reconciled once, after the rows were written"
    assert_operator transactions.count, :>, 0
  end

  test "rollback leaves the transfer intact if posted journal lines reference a transferred currency ledger" do
    blob = export(Catalog::TABLES.keys)
    remove_source_ledger!
    book = Finance::Book.find_or_create_by!(user: @official, default_book: true, book_type: "business") { |b| b.name = "Business"; b.base_currency = "CNY" }
    run = apply(preview(blob))
    Finance::ReconcileBookJob.perform_now(book.id)
    lines = Finance::JournalLine.where(user_id: @official.id).where.not(account_currency_ledger_id: nil)
    assert lines.exists?
    facts = ledger_facts
    line_ids = lines.ids.sort

    error = assert_raises(Refused) { as_environment("production") { Workflow.new(@admin).rollback(run.id) } }

    assert_match(/Business journal references a currency ledger/, error.message)
    assert_equal "applied", run.reload.status
    assert_equal facts, ledger_facts
    assert_equal line_ids, lines.ids.sort
  end

  # A migration that adds a column to a transferred table, or a new finance_* table, must decide whether the
  # transfer carries it. Without that decision the copy would silently drop it (PWA-023).
  test "every column of a transferred table is either transferred or excluded with a reason" do
    Catalog::TABLES.each do |name, definition|
      columns = definition.model.column_names
      excluded = Catalog::EXCLUDED_COLUMNS.fetch(name, {})
      assert_empty definition.fields - columns, "#{name}: catalog fields missing from the table"
      assert_empty excluded.keys - columns, "#{name}: stale exclusions"
      assert_empty excluded.keys & definition.fields, "#{name}: a field is both transferred and excluded"
      assert_empty columns - definition.fields - Catalog::LOCAL_COLUMNS - excluded.keys,
        "#{name} (#{definition.model.table_name}): add new columns to OfficialAccountSync::Catalog (and raise Archive::VERSION) or to EXCLUDED_COLUMNS"
    end
    assert_empty Catalog::EXCLUDED_COLUMNS.keys - Catalog::TABLES.keys
  end

  test "every finance table is either transferred or excluded with a reason" do
    covered = Catalog::TABLES.values.map { |definition| definition.model.table_name }
    excluded = Catalog::EXCLUDED_TABLES.values.flatten
    tables = connection.tables.grep(/\Afinance_/)
    assert_equal excluded.uniq.size, excluded.size, "a table is excluded twice"
    assert_empty covered & excluded, "a table is both transferred and excluded"
    assert_empty excluded - tables, "stale table exclusions"
    assert_empty tables - covered - excluded, "classify new finance tables in OfficialAccountSync::Catalog::TABLES or EXCLUDED_TABLES"
  end

  test "an archive in format 1, which has no lifecycle fields, is refused by name" do
    rows = transactions.where(id: @posted.id).map do |t|
      t.as_json(only: FORMAT_1_TRANSACTION_FIELDS).merge("bank_account_id" => [@card.uuid], "statement_id" => nil)
    end
    payload = {version: 1, source: "development", destination: "production", email: EMAIL, records: {"transactions" => rows},
               generated_at: Time.current.to_i, nonce: SecureRandom.uuid}
    secret = SecureRandom.random_bytes(32)
    encrypted = ActiveSupport::MessageEncryptor.new(secret, cipher: "aes-256-gcm", serializer: JSON)
      .encrypt_and_sign(payload, purpose: "official-business-transfer")
    wrapped = Base64.strict_encode64(PROD_KEY.public_key.public_encrypt(secret, OpenSSL::PKey::RSA::PKCS1_OAEP_PADDING))
    blob = JSON.generate([wrapped, encrypted, Base64.strict_encode64(DEV_KEY.sign("SHA256", [wrapped, encrypted].join(".")))])

    error = assert_raises(Refused) { preview(blob) }

    assert_match(/format 1/, error.message)
    assert_match(/export/i, error.message)
  end

  test "a stored preview whose rows lack the lifecycle fields cannot be applied" do
    blob = export(Catalog::TABLES.keys)
    remove_source_ledger!
    run = preview(blob)
    contents = run.contents
    contents.fetch("incoming").fetch("transactions").each { |row| row.replace(row.slice(*FORMAT_1_TRANSACTION_FIELDS)) }
    run.contents = contents
    run.save!

    error = assert_raises(Refused) { apply(run) }

    assert_match(/older transfer format/, error.message)
    assert_equal 0, transactions.count
  end

  test "format 3 archives carry the lifecycle and settlement allocation history" do
    assert_equal 3, OfficialAccountSync::Archive::VERSION
    payload = as_environment("production") { OfficialAccountSync::Archive.unpack(export(%w[transactions settlement_allocations]), destination: "production") }
    assert_equal 3, payload.fetch("version")
    records = payload.fetch("records")
    row = records.fetch("transactions").find { |r| r.fetch("uuid") == @bank_row.uuid }
    assert_equal [@settled.uuid], row.fetch("settled_into_id")
    allocation = records.fetch("settlement_allocations").find { |a| a.fetch("transaction_id") == [@partial.uuid] }
    assert_equal false, allocation.fetch("final")
    assert_equal "posted", allocation.fetch("prior_lifecycle").fetch("bank_posting_status")
  end
end
