require "test_helper"

# Enumerates the transaction lifecycle (docs/architecture/transaction-lifecycle.md §2 and §4): every event from
# every state, for a receipt entry and for a bank row. Allowed transitions are performed through the service that
# owns them and must leave a consistent ledger; every other pair must be refused by Finance::Lifecycle and change
# nothing.
class FinanceLifecycleTransitionsTest < ActiveSupport::TestCase
  Lifecycle = Finance::Lifecycle
  Recorder = Finance::Settlements::Recorder
  LINES = ["WHOLE FOODS MARKET", "2525 Lamar Blvd", "Austin, TX 78705", "11/16/2026 6:42 PM", "ORGANIC BANANAS 1.98", "SUBTOTAL 44.94", "TAX 3.66",
    "TOTAL 48.60", "VISA **** 4821 48.60", "TRANS# 004512"].freeze
  COLUMNS = %w[deleted_at superseded_by_id settled_into_id bank_posting_status settlement_status reconciliation_status settled_amount].freeze

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |p| p.currency = "USD" }
    Finance::Profile.where(user_id: @user.id).update_all(currency: "USD")
    @card = Finance::BankAccount.create!(user: @user, manual: true, name: "Card", currency: "USD", account_type: "credit_card", opening_balance: 0, last4: "4821")
    @ledger = Finance::Ledger.new(@user)
    @receipts = Finance::ReceiptReconciler.new(@user)
    @receipt = Finance::ReceiptIngestion.call(user: @user, source: "app", lines: LINES.map { |t| {text: t, confidence: 0.95} }).receipt
    @receipt.update!(bank_account: @card)
    @entry = @receipts.record!(@receipt)
    # Far from the receipt's date, so nothing is matched automatically.
    io = StringIO.new("Date,Description,Amount\n2026-12-20,ZXQ FAR ROW,-48.60\n2026-12-21,ZXQ OTHER ROW,-7.00\n")
    io.define_singleton_method(:original_filename) { "bank.csv" }
    statement = Finance::StatementImporter.new(user: @user, file: io, currency: "USD", bank_account: @card).call
    @bank, @other = statement.transactions.order(:booked_on).to_a
    @typed = @ledger.create(kind: "expense", amount: "48.60", booked_on: "2026-12-19", account_id: @card.id, category: "Shopping", description: "Typed")
    Finance::TransactionLink.where(user_id: @user.id, link_type: "pending_to_posted").delete_all
    Finance::Transaction.where(user_id: @user.id).update_all(reconciliation_status: "unreconciled")
    assert_equal [], violations
  end

  def violations = Finance::LedgerInvariants.new(@user).violations.map(&:to_s)

  def columns(row) = Finance::Transaction.where(id: row.id).pick(*COLUMNS)

  # Puts `subject` (:entry or :bank) into `state` through the real services.
  def reach(subject, state)
    row = (subject == :entry) ? @entry : @bank
    case state
    when "live" then nil
    when "trashed" then @ledger.delete(row)
    when "superseded" then @receipts.link_manually(@receipt, @bank)
    when "retired" then Recorder.attach!(transaction: @typed, amount: row.amount, currency: "USD", on: row.booked_on, source_row: row)
    end
    row.reload
  end

  # The service call that owns an allowed transition.
  def perform(subject, event, row)
    case event
    when :trash then @ledger.delete(row)
    when :restore then @ledger.restore(row)
    when :supersede then @receipts.link_manually(@receipt, @bank)
    when :unsupersede then @receipts.undo(@receipt.matches.confirmed.first)
    when :retire then Recorder.attach!(transaction: @typed, amount: row.amount, currency: "USD", on: row.booked_on, source_row: row)
    when :revive then Recorder.reverse!(Finance::Settlement.confirmed.find_by!(user_id: @user.id, source_transaction_id: row.id))
    end
  end

  # The same event sent straight to the choke point (what a new caller would do).
  def direct(subject, event, row)
    case event
    when :trash then Lifecycle.trash!(row)
    when :restore then Lifecycle.restore!(row)
    when :supersede then Lifecycle.supersede!(row, by: (subject == :entry) ? @bank : @other)
    when :unsupersede then Lifecycle.unsupersede!(row)
    when :retire then Lifecycle.retire!(row, into: @typed)
    when :revive then Lifecycle.revive!(row)
    end
  end

  REACHABLE = {entry: %w[live trashed superseded], bank: %w[live trashed retired]}.freeze
  APPLIES = {supersede: [:entry], unsupersede: [:entry], retire: [:bank], revive: [:bank]}.freeze

  test "every presence transition: allowed ones keep the ledger consistent, all others are refused and change nothing" do
    seen = []
    REACHABLE.each do |subject, states|
      states.each do |state|
        Lifecycle::PRESENCE_EVENTS.each do |event, (from, to)|
          ActiveRecord::Base.transaction(requires_new: true) do
            row = reach(subject, state)
            assert_equal state, Lifecycle.presence(row), "setup #{subject} #{state}"
            allowed = from == state && APPLIES.fetch(event, %i[entry bank]).include?(subject)
            if allowed
              perform(subject, event, row)
              assert_equal to, Lifecycle.presence(row.reload), "#{subject}: #{state} --#{event}--> #{to}"
            else
              before = columns(row)
              assert_raises(Lifecycle::Refused, "#{subject}: #{event} from #{state} must be refused") { direct(subject, event, row) }
              assert_equal before, columns(row), "#{subject}: refused #{event} from #{state} changed the row"
            end
            assert_equal [], violations, "#{subject}: #{event} from #{state}"
            seen << [state, event]
            raise ActiveRecord::Rollback
          end
        end
      end
    end
    expected = Lifecycle::PRESENCE.product(Lifecycle::PRESENCE_EVENTS.keys)
    assert_equal expected.sort, seen.uniq.sort, "every (state, event) pair of the model was exercised"
  end

  test "a superseded or retired row cannot be reached by the services that only act on live rows" do
    reach(:entry, "superseded")
    assert_raises(Finance::Ledger::Invalid) { @ledger.delete(@entry) }
    assert_raises(Recorder::Error) { Recorder.attach!(transaction: @entry, amount: -48.60.to_d, currency: "USD", on: Date.new(2026, 12, 21), source_row: @other) }
    @receipts.undo(@receipt.matches.confirmed.first)
    reach(:bank, "retired")
    assert_raises(Finance::Ledger::Invalid) { @ledger.delete(@bank) }
    assert_raises(Finance::Ledger::Invalid) { @receipts.link_manually(@receipt, @bank) }
    assert_equal [], violations
  end

  # Settlement states of an entry: recorded (posted, nothing to settle), awaiting the bank, partially settled, settled.
  def settlement_state(row) = row.reload.then { |r| [r.bank_posting_status, r.settlement_status] }

  SETTLEMENT_STATES = {"recorded" => %w[posted not_required], "awaiting" => %w[pending unsettled], "partial" => %w[pending partially_settled], "settled" => %w[posted settled]}.freeze
  # event => {state => resulting state, or :refused}
  SETTLEMENT_EVENTS = {
    settle_part: {"recorded" => "partial", "awaiting" => "partial", "partial" => "partial", "settled" => :refused},
    settle_final: {"recorded" => "settled", "awaiting" => "settled", "partial" => "settled", "settled" => :refused},
    post_as_entered: {"recorded" => :refused, "awaiting" => "recorded", "partial" => :refused, "settled" => :refused},
    reverse_all: {"recorded" => "recorded", "awaiting" => "awaiting", "partial" => :origin, "settled" => :origin}
  }.freeze

  def settlement_entry(state)
    cny = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB #{SecureRandom.hex(2)}", currency: "CNY", account_type: "credit_card", opening_balance: 0)
    day = Date.new(2026, 11, 20)
    origin = (state == "recorded") ? "recorded" : "awaiting"
    entry = Finance::Transaction.create!(user: @user, bank_account: cny, booked_on: day, description: "Hotel", amount: -100,
      source_currency: (origin == "recorded") ? "CNY" : "USD", kind: "expense", category: "Shopping", entry_origin: "manual")
    Recorder.attach!(transaction: entry, amount: -300, currency: "CNY", on: day + 1, original_portion: -40, final: false) if %w[partial settled].include?(state)
    Recorder.attach!(transaction: entry, amount: -420, currency: "CNY", on: day + 2, final: true) if state == "settled"
    [entry, origin]
  end

  test "every settlement transition: allowed ones land in the documented state, the others are refused" do
    SETTLEMENT_EVENTS.each do |event, outcomes|
      outcomes.each do |state, outcome|
        ActiveRecord::Base.transaction(requires_new: true) do
          entry, origin = settlement_entry(state)
          assert_equal SETTLEMENT_STATES.fetch(state), settlement_state(entry), "setup #{state}"
          day = entry.booked_on
          action = lambda do
            case event
            when :settle_part then Recorder.attach!(transaction: entry, amount: -70, currency: "CNY", on: day + 3, original_portion: -10, final: false)
            when :settle_final then Recorder.attach!(transaction: entry, amount: -70, currency: "CNY", on: day + 3, final: true)
            when :post_as_entered then Recorder.confirm_as_entered!(entry)
            when :reverse_all then Finance::Settlement.confirmed.where(user_id: @user.id).order(:id).each { |s| Recorder.reverse!(s) }
            end
          end
          if outcome == :refused
            before = columns(entry)
            assert_raises(Recorder::Error, "#{event} from #{state}") { action.call }
            assert_equal before, columns(entry)
          else
            action.call
            expected = (outcome == :origin) ? origin : outcome
            assert_equal SETTLEMENT_STATES.fetch(expected), settlement_state(entry), "#{state} --#{event}--> #{expected}"
          end
          assert_equal [], violations, "#{event} from #{state}"
          raise ActiveRecord::Rollback
        end
      end
    end
  end

  test "a row that is not live cannot be settled or posted as entered" do
    entry, = settlement_entry("awaiting")
    @ledger.delete(entry)
    assert_raises(Recorder::Error) { Recorder.attach!(transaction: entry.reload, amount: -700, currency: "CNY", on: entry.booked_on, final: true) }
    assert_raises(Recorder::Error) { Recorder.confirm_as_entered!(entry) }
    assert_equal [], violations
  end
end
