module Finance
  module Amounts
    # The single implementation of the amount-resolution rules (docs/architecture/multi-currency-ledger.md §4).
    # Mirrored exactly by packages/finance-core/src/amounts.ts; both replay
    # packages/finance-core/fixtures/amount-resolution.json.
    #
    # Pure: takes plain facts, returns decimal strings. It never reads market rates and never invents a value.
    # Conversion into a display or reporting currency is `Display`'s job and uses the existing Fx::Valuation.
    module Resolver
      POSTING_STATUSES = %w[pending posted cancelled reversed].freeze
      SETTLEMENT_STATUSES = %w[not_required unsettled partially_settled settled].freeze
      RATE_SOURCES = %w[disclosed derived none].freeze

      module_function

      # facts:
      #   recorded:     {amount:, currency:}           the amount as recorded (amount may be nil = unknown)
      #   original:     {amount:, currency:} or nil    separately known economic original
      #   user_entered: true when a person typed/scanned the row (its recorded amount *is* the original)
      #   bank_posting_status:, settlement_status:
      #   allocations:  [{settled_amount:, settled_currency:, original_amount:, settlement_date:, rate:, rate_from:, rate_source:}]
      #                 confirmed allocations only
      def resolve(facts)
        f = normalize(facts)
        recorded = f[:recorded]
        original = original_of(f)
        allocations = f[:allocations]
        posting_status = f[:bank_posting_status]
        settlement_status = f[:settlement_status]
        warnings = []

        confirmed = nil
        estimated = nil
        estimate_incomplete = false

        if settlement_status == "not_required"
          if posting_status == "posted" || posting_status == "reversed"
            confirmed = money(recorded[:amount], recorded[:currency]) if recorded[:amount]
          elsif posting_status == "pending"
            estimated = money(recorded[:amount], recorded[:currency]) if recorded[:amount]
          end
        else
          currencies = allocations.map { |a| a[:settled_currency] }.uniq
          raise ArgumentError, "mixed_settlement" if currencies.size > 1
          if allocations.any?
            confirmed = money(allocations.sum { |a| a[:settled_amount] }, currencies.first)
          end
          unless settlement_status == "settled" || posting_status == "cancelled"
            basis = if original[:amount]
              original
            else
              (recorded[:amount] ? recorded : nil)
            end
            if basis.nil?
              estimate_incomplete = true
            elsif allocations.empty?
              estimated = money(basis[:amount], basis[:currency])
            elsif allocations.all? { |a| a[:original_amount] }
              remaining = basis[:amount] - allocations.sum { |a| a[:original_amount] }
              estimated = money(remaining, basis[:currency]) unless remaining.zero?
            else
              estimate_incomplete = true
              warnings << "allocation_original_unknown"
            end
          end
        end
        warnings << "original_unknown" if original[:basis] == "unknown"
        warnings << "settlement_rate_unknown" if allocations.any? && allocations.all? { |a| a[:rate].nil? } && original[:currency] && original[:currency] != confirmed&.dig(:currency)

        components = [confirmed&.merge(kind: "confirmed"), estimated&.merge(kind: "estimated")].compact
        {
          original: original.transform_values { |v| v.is_a?(Rational) ? fixed(v, original[:currency]) : v },
          recorded: recorded[:amount] ? money(recorded[:amount], recorded[:currency]).then { |m| string_money(m) } : {amount: nil, currency: recorded[:currency]},
          confirmed: confirmed && string_money(confirmed),
          estimated: estimated && string_money(estimated),
          estimate_incomplete: estimate_incomplete,
          posting: confirmed && string_money(confirmed),
          display_basis: components.map { |c| string_money(c).merge(kind: c[:kind]) },
          estimated_display: estimated.present? || estimate_incomplete,
          effective_rate: effective_rate(allocations, original),
          bank_posting_status: posting_status,
          settlement_status: settlement_status,
          warnings: warnings.uniq
        }
      end

      # Rate the institution applied: disclosed by the bank, or derived (settled ÷ original) only when every
      # allocation knows both sides and the same pair applies. Never a market rate.
      def effective_rate(allocations, original)
        return nil if allocations.empty?
        disclosed = allocations.select { |a| a[:rate_source] == "disclosed" && a[:rate] }
        if disclosed.any?
          first = disclosed.first
          return {rate: rate_text(first[:rate]), from: first[:rate_from], to: first[:settled_currency], source: "disclosed"}
        end
        derived = allocations.select { |a| a[:rate_source] == "derived" && a[:rate] }
        if derived.size == allocations.size
          settled = allocations.sum { |a| a[:settled_amount] }
          origin = allocations.sum { |a| a[:original_amount] || 0 }
          return nil if origin.zero? || allocations.any? { |a| a[:original_amount].nil? }
          return {rate: rate_text(settled / origin), from: original[:currency], to: allocations.first[:settled_currency], source: "derived"}
        end
        nil
      end

      # Derive the rate for one allocation, or nil. Requires both amounts, same sign, different currencies and
      # no separately identified fee (a fee would make the ratio a mix of conversion and charge).
      def derive_rate(settled_amount:, original_amount:, settled_currency:, original_currency:, fee_amount: nil)
        return nil if settled_amount.nil? || original_amount.nil? || original_currency.nil?
        return nil if settled_currency == original_currency
        return nil if fee_amount && decimal(fee_amount) != 0
        s, o = decimal(settled_amount), decimal(original_amount)
        return nil if o.zero? || (s.positive? != o.positive?)
        s / o
      end

      def rate_text(rate) = Fx::Registry.fixed(rate, 12).sub(/\.?0+\z/, "")

      def original_of(f)
        o = f[:original]
        if o && o[:currency]
          {amount: o[:amount], currency: o[:currency], basis: o[:amount] ? "original" : "unknown"}
        elsif f[:user_entered] && f[:recorded][:amount]
          {amount: f[:recorded][:amount], currency: f[:recorded][:currency], basis: "recorded"}
        else
          {amount: nil, currency: nil, basis: "unknown"}
        end
      end

      def normalize(facts)
        facts = deep_symbolize(facts)
        posting = facts.fetch(:bank_posting_status, "posted").to_s
        settlement = facts.fetch(:settlement_status, "not_required").to_s
        raise ArgumentError, "invalid_status" unless POSTING_STATUSES.include?(posting) && SETTLEMENT_STATUSES.include?(settlement)
        rec = facts.fetch(:recorded)
        orig = facts[:original]
        {
          recorded: {amount: rec[:amount].nil? ? nil : decimal(rec[:amount]), currency: rec[:currency]},
          original: orig && {amount: orig[:amount].nil? ? nil : decimal(orig[:amount]), currency: orig[:currency]},
          user_entered: facts[:user_entered] == true,
          bank_posting_status: posting,
          settlement_status: settlement,
          allocations: Array(facts[:allocations]).map do |a|
            source = (a[:rate_source] || "none").to_s
            raise ArgumentError, "invalid_rate_source" unless RATE_SOURCES.include?(source)
            {settled_amount: decimal(a.fetch(:settled_amount)), settled_currency: a.fetch(:settled_currency),
             original_amount: a[:original_amount].nil? ? nil : decimal(a[:original_amount]),
             settlement_date: a[:settlement_date], rate: a[:rate].nil? ? nil : decimal(a[:rate]),
             rate_from: a[:rate_from], rate_source: source}
          end
        }
      end

      def money(amount, currency) = {amount: amount, currency: currency}

      def string_money(m) = {amount: fixed(m[:amount], m[:currency]), currency: m[:currency]}

      # Native precision of the currency (ISO 4217 minor units), half-even. Unknown codes keep 4 places.
      def fixed(value, currency)
        Fx::Registry.fixed(value, [Fx::Registry::UNITS.fetch(currency, 4), 4].min)
      end

      def decimal(value)
        value = value.to_s("F") if value.is_a?(BigDecimal)
        Fx::Registry.decimal(value)
      end

      def deep_symbolize(value)
        case value
        when Hash then value.to_h { |k, v| [k.to_sym, deep_symbolize(v)] }
        when Array then value.map { |v| deep_symbolize(v) }
        else value
        end
      end
    end
  end
end
