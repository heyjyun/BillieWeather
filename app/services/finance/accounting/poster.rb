module Finance
  module Accounting
    # Posts deterministic, balanced, immutable journal entries in the book's functional currency
    # (docs/architecture/multi-currency-ledger.md §6). Every post is idempotent by `source_key` and runs in one
    # database transaction under a row lock of the book; the unique (book_id, source_key) index settles races.
    #
    # Source keys: "txn:<id>:v<n>", "settlement:<uuid>", "link:<id>", "invoice:<id>", "payment:<id>",
    # "opening:<account id>", "reversal:<entry uuid>". After a reversal the next post of the same source is a
    # correction and gets the next version (":v2", ...).
    #
    # Rules:
    # * Expense / income / refund: Dr expense (or Cr income) against the account currency subledger, only for a
    #   confirmed posting (Amounts::Facts → :posting). A row with settlement_status not_required posts itself
    #   ("txn:"); a settled row posts each confirmed settlement ("settlement:", cash basis on the bank's date).
    #   Pending or unsettled rows post nothing.
    # * Card payment / transfer links: balance-sheet lines only, never an expense. A line that reduces a
    #   non-functional subledger is valued at its average carrying value (Σ functional ÷ Σ native of the lines
    #   already posted on that ledger account in that currency); the difference to the functional amount actually
    #   paid is realized FX. A line that increases a position (or exceeds it) uses the market reference rate.
    # * Receivables: the invoice is accrued on its issue date (Dr AR / Cr income); a payment clears AR at its
    #   carrying value (Dr bank / Cr AR, difference → realized FX). The income row a payment is matched to posts
    #   nothing of its own (it is the same money).
    # * Functional amount: same currency → same amount, no rate. Otherwise the market reference rate on the
    #   recognition date (Fx::Store, ≤ 7 days carry-forward, like Fx::LedgerValues); the rate and the snapshot id
    #   are stored on the line. No rate → nothing is posted (:missing_rate); a rate is never invented.
    # * Rounding: native amounts at the currency's precision (Fx::Registry::UNITS), functional amounts rounded
    #   half-even per line. A rounding residue (at most one functional minor unit per line) is booked to
    #   realized FX so every entry is exactly balanced; a larger residue on a non-FX entry is refused.
    #
    # Returns a Result: status :posted, :already_posted, :reversed, :pending, :missing_rate or :not_applicable.
    class Poster
      class Error < StandardError
        attr_reader :code
        def initialize(code) = super(@code = code.to_s)
      end

      class Unbalanced < Error
        def initialize = super(:unbalanced)
      end

      class MissingRate < StandardError; end

      Result = Data.define(:status, :entries, :reason) do
        def entry = entries.first
        def posted? = %i[posted already_posted].include?(status)
      end

      Line = Struct.new(:ledger_account, :currency_ledger, :native, :currency, :functional, :rate, :reference, :memo, keyword_init: true)

      MAX_STALENESS = 7
      CARRYING = "carrying"

      attr_reader :book, :functional

      def initialize(book, store: Fx::Store.new)
        @book, @store = book, store
        @functional = book.base_currency
        @sheets = {}
      end

      def chart = @chart ||= ChartOfAccounts.new(book)

      # ---- transactions ---------------------------------------------------------------------------------------

      def post_transaction(t)
        own!(t)
        return result(:not_applicable, reason: :not_live) unless t.deleted_at.nil? && t.superseded_by_id.nil? && t.settled_into_id.nil?
        return result(:not_applicable, reason: :cancelled) if t.bank_posting_status == "cancelled"
        return result(:not_applicable, reason: :ignored) if t.kind == "ignored"
        return result(:not_applicable, reason: :link_required) if %w[transfer card_payment].include?(t.kind)
        return result(:not_applicable, reason: :receivable_payment) if ReceivablePayment.where(user_id: t.user_id, ledger_transaction_id: t.id).exists?
        account = t.bank_account or return result(:not_applicable, reason: :no_account)

        if t.settlement_status != "not_required"
          settlements = Settlement.where(id: SettlementAllocation.where(transaction_id: t.id).select(:settlement_id)).order(:settlement_date, :id)
          # Reversed settlements first: their entries are reversed; only confirmed ones count as posted.
          settlements.reject { |s| s.status == "confirmed" }.each { |s| post_settlement(s) }
          results = settlements.select { |s| s.status == "confirmed" }.map { |s| post_settlement(s) }
          failed = results.find { |r| r.status == :missing_rate }
          return failed if failed
          results = results.select { |r| r.entries.any? }
          return result(:pending) if results.empty?
          return result((results.any? { |r| r.status == :posted }) ? :posted : :already_posted, entries: results.flat_map(&:entries))
        end

        posting = Amounts::Facts.resolve(t)[:posting] or return result(:pending)
        native = dec(posting[:amount])
        return result(:not_applicable, reason: :zero) if native.zero?
        versioned(t, "txn:#{t.id}", versioned_first: true) do |key|
          write(key, entry_type: entry_type_for(t), on: t.booked_on, source: t, memo: t.description) do
            ledger, sub = chart.subledger_for(account, posting[:currency])
            lines = [market_line(sub, ledger, native, posting[:currency], t.booked_on)]
            lines << market_line(counter_account(t), nil, -native, posting[:currency], t.booked_on)
            [lines, :rounding]
          end
        end
      end

      # One confirmed settlement: its allocations, each against the settled transaction's category, on the
      # settlement date. A reversed settlement reverses its entry.
      def post_settlement(s)
        own!(s)
        key = "settlement:#{s.uuid}"
        if s.status == "reversed"
          entry = latest_entry(s)
          return result(:not_applicable, reason: :reversed_unposted) unless entry
          return result(:reversed, entries: [entry]) unless entry.status == "posted"
          return reverse!(entry)
        end
        allocations = s.allocations.includes(:finance_transaction).order(:id).to_a
          .select { |a| Domain::COUNTED_KINDS.include?(a.finance_transaction.kind) }
        return result(:not_applicable, reason: :no_counted_allocation) if allocations.empty?
        versioned(s, key) do |versioned_key|
          write(versioned_key, entry_type: "settlement", on: s.settlement_date, source: s, memo: s.bank_reference) do
            sub = chart.subledger(s.account_currency_ledger)
            fee = (allocations.one? && s.fee_amount.to_d.positive? && s.settled_amount.negative?) ? s.fee_amount.to_d : 0.to_d
            lines = allocations.flat_map do |a|
              t = a.finance_transaction
              amount = a.settled_amount.to_d
              list = [market_line(sub, s.account_currency_ledger, amount, s.settled_currency, s.settlement_date, memo: t.description.first(200))]
              list << market_line(counter_account(t), nil, -amount - fee, s.settled_currency, s.settlement_date)
              list << market_line(chart.system("fees"), nil, fee, s.settled_currency, s.settlement_date) if fee.positive?
              list
            end
            [lines, :rounding]
          end
        end
      end

      # A confirmed transfer or card payment: both legs on their subledgers, fee to fees, FX difference realized.
      def post_link(link)
        own!(link)
        return result(:not_applicable, reason: :link_type) unless %w[transfer card_payment].include?(link.link_type)
        return result(:not_applicable, reason: :not_confirmed) unless link.status == "confirmed" && link.to_transaction
        from, to = link.from_transaction, link.to_transaction
        legs = [from, to].map { |t| [t, Amounts::Facts.resolve(t)[:posting]] }
        return result(:pending) if legs.any? { |t, posting| posting.nil? || t.bank_account.nil? }
        return result(:not_applicable, reason: :cancelled) if legs.any? { |t, _| t.bank_posting_status == "cancelled" || !t.deleted_at.nil? }
        on = [from.booked_on, to.booked_on].max
        fee = dec((link.fx_details || {})["fee"] || 0)
        # Same currency on both legs: there is no FX difference to realize, so the legs and the fee must net to zero.
        # (Only a cross-currency difference is realized FX; §6.)
        if legs.map { |_, posting| posting[:currency] }.uniq.one? && (legs.sum { |_, posting| dec(posting[:amount]) } + fee).nonzero?
          return result(:unbalanced, reason: :same_currency_difference)
        end
        versioned(link, "link:#{link.id}") do |key|
          write(key, entry_type: (link.link_type == "card_payment") ? "repayment" : "transfer", on: on, source: link, memo: from.description) do
            lines = legs.flat_map do |t, posting|
              ledger, sub = chart.subledger_for(t.bank_account, posting[:currency])
              clearing_lines(sub, ledger, dec(posting[:amount]), posting[:currency], on, memo: t.description.first(200))
            end
            if fee.positive?
              currency = legs.first.last[:currency]
              lines << market_line(chart.system("fees"), nil, fee, currency, on)
            end
            [lines, :fx]
          end
        end
      end

      # ---- receivables ----------------------------------------------------------------------------------------

      def post_invoice(invoice)
        own!(invoice)
        amount = dec(invoice.amount)
        versioned(invoice, "invoice:#{invoice.id}") do |key|
          write(key, entry_type: "accrual", on: invoice.issued_on, source: invoice, memo: invoice.display_name.presence) do
            lines = [market_line(chart.system("accounts_receivable"), nil, amount, invoice.currency, invoice.issued_on),
              market_line(chart.invoice_income, nil, -amount, invoice.currency, invoice.issued_on)]
            [lines, :rounding]
          end
        end
      end

      # A write-off recognizes the loss on its own date and leaves the original accrual intact.
      def post_write_off(invoice)
        own!(invoice)
        return result(:not_applicable) unless invoice.written_off?
        versioned(invoice, "write_off:#{invoice.id}") do |key|
          write(key, entry_type: "adjustment", on: invoice.written_off_on, source: invoice, memo: invoice.write_off_reason) do
            credits = clearing_lines(chart.system("accounts_receivable"), nil, -dec(invoice.written_off_amount),
              invoice.currency, invoice.written_off_on)
            expense = Line.new(ledger_account: chart.system("bad_debt"), native: -credits.sum(&:functional),
              currency: functional, functional: -credits.sum(&:functional))
            [credits + [expense], nil]
          end
        end
      end

      # The bank account is the matched income row's account unless given.
      def post_payment(payment, account: nil)
        own!(payment)
        invoice = payment.invoice
        account ||= payment.ledger_transaction&.bank_account
        own!(account) if account
        accrual = post_invoice(invoice)
        return accrual unless accrual.posted?
        amount = dec(payment.amount)
        # The bank leg is what the bank actually credited: the matched income row's confirmed posting (its own
        # currency), or the invoice amount when no bank row is matched yet. The receivable clears in the invoice
        # currency; only a difference between two currencies is realized FX.
        bank = payment.ledger_transaction && Amounts::Facts.resolve(payment.ledger_transaction)[:posting]
        return result(:pending) if payment.ledger_transaction && bank.nil?
        bank_amount, bank_currency = bank ? [dec(bank[:amount]), bank[:currency]] : [amount, invoice.currency]
        # In the invoice currency the bank must have credited exactly the payment; a difference is a fee or a wrong
        # match, not FX. The functional difference between invoice-date and receipt-date rates is realized FX.
        return result(:unbalanced, reason: :amount_difference) if bank_currency == invoice.currency && bank_amount != amount
        versioned(payment, "payment:#{payment.id}") do |key|
          write(key, entry_type: "receipt", on: payment.received_on, source: payment, memo: invoice.display_name.presence) do
            ledger, sub = account ? chart.subledger_for(account, bank_currency) : [nil, chart.system("undeposited_funds")]
            lines = [market_line(sub, ledger, bank_amount, bank_currency, payment.received_on)]
            lines += clearing_lines(chart.system("accounts_receivable"), nil, -amount, invoice.currency, payment.received_on)
            [lines, :fx]
          end
        end
      end

      # ---- opening balances, manual entries, reversals ----------------------------------------------------------

      # The account's opening balance (primary currency) against opening balance equity.
      def post_opening_balance(account, on: account.opening_balance_on || account.created_at.to_date)
        own!(account)
        amount = dec(account.opening_balance)
        return result(:not_applicable, reason: :zero) if amount.zero? || account.currency.blank?
        versioned(account, "opening:#{account.id}") do |key|
          write(key, entry_type: "opening", on: on, source: account, memo: account.display_name.first(300)) do
            ledger, sub = chart.subledger_for(account, account.currency)
            [[market_line(sub, ledger, amount, account.currency, on), market_line(chart.system("opening_balance_equity"), nil, -amount, account.currency, on)], :rounding]
          end
        end
      end

      # An explicit entry with explicit functional amounts (adjustments). Refused unless exactly balanced.
      # lines: [{ledger_account:, functional:, native: (default functional), currency: (default functional),
      #          rate:, reference:, memo:, currency_ledger:}]
      def post_entry!(source_key:, on:, lines:, entry_type: "adjustment", memo: nil)
        built = lines.map do |l|
          own!(l.fetch(:ledger_account))
          Line.new(ledger_account: l[:ledger_account], currency_ledger: l[:currency_ledger], functional: dec(l.fetch(:functional)),
            native: dec(l[:native] || l[:functional]), currency: l[:currency] || functional, rate: l[:rate], reference: l[:reference], memo: l[:memo])
        end
        write(source_key, entry_type: entry_type, on: on, source: nil, memo: memo) { [built, nil] }
      end

      # Corrections: a reversal entry with every line negated; the original becomes "reversed".
      def reverse!(entry, on: entry.recognition_date, memo: nil)
        own!(entry)
        raise Error, :wrong_book unless entry.book_id == book.id
        raise Error, :reversal_of_reversal if entry.entry_type == "reversal"
        key = "reversal:#{entry.uuid}"
        outcome = write(key, entry_type: "reversal", on: on, source: entry, memo: memo || "Reversal of #{entry.source_key}", reverses: entry) do
          raise Error, :not_posted unless entry.reload.status == "posted"
          lines = entry.lines.order(:id).map do |l|
            Line.new(ledger_account: l.ledger_account, currency_ledger: l.account_currency_ledger, native: -l.native_amount, currency: l.native_currency,
              functional: -l.functional_amount, rate: l.accounting_exchange_rate, reference: l.exchange_rate_reference, memo: l.memo)
          end
          [lines, nil]
        end
        (outcome.status == :posted) ? result(:reversed, entries: outcome.entries) : outcome
      end

      # The income, expense or equity account a counted row is posted against.
      def counter_account(t)
        return chart.system("opening_balance_equity") if %w[opening_balance adjustment].include?(t.kind)
        chart.category(t.category, Domain::INCOME_KINDS.include?(t.kind) ? "income" : "expense")
      end

      private

      def result(status, entries: [], reason: nil) = Result.new(status: status, entries: entries, reason: reason)

      def own!(record)
        raise Error, :wrong_owner unless record.user_id == book.user_id
        record
      end

      def dec(value) = value.is_a?(BigDecimal) ? value : BigDecimal(value.to_s)

      def entry_type_for(t)
        case t.kind
        when "opening_balance" then "opening"
        when "adjustment" then "adjustment"
        else "transaction"
        end
      end


      # ---- versions and writing --------------------------------------------------------------------------------

      def latest_entry(source)
        JournalEntry.where(book_id: book.id, source_type: source.class.name, source_id: source.id).where.not(entry_type: "reversal").order(id: :desc).first
      end

      # The first post uses `base` (or base:v1); after its entry was reversed the next post is version n+1.
      def versioned(source, base, versioned_first: false)
        history = JournalEntry.where(book_id: book.id, source_type: source.class.name, source_id: source.id)
          .where("source_key = ? OR source_key LIKE ?", base, "#{ActiveRecord::Base.sanitize_sql_like(base)}:v%")
        active = history.posted.first
        return result(:already_posted, entries: [active]) if active
        version = history.count + 1
        key = (version == 1 && !versioned_first) ? base : "#{base}:v#{version}"
        yield key
      end

      def write(key, entry_type:, on:, source:, memo:, reverses: nil)
        existing = JournalEntry.find_by(book_id: book.id, source_key: key)
        return result(:already_posted, entries: [existing]) if existing
        entry = nil
        posted = false
        JournalEntry.transaction(requires_new: true) do
          Book.where(id: book.id).lock(AutomaticPosting::BOOK_LOCK).pick(:id)
          entry = JournalEntry.find_by(book_id: book.id, source_key: key)
          unless entry
            lines, absorb = yield
            entry = insert!(key, entry_type, on, source, memo, balance(lines, absorb), reverses)
            reverses&.update!(status: "reversed")
            posted = true
          end
        end
        result(posted ? :posted : :already_posted, entries: [entry])
      rescue MissingRate => error
        @chart = nil # accounts created inside the rolled-back savepoint are gone
        result(:missing_rate, reason: Date.iso8601(error.message))
      rescue ActiveRecord::RecordNotUnique
        @chart = nil
        result(:already_posted, entries: [JournalEntry.find_by!(book_id: book.id, source_key: key)])
      rescue
        @chart = nil
        raise
      end

      # Drops empty lines; books a rounding residue (or, for FX entries, the realized difference) to realized FX.
      def balance(lines, absorb)
        lines = lines.reject { |l| l.native.zero? && l.functional.zero? }
        residue = lines.sum(0.to_d) { |l| l.functional }
        unless residue.zero?
          tolerance = minor_unit * lines.size
          allowed = absorb == :fx || (absorb == :rounding && residue.abs <= tolerance)
          raise Unbalanced unless allowed
          lines << Line.new(ledger_account: chart.system("realized_fx"), native: -residue, currency: functional, functional: -residue,
            memo: (absorb == :fx) ? "Realized FX difference" : "Rounding")
        end
        lines
      end

      def insert!(key, entry_type, on, source, memo, lines, reverses)
        raise Unbalanced if lines.size < 2 || !lines.sum(0.to_d) { |l| l.functional }.zero?
        # Reversals negate historical amounts in the original entry's functional currency.
        entry_currency = reverses ? reverses.functional_currency : functional
        entry = JournalEntry.new(user_id: book.user_id, book: book, functional_currency: entry_currency, recognition_date: on,
          posting_date: Date.current, entry_type: entry_type, source_type: source&.class&.name, source_id: source&.id,
          source_key: key, source_fingerprint: AutomaticPosting.fingerprint(source, write_off: key.start_with?("write_off:")), reverses_entry: reverses, memo: memo&.to_s&.first(300))
        lines.each do |l|
          own!(l.ledger_account)
          entry.lines.build(user_id: book.user_id, ledger_account: l.ledger_account, account_currency_ledger: l.currency_ledger,
            functional_amount: l.functional, native_amount: l.native, native_currency: l.currency,
            accounting_exchange_rate: l.rate, exchange_rate_reference: l.reference, memo: l.memo&.first(200))
        end
        unless entry.valid?
          raise Unbalanced if entry.errors.of_kind?(:lines, :unbalanced)
          raise ActiveRecord::RecordInvalid, entry
        end
        entry.save!
        entry
      end

      # ---- valuation -------------------------------------------------------------------------------------------

      def units(currency) = [Fx::Registry::UNITS.fetch(currency), 4].min

      def minor_unit = BigDecimal(10)**-units(functional)

      def round(value, currency) = BigDecimal(Fx::Registry.fixed(value.to_r, units(currency)))

      def rate_value(value)
        rate = BigDecimal(Fx::Registry.fixed(value.to_r.abs, 12))
        rate.positive? ? rate : nil
      end

      # Native amount valued at the market reference rate on `on` (identity in the functional currency).
      def market_line(ledger_account, currency_ledger, native, currency, on, memo: nil)
        native = round(native, currency)
        return Line.new(ledger_account: ledger_account, currency_ledger: currency_ledger, native: native, currency: currency, functional: native, memo: memo) if currency == functional
        converted = convert(native, currency, on)
        Line.new(ledger_account: ledger_account, currency_ledger: currency_ledger, native: native, currency: currency,
          functional: BigDecimal(converted[:converted_amount]), rate: rate_value(Fx::Registry.decimal(converted[:rate])),
          reference: "fx:#{converted[:snapshot_id]}", memo: memo)
      end

      def convert(native, currency, on)
        @sheets[on] = [@store.latest(on: on)] unless @sheets.key?(on)
        sheet = @sheets[on].first
        sheet = nil if sheet && on - sheet.effective_on > MAX_STALENESS
        converted = Fx::Valuation.new(snapshot: sheet, on: on).convert(amount: native.to_s("F"), from: currency, to: functional)
        raise MissingRate, on.iso8601 unless converted[:converted_amount] && converted[:snapshot_id]
        converted
      end

      # Σ native and Σ functional already posted on a ledger account in one currency up to `on`.
      def carrying(ledger_account, currency, on)
        native, func = JournalLine.joins(:journal_entry)
          .where(ledger_account_id: ledger_account.id, native_currency: currency, finance_journal_entries: {book_id: book.id, recognition_date: ..on})
          .pick(Arel.sql("COALESCE(SUM(finance_journal_lines.native_amount), 0)"), Arel.sql("COALESCE(SUM(finance_journal_lines.functional_amount), 0)"))
        [dec(native || 0), dec(func || 0)]
      end

      # A balance-sheet movement. The part that reduces an existing non-functional position is valued at the
      # position's average carrying value; any remainder (a new or increased position) at the market rate.
      def clearing_lines(ledger_account, currency_ledger, native, currency, on, memo: nil)
        native = round(native, currency)
        return [market_line(ledger_account, currency_ledger, native, currency, on, memo: memo)] if currency == functional
        balance, carried = carrying(ledger_account, currency, on)
        return [market_line(ledger_account, currency_ledger, native, currency, on, memo: memo)] if balance.zero? || balance.positive? == native.positive?
        cleared = (native.abs >= balance.abs) ? -balance : native
        value = (cleared == -balance) ? -carried : round(cleared * carried / balance, functional)
        lines = [Line.new(ledger_account: ledger_account, currency_ledger: currency_ledger, native: cleared, currency: currency, functional: value,
          rate: carried.zero? ? nil : rate_value(carried.to_r / balance.to_r), reference: "#{CARRYING}:#{ledger_account.id}", memo: memo)]
        rest = native - cleared
        lines << market_line(ledger_account, currency_ledger, rest, currency, on, memo: memo) unless rest.zero?
        lines
      end
    end
  end
end
