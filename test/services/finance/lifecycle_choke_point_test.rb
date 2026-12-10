require "test_helper"

# Finance::Lifecycle is the only writer of a ledger row's lifecycle columns
# (docs/architecture/transaction-lifecycle.md §2). This scan fails when another file under app/ or lib/ writes one
# of them on an existing row, so a new transition cannot be added beside the choke point by accident.
class FinanceLifecycleChokePointTest < ActiveSupport::TestCase
  # Only finance_transactions has these.
  OWN = %w[superseded_by_id settled_into_id bank_posting_status settlement_status reconciliation_status].freeze
  # Other tables have columns of the same name, so these count only in files that work with Finance::Transaction.
  SHARED = %w[deleted_at settled_amount settled_currency settled_on].freeze
  WRITE = /(?<![\w"'])(?:update_columns|update_column|update_all|update!?|assign_attributes|upsert_all)\s*\(/
  SQL = /\b(SELECT|WHERE|AND|OR|EXISTS|JOIN|CASE|AS)\b/
  CHOKE_POINT = "app/services/finance/lifecycle.rb".freeze

  # file => [reason, lines that may match]. Keep it short: every entry is a write this test cannot see through.
  ALLOWED = {
    "app/services/finance/data_deletion.rb" => ["everything of the person is deleted in the same transaction; the self-reference is cleared first", 1],
    "app/services/finance/ledger.rb" => ["restore_record! sets deleted_at in memory to validate refunds and puts it back; nothing is saved", 2],
    "app/models/finance/transaction.rb" => ["default_lifecycle: the state a new entry starts in (a creation default, not a transition)", 2],
    "app/services/finance/transfer_contract.rb" => ["WS05's upload restores an open suggestion's status on rows it just created; to be replaced by Lifecycle.suggestion! (WS07.md, needs from WS05)", 1]
  }.freeze

  def root_file?(file) = Rails.root.join(file).exist?

  def offences
    root = Rails.root
    Dir[root.join("{app,lib}/**/*.rb").to_s].sort.each_with_object(Hash.new { |hash, key| hash[key] = [] }) do |path, found|
      relative = Pathname(path).relative_path_from(root).to_s
      next if relative == CHOKE_POINT
      source = File.read(path)
      about_transactions = source.match?(/Finance::Transaction|\bTransaction\b|finance_transactions/)
      columns = about_transactions ? OWN + SHARED : OWN
      keys = /(?:\b|["':])(#{columns.join("|")})["']?\s*(?::(?!:)|=>)/
      assignment = /\.(#{columns.join("|")})\s*=(?![=~>])/
      # `"(finance_transactions.bank_posting_status = 'cancelled')"`: a SQL predicate inside a string literal, a read.
      quoted = /["'][^"']*\.(?:#{columns.join("|")})\s*=/
      source.each_line.with_index(1) do |line, number|
        code = line.sub(/(^|\s)#.*$/, "")
        next unless (code.match?(WRITE) && code.match?(keys)) || (code.match?(assignment) && !code.match?(SQL) && !code.match?(quoted))
        # Creating a settlement or an allocation states its own settled_amount; that is not a transaction write.
        next if code.match?(/\b(Settlement|SettlementAllocation|Receivable\w+|Pocket|AccountCurrencyLedger)\.(create!?|new)\b/)
        found[relative] << "#{number}: #{code.strip.first(160)}"
      end
    end
  end

  test "no file other than Finance::Lifecycle writes lifecycle columns of an existing transaction" do
    found = offences
    unexpected = found.reject { |file, lines| ALLOWED.key?(file) && lines.size <= ALLOWED.fetch(file).last }
    assert_empty unexpected, "Route these through Finance::Lifecycle (or list the file in ALLOWED with the reason):\n" +
      unexpected.map { |file, lines| "#{file}\n  #{lines.join("\n  ")}" }.join("\n")
    stale = ALLOWED.keys.select { |file| root_file?(file) } - found.keys
    assert_empty stale, "ALLOWED lists files that no longer write lifecycle columns: #{stale.join(", ")}"
  end
end
