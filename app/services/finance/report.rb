require "bigdecimal"

module Finance
  # Everything an exported report contains, for one person and one dashboard period.
  # Totals come from the same services the dashboard uses (Snapshot, BalanceSync,
  # AccountOverview), so a downloaded report always matches what was on screen.
  # Every query is scoped to `user`; nothing here accepts a record id from outside.
  class Report
    SHEETS = %w[overview accounts categories transactions].freeze

    Row = Struct.new(:booked_on, :account, :merchant, :description, :category, :amount, :currency,
      :tax_review, :excluded, :counted, keyword_init: true)

    attr_reader :user, :profile, :period, :balance_summary

    # `balance_summary` is the BalanceSync summary the controller already computed for this request.
    def initialize(user:, profile:, period:, balance_summary: nil)
      raise ArgumentError, "profile must belong to user" unless profile.user_id == user.id
      @user = user
      @profile = profile
      @period = period
      @locale = I18n.locale
      @balance_summary = balance_summary || BalanceSync.summary(user: user)
    end

    def currency
      @currency ||= Fx::Preferences.new(user).read[:base_currency]
    end

    def snapshot
      @snapshot ||= Snapshot.new(user: user, start_date: period.start_date, end_date: period.end_date).to_h
    end

    def account_overview
      @account_overview ||= AccountOverview.new(summary: balance_summary, profile: profile)
    end

    # The balance shown on the dashboard's balance card; nil when none is known.
    def available_balance
      if user.finance_bank_accounts.where.not(currency: profile.currency).exists?
        return Fx::Portfolio.new(user: user, on: user.finance_today).value(to: currency)[:available_funds]&.to_d
      end
      in_reporting_currency(profile.displayed_balance(balance_summary))
    end

    def in_reporting_currency(amount)
      return amount if amount.nil? || profile.currency == currency
      @current_valuation ||= Fx::Valuation.new(snapshot: Fx::Store.new.latest(on: user.finance_today), on: user.finance_today)
      @current_valuation.convert(amount: amount, from: profile.currency, to: currency)[:converted_amount]&.to_d
    end

    def balance_as_of
      profile.manual_balance? ? profile.balance_as_of : balance_summary[:as_of_start]
    end

    # Spending by category with each category's share of total expenses (0..1, nil when there are no expenses).
    def categories
      expenses = snapshot[:expenses].to_d
      snapshot[:categories].map do |category|
        category.merge(share: expenses.positive? ? (category[:amount].to_d / expenses) : nil)
      end
    end

    # Rows read per round trip. An export holds one batch of plain values at a time, whatever the size of the ledger.
    BATCH_SIZE = 2_000
    # What an export row is built from. Nothing else of the (wide) ledger row is read.
    ROW_COLUMNS = %i[id booked_on bank_account_id statement_id merchant_id description original_description category amount
      source_currency tax_review excluded kind bank_posting_status deleted_at].freeze

    # Every transaction in the period, newest first. Categories are read as stored, so a
    # category the person corrected is exactly what is exported.
    def each_transaction_row(batch_size: BATCH_SIZE, &block)
      return enum_for(:each_transaction_row, batch_size: batch_size) unless block
      each_transaction_batch(batch_size: batch_size) { |rows| rows.each(&block) }
    end

    # The same rows, one array per round trip. Pages by (booked_on, id) on
    # index_finance_transactions_on_live_recent, so each batch is one index range read and nothing is sorted or
    # skipped over. The batches of one export see one database snapshot (a read-only REPEATABLE READ transaction),
    # so an entry edited while the file is being written can neither appear twice nor go missing; inside a
    # transaction the caller already opened, they see what that transaction sees.
    def each_transaction_batch(batch_size: BATCH_SIZE)
      return enum_for(:each_transaction_batch, batch_size: batch_size) unless block_given?
      table = Transaction.quoted_table_name
      scope = Transaction.live.where(user_id: user.id)
      scope = scope.where("#{table}.booked_on >= ?", period.start_date) if period.start_date
      scope = scope.where("#{table}.booked_on <= ?", period.end_date) if period.end_date
      scope = scope.order(booked_on: :desc, id: :desc).limit(batch_size)
      lookups = RowLookups.new(user)
      in_one_snapshot do
        after = nil
        loop do
          page = after ? scope.where("(#{table}.booked_on, #{table}.id) < (?, ?)", *after) : scope
          records = page.pluck(*ROW_COLUMNS)
          break if records.empty?
          # Rack consumes the response body after the controller restores its request locale.
          yield I18n.with_locale(@locale) { lookups.rows(records) }
          break if records.size < batch_size
          after = [records.last[1], records.last[0]]
        end
      end
    end

    # Builds export rows from plucked ledger values. Accounts, statements and merchants are read once per
    # export (each id the first time a batch mentions it), not once per row and not as records per row.
    # Row for row equal to .row_for, which stays the reference (test/services/finance/report_streaming_test.rb).
    class RowLookups
      MERCHANT_KEYS = 20_000 # distinct descriptions remembered before the memo starts over

      def initialize(user)
        @user = user
        @accounts = {}
        @statements = {}
        @merchants = {}
        @merchant_keys = {}
      end

      def rows(records)
        load(@accounts, records.map { |record| record[2] }) { |ids| BankAccount.where(id: ids).to_h { |account| [account.id, OwnAccount.new(account, @user)] } }
        load(@statements, records.map { |record| record[3] }) do |ids|
          found = Statement.where(id: ids).pluck(:id, :filename, :currency, :bank_account_id).to_h { |id, *rest| [id, rest] }
          load(@accounts, found.values.map(&:last)) { |account_ids| BankAccount.where(id: account_ids).to_h { |account| [account.id, OwnAccount.new(account, @user)] } }
          found
        end
        load(@merchants, records.map { |record| record[4] }) { |ids| Merchant.where(id: ids).pluck(:id, :name).to_h }
        records.map { |record| row(*record) }
      end

      private

      # What a row reads of an account: whether it is the person's own, its name and its currency.
      OwnAccount = Struct.new(:own, :display_name, :currency) do
        def initialize(account, user)
          own = account.user_id == user.id
          super(own, (account.display_name if own), (account.currency if own))
        end
      end

      def load(memo, ids)
        missing = ids.compact.uniq.reject { |id| memo.key?(id) }
        return if missing.empty?
        found = yield(missing)
        missing.each { |id| memo[id] = found[id] }
      end

      def row(_id, booked_on, bank_account_id, statement_id, merchant_id, description, original_description, category, amount,
        source_currency, tax_review, excluded, kind, bank_posting_status, deleted_at)
        filename, statement_currency, statement_account_id = @statements[statement_id]
        account = [@accounts[bank_account_id], @accounts[statement_account_id]].compact.find(&:own)
        Row.new(
          booked_on: booked_on,
          account: account&.display_name || filename || "",
          merchant: @merchants[merchant_id] || merchant_from(original_description.presence || description),
          description: description,
          category: category,
          amount: amount,
          currency: source_currency.presence || statement_currency.presence || account&.currency,
          tax_review: tax_review,
          excluded: excluded,
          # Transaction#counted?, on the same columns.
          counted: deleted_at.nil? && !excluded && Domain::COUNTED_KINDS.include?(kind) && bank_posting_status != "cancelled"
        )
      end

      def merchant_from(text)
        @merchant_keys.clear if @merchant_keys.size >= MERCHANT_KEYS
        @merchant_keys.fetch(text) { @merchant_keys[text] = Categorizer.merchant_key(text)&.titleize }
      end
    end

    # One export row for a transaction the caller has already scoped to `user`.
    def self.row_for(transaction, user:, currency: nil)
      raise ArgumentError, "transaction must belong to user" unless transaction.user_id == user.id
      statement = transaction.statement
      account = [transaction.bank_account, statement&.bank_account].compact.find { |candidate| candidate.user_id == user.id }
      Row.new(
        booked_on: transaction.booked_on,
        account: account&.display_name || statement&.filename || "",
        merchant: transaction.merchant&.name || Categorizer.merchant_key(transaction.original_description.presence || transaction.description)&.titleize,
        description: transaction.description,
        category: transaction.category,
        amount: transaction.amount,
        currency: transaction.source_currency.presence || statement&.currency.presence || account&.currency,
        tax_review: transaction.tax_review,
        excluded: transaction.excluded,
        counted: transaction.counted?
      )
    end

    def filename(extension)
      range = if period.start_date && period.end_date
        "#{period.start_date.iso8601}-to-#{period.end_date.iso8601}"
      else
        "all-time"
      end
      "billieweather-report-#{range}-#{user.finance_today.iso8601}.#{extension}"
    end

    private

    # Also outside the query cache: a request's cache keeps up to 100 results until the request ends (for a streamed
    # CSV, until the last byte is sent), and every batch is a distinct query, so it would hold the history again.
    def in_one_snapshot
      Transaction.uncached(dirties: false) do
        connection = Transaction.lease_connection
        next yield if connection.transaction_open?
        Transaction.transaction(isolation: :repeatable_read) do
          connection.execute("SET TRANSACTION READ ONLY")
          yield
        end
      end
    end
  end
end
