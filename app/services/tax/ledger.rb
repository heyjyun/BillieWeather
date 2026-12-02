module Tax
  # Reads the person's financial ledger for one tax year through the Tax lens (Tax::TransactionMapping),
  # without copying it. Each transaction is counted at most once; only confirmed mappings count toward
  # calculations, and only transactions in the calculation currency (others are listed as excluded, never
  # converted silently). Tax payments recorded by hand (workspace payments) and payments mapped from a
  # transaction are merged so a payment linked to a transaction is never counted twice.
  class Ledger
    LIMIT = 5000
    Summary = Data.define(:currency, :totals, :counts, :rows, :payments, :excluded_currency, :truncated) do
      def confirmed?(key) = counts.fetch("confirmed_#{key}", 0).positive?

      def total(key) = totals.fetch(key.to_s, Money.zero)
    end

    def initialize(user, workspace, subject_id:, tax_year:, currency: nil)
      @user = user
      @workspace = workspace
      @subject_id = subject_id
      @tax_year = tax_year.to_i
      @currency = currency
    end

    def transactions
      @transactions ||= @user.finance_transactions.included
        .where(booked_on: Date.new(@tax_year, 1, 1)..Date.new(@tax_year, 12, 31))
        .includes(:statement, :bank_account).order(booked_on: :desc, id: :desc).limit(LIMIT + 1).to_a
    end

    def summary
      learned = TransactionMapping.learned_rules(@workspace)
      totals = Hash.new { |hash, key| hash[key] = Money.zero }
      counts = Hash.new(0)
      rows = []
      excluded_currency = 0
      list = transactions.first(LIMIT)
      list.each do |entry|
        mapping = TransactionMapping.effective(@workspace, entry, learned: learned)
        next if mapping["subject_id"] && mapping["subject_id"] != @subject_id
        currency = entry.denominated_currency.presence || @currency
        rows << [entry, mapping]
        counts[mapping["review_status"]] += 1
        next unless mapping["review_status"] == "confirmed"
        if @currency && currency && currency != @currency
          excluded_currency += 1
          next
        end
        amount = entry.amount.abs
        tax_class = mapping["tax_class"]
        counts["confirmed_#{tax_class}"] += 1
        if TransactionMapping.treatment(tax_class).in?(%w[deduction])
          totals[tax_class] += amount * BigDecimal(mapping["business_pct"].to_i) / 100
        else
          totals[tax_class] += amount
        end
      end
      Summary.new(currency: @currency, totals: totals.transform_values { |value| Money.cents(value) }, counts: counts, rows: rows,
        payments: payments(list), excluded_currency: excluded_currency, truncated: transactions.length > LIMIT)
    end

    # Manual payments plus confirmed tax_payment transactions not already linked to a manual payment.
    def payments(list = transactions.first(LIMIT))
      manual = @workspace.payments.select { |row| row["subject_id"] == @subject_id && row["tax_year"].to_i == @tax_year }
      linked = manual.filter_map { |row| row["transaction_id"]&.to_s }
      mapped = list.filter_map do |entry|
        mapping = @workspace.mappings[entry.id.to_s]
        next unless mapping && mapping["tax_class"] == "tax_payment" && mapping["review_status"] == "confirmed"
        next if linked.include?(entry.id.to_s)
        next if mapping["fingerprint"] != TransactionMapping.fingerprint(entry)
        {"id" => "txn-#{entry.id}", "kind" => "estimated", "amount" => Money.to_s(entry.amount.abs), "currency" => entry.denominated_currency,
         "paid_on" => entry.booked_on.iso8601, "transaction_id" => entry.id, "source" => "transaction"}
      end
      manual.map { |row| row.merge("source" => row["transaction_id"] ? "linked" : "manual") } + mapped
    end
  end
end
