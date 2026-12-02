module Finance
  module Financing
    # Level (annuity) payment.
    #
    #   payment = (P - B / (1+r)^n) * r / (1 - (1+r)^-n)     r = periodic rate, B = balloon
    #   zero rate: payment = (P - B) / n
    #
    # The exact payment is kept in `exact_payment`; `payment` is rounded half-up to cents. Schedules
    # absorb the rounding difference in their final payment.
    class Payment
      Level = Data.define(:payment, :exact_payment, :periodic_rate, :periods, :frequency, :balloon)

      def self.level(principal:, annual_rate:, periods:, frequency:, balloon: 0)
        missing = Decimals.missing(principal: principal, annual_rate: annual_rate, periods: periods, frequency: frequency)
        return Result.incomplete(missing) if missing.any?

        freq = Frequency.fetch(frequency)
        return Result.unsupported(:unknown_frequency) unless freq

        principal = Decimals.parse(principal)
        rate = Decimals.parse(annual_rate)
        balloon = Decimals.parse(balloon) || Decimals.zero
        periods = Integer(periods)
        return Result.unsupported(:non_positive_principal) unless principal.positive?
        return Result.unsupported(:negative_rate) if rate.negative?
        return Result.unsupported(:non_positive_periods) unless periods.positive?
        return Result.unsupported(:invalid_balloon) if balloon.negative? || balloon > principal

        periodic = freq.periodic_rate(rate)
        exact = exact_payment(principal, periodic, periods, balloon)
        Result.ok(Level.new(payment: Decimals.cents(exact), exact_payment: exact, periodic_rate: periodic,
                            periods: periods, frequency: freq.key, balloon: balloon))
      rescue Decimals::InvalidNumber, ArgumentError, TypeError
        Result.unsupported(:invalid_number)
      end

      # Unrounded payment; inputs already BigDecimal / Integer and validated.
      def self.exact_payment(principal, periodic_rate, periods, balloon = Decimals.zero)
        return Decimals.div(principal - balloon, BigDecimal(periods)) if periodic_rate.zero?

        growth = (1 + periodic_rate).power(periods, Decimals::PRECISION)
        present_balloon = Decimals.div(balloon, growth)
        annuity_factor = 1 - Decimals.div(BigDecimal(1), growth)
        Decimals.div((principal - present_balloon) * periodic_rate, annuity_factor)
      end
    end
  end
end
