module Finance
  module Accounting
    # Accounting reports read journal lines only: functional amounts were fixed at posting time, so new market
    # rates, display-currency changes or settlement edits never alter a report for a past date. Reversed entries
    # stay in the history together with their reversal (they net to zero). Amounts are decimal strings.
    module Reports
      module_function

      # Every ledger account with lines recognized on or before `as_of`: debit and credit totals and the balance
      # (debit positive), plus the native balance per currency.
      def trial_balance(book, as_of:)
        places = units(book.base_currency)
        rows = lines(book).where(finance_journal_entries: {recognition_date: ..as_of})
          .group(:ledger_account_id, :native_currency)
          .pluck(:ledger_account_id, :native_currency,
            Arel.sql("SUM(CASE WHEN functional_amount > 0 THEN functional_amount ELSE 0 END)"),
            Arel.sql("SUM(CASE WHEN functional_amount < 0 THEN -functional_amount ELSE 0 END)"),
            Arel.sql("SUM(native_amount)"))
        accounts = LedgerAccount.where(book_id: book.id, id: rows.map(&:first).uniq).index_by(&:id)
        result = rows.group_by(&:first).map do |id, parts|
          account = accounts.fetch(id)
          debit = parts.sum(0.to_d) { |p| p[2] }
          credit = parts.sum(0.to_d) { |p| p[3] }
          {ledger_account_id: id, code: account.code, name: account.name, account_class: account.account_class,
           debit: fixed(debit, places), credit: fixed(credit, places), balance: fixed(debit - credit, places),
           native: parts.reject { |p| p[4].zero? }.sort_by { |p| p[1] }.to_h { |p| [p[1], fixed(p[4], units(p[1]))] }}
        end.sort_by { |r| r[:code] }
        debit = result.sum(0.to_d) { |r| BigDecimal(r[:debit]) }
        credit = result.sum(0.to_d) { |r| BigDecimal(r[:credit]) }
        {currency: book.base_currency, as_of: as_of.iso8601, rows: result,
         totals: {debit: fixed(debit, places), credit: fixed(credit, places)}, balanced: debit == credit}
      end

      # Lines of one ledger account recognized in [from, to], in order, with the opening and running balance.
      def general_ledger(book, ledger_account, from:, to:)
        raise ArgumentError, "wrong_book" unless ledger_account.book_id == book.id
        places = units(book.base_currency)
        scope = lines(book).where(ledger_account_id: ledger_account.id)
        opening = scope.where(finance_journal_entries: {recognition_date: ...from}).sum(:functional_amount).to_d
        running = opening
        entries = scope.where(finance_journal_entries: {recognition_date: from..to})
          .order("finance_journal_entries.recognition_date", "finance_journal_entries.id", :id)
          .pluck("finance_journal_entries.recognition_date", "finance_journal_entries.uuid", "finance_journal_entries.entry_type",
            "finance_journal_entries.source_key", "finance_journal_entries.status", :functional_amount, :native_amount, :native_currency,
            :accounting_exchange_rate, :exchange_rate_reference, Arel.sql("COALESCE(finance_journal_lines.memo, finance_journal_entries.memo)"))
          .map do |on, uuid, type, key, status, amount, native, currency, rate, reference, memo|
            running += amount
            {date: on.iso8601, entry: uuid, entry_type: type, source_key: key, status: status,
             debit: (fixed(amount, places) if amount.positive?), credit: (fixed(-amount, places) if amount.negative?),
             native_amount: fixed(native, units(currency)), native_currency: currency, rate: rate&.to_s("F"),
             rate_reference: reference, memo: memo, balance: fixed(running, places)}
          end
        account = {id: ledger_account.id, code: ledger_account.code, name: ledger_account.name, account_class: ledger_account.account_class}
        {currency: book.base_currency, ledger_account: account,
         from: from.iso8601, to: to.iso8601, opening_balance: fixed(opening, places), closing_balance: fixed(running, places), lines: entries}
      end

      def lines(book)
        JournalLine.joins(:journal_entry).where(user_id: book.user_id, finance_journal_entries: {book_id: book.id})
      end

      def units(currency) = [Fx::Registry::UNITS.fetch(currency, 4), 4].min

      def fixed(value, places) = Fx::Registry.fixed(value.to_d.to_r, places)
    end
  end
end
