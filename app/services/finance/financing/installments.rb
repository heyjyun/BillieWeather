module Finance
  module Financing
    # Installment plan (buy-now-pay-later, store financing, payment plans).
    #
    # Conventions:
    # - Zero-interest plans split `amount` evenly: each installment's principal is amount / count
    #   truncated to cents; the remainder cents go on the last installment (100.00 / 3 ->
    #   33.33, 33.33, 33.34).
    # - With `annual_rate` > 0 the principal/interest split is a level-payment Amortization schedule
    #   (final payment adjusted to clear the balance).
    # - fixed_fee_per_period is added to every installment; upfront_fee is paid at origination and
    #   reduces the net proceeds used for the APR.
    # - estimated_apr: IRR of (amount - upfront_fee) against the installment totals, see Apr. It is
    #   an estimate that ignores actual day counts, and nil when it cannot be solved.
    class Installments
      Installment = Data.define(:number, :date, :principal, :interest, :fee, :total)
      Plan = Data.define(:installments, :total_principal, :total_interest, :total_fees, :upfront_fee, :total_paid,
                         :estimated_apr, :frequency)

      def self.plan(amount:, count:, frequency:, first_on:, annual_rate: 0, fixed_fee_per_period: 0, upfront_fee: 0)
        missing = Decimals.missing(amount:, count:, frequency:, first_on:)
        return Result.incomplete(missing) if missing.any?

        freq = Frequency.fetch(frequency)
        return Result.unsupported(:unknown_frequency) unless freq

        amount = Decimals.parse(amount)
        count = Integer(count)
        rate = Decimals.parse(annual_rate) || Decimals.zero
        fee = Decimals.parse(fixed_fee_per_period) || Decimals.zero
        upfront = Decimals.parse(upfront_fee) || Decimals.zero
        return Result.unsupported(:non_positive_amount) unless amount.positive?
        return Result.unsupported(:non_positive_count) unless count.positive?
        return Result.unsupported(:too_many_periods) if count > Amortization::MAX_PERIODS
        return Result.unsupported(:negative_rate) if rate.negative?
        return Result.unsupported(:negative_fee) if fee.negative? || upfront.negative?
        return Result.unsupported(:upfront_fee_exceeds_amount) if upfront >= amount

        parts = rate.zero? ? even_split(amount, count, freq, first_on) : amortized(amount, count, freq, first_on, rate)
        return parts if parts.is_a?(Result)

        installments = parts.map do |number, date, principal, interest|
          Installment.new(number:, date:, principal:, interest:, fee:, total: principal + interest + fee)
        end
        total_interest = installments.sum(Decimals.zero, &:interest)
        total_fees = installments.sum(Decimals.zero, &:fee) + upfront
        apr = Apr.estimate(net_proceeds: amount - upfront, payments: installments.map(&:total),
                           periods_per_year: freq.periods_per_year)
        Result.ok(Plan.new(installments:, total_principal: amount, total_interest:, total_fees:, upfront_fee: upfront,
                           total_paid: amount + total_interest + total_fees, estimated_apr: apr, frequency: freq.key))
      rescue Decimals::InvalidNumber, ArgumentError, TypeError
        Result.unsupported(:invalid_number)
      end

      def self.even_split(amount, count, freq, first_on)
        date = first_on.is_a?(Date) ? first_on : Date.iso8601(first_on.to_s)
        base = Decimals.div(amount, BigDecimal(count)).floor(2)
        Array.new(count) do |index|
          principal = index == count - 1 ? amount - (base * (count - 1)) : base
          [ index + 1, freq.date_for(date, index), principal, Decimals.zero ]
        end
      rescue Date::Error
        Result.unsupported(:invalid_date)
      end

      def self.amortized(amount, count, freq, first_on, rate)
        schedule = Amortization.schedule(principal: amount, annual_rate: rate, frequency: freq.key, periods: count,
                                         first_payment_on: first_on)
        return schedule unless schedule.ok?

        schedule.value.rows.map { |row| [ row.number, row.date, row.principal, row.interest ] }
      end
      private_class_method :even_split, :amortized
    end
  end
end
