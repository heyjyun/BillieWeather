module Finance
  module Fx
    class Valuation
      # Date is the valuation day, including for offline and historical consumers.
      def initialize(snapshot:, on:)
        @snapshot, @on = snapshot, Date.iso8601(on.to_s)
      end

      def convert(amount:, from:, to:, settlement: nil, confirmed: nil)
        result, exact = calculate(amount, from, to, settlement, confirmed)
        result.merge(converted_amount: exact && Registry.fixed(exact, Registry::UNITS.fetch(to)))
      end

      # Amounts are ledger-signed. Each component of a multi-balance account is a row.
      # Aggregate exact values first, then round at the reporting boundary.
      def position(holdings:, to:)
        raise ArgumentError, "unsupported_currency" unless Registry::UNITS.key?(to)
        assets = liabilities = 0.to_r
        exposure = Hash.new(0.to_r)
        rows = holdings.map do |h|
          result, exact = calculate(h[:amount], h[:currency], to)
          if exact
            exposure[h[:currency]] += exact
            if h.fetch(:liability)
              liabilities -= exact
            else
              assets += exact
            end
          end
          result.merge(account: h.fetch(:account), liability: h.fetch(:liability),
            converted_amount: exact && Registry.fixed(exact, Registry::UNITS.fetch(to)))
        end
        missing = rows.count { |r| r[:converted_amount].nil? }
        rounded = ->(n) { Registry.fixed(n, Registry::UNITS.fetch(to)) }
        totals = {assets: rounded.call(assets), liabilities: rounded.call(liabilities), net_worth: rounded.call(assets - liabilities)}
        {currency: to, complete: missing.zero?, missing: missing, totals: (totals if missing.zero?), known_totals: totals,
         exposure: exposure.transform_values(&rounded), rows: rows, snapshot_id: @snapshot&.id}
      end

      # Opening balance revalued at closing rates. All quantity changes use closing rates.
      def self.change(opening:, closing:, currency:, to:, opening_valuation:, closing_valuation:)
        start, mid, finish = [[opening_valuation, opening], [closing_valuation, opening], [closing_valuation, closing]].map do |valuation, amount|
          valuation.convert(amount: amount, from: currency, to: to)
        end
        evidence = [start, mid, finish]
        return {complete: false, evidence: evidence} if evidence.any? { |r| r[:converted_amount].nil? }
        first, revalued, last = evidence.map { |r| Registry.decimal(r[:converted_amount]) }
        rounded = ->(n) { Registry.fixed(n, Registry::UNITS.fetch(to)) }
        {complete: true, currency: to, fx_change: rounded.call(revalued - first),
         balance_change: rounded.call(last - revalued), total_change: rounded.call(last - first), evidence: evidence}
      end

      private

      # A transaction-specific quote is directed, dated and attributed. Only use it for its own pair.
      def calculate(amount, from, to, settlement = nil, confirmed = nil)
        result = {original_currency: from, original_amount: (amount.is_a?(BigDecimal) ? amount.to_s("F") : amount&.to_s),
                  converted_currency: to, valuation_on: @on.iso8601, warnings: []}
        fail_with = ->(reason) { [result.merge(warnings: [reason]), nil] }
        return fail_with.call("missing_amount") if amount.nil?
        return fail_with.call("unsupported_currency") unless Registry::UNITS.key?(from) && Registry::UNITS.key?(to)
        quantity = Registry.decimal(amount)
        if from == to
          return [result.merge(rate: "1", rate_type: "identity", freshness: "not_applicable"), quantity]
        end
        {settlement: settlement, confirmed: confirmed}.each do |kind, quote|
          next unless quote && quote[:from] == from && Registry::UNITS.key?(quote[:to])
          next if quote[:to] != to && !(@snapshot&.rates&.key?(quote[:to]) && @snapshot.rates.key?(to))
          return fail_with.call("invalid_transaction_rate") unless quote[:on].to_s == @on.iso8601 && !quote[:source].to_s.strip.empty?
          begin
            rate = Registry.decimal(quote[:rate])
          rescue ArgumentError
            return fail_with.call("invalid_transaction_rate")
          end
          return fail_with.call("invalid_transaction_rate") unless rate.positive?
          if quote[:to] != to
            reference, multiplier = calculate("1", quote[:to], to)
            return fail_with.call("missing_rate") unless multiplier
            combined = rate * multiplier
            return [result.merge(reference.except(:original_amount, :original_currency), rate: Registry.fixed(combined, 20),
              rate_type: "#{kind}_and_reference", transaction_rate: quote.slice(:from, :to, :rate, :source, :on),
              reference_leg: reference), quantity * combined]
          end
          return [result.merge(rate: quote[:rate].to_s, rate_type: kind.to_s, effective_on: @on.iso8601, provider: quote[:source], freshness: "transaction"), quantity * rate]
        end
        sheet = @snapshot
        return fail_with.call("missing_rate") unless sheet && sheet.effective_on <= @on && sheet.rates[from] && sheet.rates[to]
        legs = [from, to].reject { |c| c == sheet.base }
        observed = legs.filter_map { |c| sheet.observed_on[c] }.min
        effective = sheet.quote_dates ? legs.map { |c| sheet.quote_dates.fetch(c) }.min : sheet.effective_on.iso8601
        day = Date.iso8601([effective, observed].compact.min)
        warnings = []
        warnings << "prior_reference_date" if effective < @on.iso8601
        warnings << "observation_carried_forward" if observed && observed < sheet.effective_on.iso8601
        warnings << "observation_date_unavailable" if sheet.quote_dates && legs.any? { |c| !sheet.observed_on[c] }
        warnings << "legacy_observation_metadata" if sheet.provider == "Frankfurter" && !sheet.quote_dates
        warnings << "stale_reference" if @on - day > 3
        rate = Registry.decimal(sheet.rates.fetch(to)) / Registry.decimal(sheet.rates.fetch(from))
        [result.merge(rate: Registry.fixed(rate, 20), source_leg: sheet.rates[from], target_leg: sheet.rates[to],
          snapshot_id: sheet.id, effective_on: effective, snapshot_effective_on: sheet.effective_on.iso8601, observed_on: observed, fetched_at: sheet.fetched_at.iso8601,
          published_at: sheet.published_at&.iso8601, provider: sheet.provider, rate_type: "daily_reference",
          freshness: warnings.include?("stale_reference") ? "stale" : "reference", warnings: warnings), quantity * rate]
      end
    end
  end
end
