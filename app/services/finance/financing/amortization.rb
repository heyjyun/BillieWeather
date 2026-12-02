module Finance
  module Financing
    # Fixed-rate amortization schedule.
    #
    # Conventions:
    # - Interest each period = balance * periodic rate, rounded half-up to cents (Frequency for the
    #   periodic rate and dates; row 1 is dated `first_payment_on`).
    # - `payment` in a row is the scheduled payment (interest + scheduled principal). Extra principal
    #   and fees are separate columns and never change the scheduled payment.
    # - Either `periods` or `payment` is required. With only `periods` the level payment is computed
    #   (Payment.level over periods - interest_only_periods, net of the balloon) and rounded to cents.
    #   With `payment` it is used as given; `periods`, when also given, caps the term and the final
    #   period sweeps whatever principal remains (an implied balloon). Without `periods` the schedule
    #   runs until paid off, capped at MAX_PERIODS (otherwise :unsupported :exceeds_max_periods).
    # - The final payment is adjusted so the ending principal is exactly 0.00; balances never go
    #   negative (extra principal is trimmed to the remaining balance).
    # - A given payment smaller than the first amortizing period's interest -> :negative_amortization.
    # - Interest-only periods come first; their payment is the interest only.
    # - Balloon: due with the final period (requires `periods`), shown inside the final row's payment.
    # - fees: [{ amount:, period: nil }] -- period nil = every period, 0 = upfront at origination
    #   (only in totals), n = with payment n. Fees for periods after payoff are not charged.
    # - extra_recurring is added every period. extra_one_time keys are a Date (applied with the first
    #   payment dated on/after it) or an Integer payment number. Amounts that fall after payoff are
    #   reported in `unapplied_extra`, not applied.
    # - prepayment_penalty_percent: penalty = percent/100 * total extra principal (rounded to cents).
    # - total_paid = scheduled payments + extra principal + fees (incl. upfront) + prepayment penalty.
    class Amortization
      MAX_PERIODS = 1200

      Row = Data.define(:number, :date, :beginning_principal, :payment, :interest, :principal,
                        :extra_principal, :fee, :ending_principal)
      Totals = Data.define(:total_interest, :total_principal, :total_extra_principal, :total_fees,
                           :upfront_fees, :prepayment_penalty, :total_paid, :payoff_date, :periods_used)
      Schedule = Data.define(:rows, :totals, :scheduled_payment, :periodic_rate, :frequency, :unapplied_extra)

      def self.schedule(principal:, annual_rate:, frequency:, first_payment_on:, periods: nil, payment: nil,
                        interest_only_periods: 0, balloon: 0, fees: [], extra_recurring: 0, extra_one_time: {},
                        prepayment_penalty_percent: nil)
        new(principal:, annual_rate:, frequency:, first_payment_on:, periods:, payment:, interest_only_periods:,
            balloon:, fees:, extra_recurring:, extra_one_time:, prepayment_penalty_percent:).call
      end

      def initialize(**inputs)
        @inputs = inputs
      end

      def call
        missing = Decimals.missing(@inputs.slice(:principal, :annual_rate, :frequency, :first_payment_on))
        missing << :periods_or_payment if @inputs[:periods].nil? && @inputs[:payment].nil?
        return Result.incomplete(missing) if missing.any?

        problem = parse_inputs
        return Result.unsupported(problem) if problem

        build
      rescue Decimals::InvalidNumber, ArgumentError, TypeError
        Result.unsupported(:invalid_number)
      end

      private

      def parse_inputs
        @frequency = Frequency.fetch(@inputs[:frequency])
        return :unknown_frequency unless @frequency

        @first_on = parse_date(@inputs[:first_payment_on])
        return :invalid_date unless @first_on

        @principal = Decimals.parse(@inputs[:principal])
        @annual_rate = Decimals.parse(@inputs[:annual_rate])
        @periods = @inputs[:periods].nil? ? nil : Integer(@inputs[:periods])
        @given_payment = Decimals.parse(@inputs[:payment])
        @interest_only = Integer(@inputs[:interest_only_periods] || 0)
        @balloon = Decimals.parse(@inputs[:balloon]) || Decimals.zero
        @extra_recurring = Decimals.parse(@inputs[:extra_recurring]) || Decimals.zero
        @penalty_percent = Decimals.parse(@inputs[:prepayment_penalty_percent])

        return :non_positive_principal unless @principal.positive?
        return :negative_rate if @annual_rate.negative?
        return :non_positive_periods if @periods && !@periods.positive?
        return :too_many_periods if @periods && @periods > MAX_PERIODS
        return :non_positive_payment if @given_payment && !@given_payment.positive?
        return :invalid_interest_only_periods if @interest_only.negative?
        return :interest_only_exceeds_term if @periods && @interest_only >= @periods
        return :invalid_balloon if @balloon.negative? || @balloon > @principal
        return :balloon_requires_periods if @balloon.positive? && @periods.nil?
        return :negative_extra_payment if @extra_recurring.negative?
        return :negative_penalty if @penalty_percent&.negative?

        parse_fees || parse_one_time
      end

      def parse_date(value)
        return value if value.is_a?(Date)
        Date.iso8601(value.to_s)
      rescue Date::Error
        nil
      end

      def parse_fees
        @recurring_fee = Decimals.zero
        @upfront_fee = Decimals.zero
        @period_fees = Hash.new(Decimals.zero)
        Array(@inputs[:fees]).each do |fee|
          amount = Decimals.parse(fee[:amount])
          return :invalid_fee if amount.nil? || amount.negative?
          period = fee[:period]
          if period.nil?
            @recurring_fee += amount
          elsif Integer(period).zero?
            @upfront_fee += amount
          elsif Integer(period).positive?
            @period_fees[Integer(period)] += amount
          else
            return :invalid_fee
          end
        end
        nil
      end

      def parse_one_time
        @one_time = []
        (@inputs[:extra_one_time] || {}).each do |key, value|
          amount = Decimals.parse(value)
          return :negative_extra_payment if amount.nil? || amount.negative?
          target = key.is_a?(Integer) ? key : parse_date(key)
          return :invalid_date unless target
          return :invalid_extra_payment_period if target.is_a?(Integer) && !target.positive?
          @one_time << { target: target, amount: amount, applied: false }
        end
        nil
      end

      def build
        @periodic = @frequency.periodic_rate(@annual_rate)
        scheduled = scheduled_payment
        if @given_payment && @given_payment < Decimals.cents(@principal * @periodic)
          return Result.unsupported(:negative_amortization)
        end

        balance = @principal
        rows = []
        cap = @periods || MAX_PERIODS
        (1..cap).each do |number|
          break if balance.zero?

          date = @frequency.date_for(@first_on, number - 1)
          interest = Decimals.cents(balance * @periodic)
          principal_part = number <= @interest_only ? Decimals.zero : scheduled - interest
          return Result.unsupported(:negative_amortization) if principal_part.negative?

          principal_part = balance if principal_part >= balance || number == @periods
          extra = [ @extra_recurring + one_time_due(number, date), balance - principal_part ].min
          ending = balance - principal_part - extra
          rows << Row.new(number: number, date: date, beginning_principal: balance, payment: interest + principal_part,
                          interest: interest, principal: principal_part, extra_principal: extra,
                          fee: @recurring_fee + @period_fees[number], ending_principal: ending)
          balance = ending
        end
        return Result.unsupported(:exceeds_max_periods) unless balance.zero?

        unapplied = @one_time.reject { |item| item[:applied] }.sum(Decimals.zero) { |item| item[:amount] }
        Result.ok(Schedule.new(rows: rows, totals: totals(rows), scheduled_payment: scheduled, periodic_rate: @periodic,
                               frequency: @frequency.key, unapplied_extra: unapplied))
      end

      def scheduled_payment
        return @given_payment if @given_payment

        Decimals.cents(Payment.exact_payment(@principal, @periodic, @periods - @interest_only, @balloon))
      end

      def one_time_due(number, date)
        @one_time.sum(Decimals.zero) do |item|
          next Decimals.zero if item[:applied]
          due = item[:target].is_a?(Integer) ? item[:target] == number : item[:target] <= date
          next Decimals.zero unless due
          item[:applied] = true
          item[:amount]
        end
      end

      def totals(rows)
        sum = ->(field) { rows.sum(Decimals.zero, &field) }
        extra = sum.(:extra_principal)
        fees = sum.(:fee) + @upfront_fee
        penalty = @penalty_percent && Decimals.cents(extra * @penalty_percent / 100)
        Totals.new(total_interest: sum.(:interest), total_principal: sum.(:principal), total_extra_principal: extra,
                   total_fees: fees, upfront_fees: @upfront_fee, prepayment_penalty: penalty,
                   total_paid: sum.(:payment) + extra + fees + (penalty || Decimals.zero),
                   payoff_date: rows.last&.date, periods_used: rows.size)
      end
    end
  end
end
