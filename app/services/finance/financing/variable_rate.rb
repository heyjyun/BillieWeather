module Finance
  module Financing
    # Variable-rate schedule over a user-provided rate path.
    #
    # rate_path: [{ from_period:, annual_rate: }, ...] -- the rate applies from that payment number
    # until the next entry. The path must start at period 1, have unique from_period values within 1..periods
    # and no negative rates. The engine never guesses future rates: no path ->
    # :unsupported :future_rates_unknown.
    #
    # Conventions: at period 1 and at every rate change the payment is re-amortized as the level
    # payment (rounded to cents) of the current balance over the remaining periods. Interest is
    # rounded per period like Amortization; the final payment clears the balance exactly.
    class VariableRate
      Row = Data.define(:number, :date, :annual_rate, :beginning_principal, :payment, :interest, :principal,
                        :ending_principal)
      Segment = Data.define(:from_period, :annual_rate, :payment)
      Totals = Data.define(:total_interest, :total_paid, :payoff_date, :periods_used)
      Schedule = Data.define(:rows, :segments, :totals, :frequency)

      def self.schedule(principal:, periods:, frequency:, first_payment_on:, rate_path:)
        missing = Decimals.missing(principal:, periods:, frequency:, first_payment_on:)
        return Result.incomplete(missing) if missing.any?
        return Result.unsupported(:future_rates_unknown) if rate_path.blank?

        freq = Frequency.fetch(frequency)
        return Result.unsupported(:unknown_frequency) unless freq
        return Result.unsupported(:invalid_date) unless first_payment_on.is_a?(Date)

        principal = Decimals.parse(principal)
        periods = Integer(periods)
        return Result.unsupported(:non_positive_principal) unless principal.positive?
        return Result.unsupported(:non_positive_periods) unless periods.positive?
        return Result.unsupported(:too_many_periods) if periods > Amortization::MAX_PERIODS

        path = rate_path.map { |step| [ Integer(step[:from_period]), Decimals.parse(step[:annual_rate]) ] }.sort_by(&:first)
        return Result.unsupported(:invalid_rate_path) if path.first.first != 1 || path.map(&:first).uniq.size != path.size
        return Result.unsupported(:invalid_rate_path) if path.any? { |(from, rate)| from > periods || rate.nil? || rate.negative? }

        build(principal, periods, freq, first_payment_on, path.to_h)
      rescue Decimals::InvalidNumber, ArgumentError, TypeError
        Result.unsupported(:invalid_number)
      end

      def self.build(principal, periods, freq, first_on, changes)
        balance = principal
        rows = []
        segments = []
        rate = periodic = payment = nil
        (1..periods).each do |number|
          if changes.key?(number)
            rate = changes[number]
            periodic = freq.periodic_rate(rate)
            payment = Decimals.cents(Payment.exact_payment(balance, periodic, periods - number + 1))
            segments << Segment.new(from_period: number, annual_rate: rate, payment:)
          end
          interest = Decimals.cents(balance * periodic)
          principal_part = number == periods ? balance : [ payment - interest, balance ].min
          return Result.unsupported(:negative_amortization) if principal_part.negative?

          ending = balance - principal_part
          rows << Row.new(number:, date: freq.date_for(first_on, number - 1), annual_rate: rate,
                          beginning_principal: balance, payment: interest + principal_part, interest:,
                          principal: principal_part, ending_principal: ending)
          balance = ending
          break if balance.zero?
        end
        total_interest = rows.sum(Decimals.zero, &:interest)
        Result.ok(Schedule.new(rows:, segments:, frequency: freq.key,
                               totals: Totals.new(total_interest:, total_paid: rows.sum(Decimals.zero, &:payment),
                                                  payoff_date: rows.last.date, periods_used: rows.size)))
      end
      private_class_method :build
    end
  end
end
