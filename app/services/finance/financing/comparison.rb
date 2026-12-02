module Finance
  module Financing
    # Side-by-side loan offers.
    #
    # Each offer: { name:, principal:, annual_rate:, periods:, frequency:, upfront_fees: 0, periodic_fee: 0 }.
    #
    # Conventions:
    # - Each offer is a level-payment Amortization schedule; dates are irrelevant to the totals, so
    #   `first_payment_on` defaults to today and is only used for the payoff date.
    # - total_fees = upfront_fees + periodic_fee * periods; total_cost = total_interest + total_fees
    #   (the cost of credit, excluding the principal itself); total_paid = principal + total_cost.
    # - estimated_apr: IRR of (principal - upfront_fees) against (payment + periodic_fee), see Apr.
    # - An offer that is incomplete/unsupported keeps its status and is left out of the ranking.
    # - ranking: indices into `offers` (input order) sorted by total_cost ascending (ties keep input
    #   order); lowest_total_cost_index is ranking.first. When principals differ, the ranking compares
    #   different amounts of money and `principals_differ` is true.
    class Comparison
      Offer = Data.define(:index, :name, :status, :missing, :reason, :payment, :total_interest, :total_fees,
                          :total_cost, :total_paid, :estimated_apr, :periods_used, :payoff_date)
      Summary = Data.define(:offers, :ranking, :lowest_total_cost_index, :principals_differ)

      def self.compare(offers:, first_payment_on: Date.current)
        return Result.incomplete([ :offers ]) if offers.blank?

        evaluated = offers.each_with_index.map { |offer, index| evaluate(offer.to_h, index, first_payment_on) }
        ranked = evaluated.select { |offer| offer.status == :ok }.sort_by { |offer| [ offer.total_cost, offer.index ] }.map(&:index)
        principals = offers.filter_map { |offer| Decimals.parse(offer.to_h[:principal]) rescue nil }.uniq
        Result.ok(Summary.new(offers: evaluated, ranking: ranked, lowest_total_cost_index: ranked.first,
                              principals_differ: principals.size > 1))
      end

      def self.evaluate(offer, index, first_payment_on)
        blank = { payment: nil, total_interest: nil, total_fees: nil, total_cost: nil, total_paid: nil,
                  estimated_apr: nil, periods_used: nil, payoff_date: nil }
        upfront = Decimals.parse(offer[:upfront_fees]) || Decimals.zero
        periodic_fee = Decimals.parse(offer[:periodic_fee]) || Decimals.zero
        if upfront.negative? || periodic_fee.negative?
          return Offer.new(index:, name: offer[:name], status: :unsupported, missing: [], reason: :negative_fee, **blank)
        end

        schedule = Amortization.schedule(principal: offer[:principal], annual_rate: offer[:annual_rate],
                                         periods: offer[:periods], frequency: offer[:frequency],
                                         first_payment_on: first_payment_on,
                                         fees: [ { amount: periodic_fee }, { amount: upfront, period: 0 } ])
        unless schedule.ok?
          missing = schedule.missing.map { |key| key == :periods_or_payment ? :periods : key }
          return Offer.new(index:, name: offer[:name], status: schedule.status, missing:, reason: schedule.reason, **blank)
        end

        value = schedule.value
        totals = value.totals
        principal = Decimals.parse(offer[:principal])
        payments = value.rows.map { |row| row.payment + row.fee }
        apr = Apr.estimate(net_proceeds: principal - upfront, payments:,
                           periods_per_year: Frequency.fetch(value.frequency).periods_per_year)
        Offer.new(index:, name: offer[:name], status: :ok, missing: [], reason: nil, payment: value.scheduled_payment,
                  total_interest: totals.total_interest, total_fees: totals.total_fees,
                  total_cost: totals.total_interest + totals.total_fees,
                  total_paid: totals.total_paid, estimated_apr: apr, periods_used: totals.periods_used,
                  payoff_date: totals.payoff_date)
      rescue Decimals::InvalidNumber, ArgumentError, TypeError
        Offer.new(index:, name: offer[:name], status: :unsupported, missing: [], reason: :invalid_number, **blank)
      end
      private_class_method :evaluate
    end
  end
end
