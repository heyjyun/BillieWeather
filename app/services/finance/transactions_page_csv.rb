require "csv"

module Finance
  # The Transactions page's CSV download (Finance::TransactionsController#index, format csv), produced while it
  # is sent. The columns, values and row order are those of the original in-memory export, so existing
  # spreadsheets and scripts still work: entries in id order (the order `find_each` gave it, which ignored the
  # list's newest-first order), no byte-order mark. The fuller report CSV is Finance::TransactionCsv.
  #
  # Rows are read in keyset batches (id > the last id sent) of only the columns the file needs, plus each batch's
  # statement and account currencies in one query each, so one batch is in memory at a time however long the
  # ledger is. Batches are read outside the request's query cache: it would otherwise keep every batch until the
  # download ends. Like `find_each` before, the batches are separate statements: an entry edited while the file
  # is being read shows the state its batch saw.
  class TransactionsPageCsv
    HEADERS = ["Date", "Description", "Amount", "Currency", "Category", "Tax review", "Excluded"].freeze
    BATCH_SIZE = 1_000
    COLUMNS = %i[id booked_on description amount statement_id bank_account_id category tax_review excluded].freeze

    # `scope`: the filtered Finance::Transaction relation of the list (its order, includes and pagination are
    # ignored). `currency`: the profile currency, for an entry with neither statement nor account currency.
    def initialize(scope, currency:, batch_size: BATCH_SIZE)
      @scope = scope
      @currency = currency
      @batch_size = Integer(batch_size)
    end

    # The file in pieces: the header line, then the lines of each batch. Lazy: a batch is read only when the
    # previous piece has been taken.
    def chunks
      Enumerator.new do |output|
        output << CSV.generate_line(HEADERS)
        each_batch { |rows, currencies| output << rows.each_with_object(+"") { |row, lines| lines << line(row, currencies) } }
      end
    end

    private

    def each_batch
      table = Transaction.arel_table
      columns = COLUMNS.map { |name| table[name] }
      relation = @scope.except(:includes, :preload, :eager_load, :order, :limit, :offset).reorder(table[:id].asc).limit(@batch_size)
      last_id = nil
      loop do
        batch = last_id ? relation.where(table[:id].gt(last_id)) : relation
        rows = Transaction.uncached { batch.pluck(*columns) }
        break if rows.empty?
        yield rows, currencies(rows)
        break if rows.size < @batch_size
        last_id = rows.last.first
      end
    end

    # The currency the original export wrote: the statement's, else the account's, else the profile's.
    def currencies(rows)
      statement_ids = rows.filter_map { |row| row[4] }.uniq
      account_ids = rows.filter_map { |row| row[5] }.uniq
      Transaction.uncached do
        {statement: statement_ids.empty? ? {} : Statement.where(id: statement_ids).pluck(:id, :currency).to_h,
         account: account_ids.empty? ? {} : BankAccount.where(id: account_ids).pluck(:id, :currency).to_h}
      end
    end

    def line(row, currencies)
      _id, booked_on, description, amount, statement_id, bank_account_id, category, tax_review, excluded = row
      currency = currencies[:statement][statement_id] || currencies[:account][bank_account_id] || @currency
      CSV.generate_line([booked_on.iso8601, TransactionCsv.safe_text(description), amount.to_s("F"), currency,
        TransactionCsv.safe_text(category), tax_review, excluded])
    end
  end
end
