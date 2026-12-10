require "prophet"
require "digest"

module Finance
  # Forecasts daily income and spending for ONE user with Prophet.
  #
  # Income and spending are modelled as two separate non-negative daily series so the
  # scenario sliders (income % / spending %) can be applied independently afterwards.
  # Fitting always covers MAX_HORIZON days and is cached, so changing the horizon or
  # the scenario percentages never triggers a refit.
  #
  # Cache contract. A fit is a function of one daily series, the first and last day of the frame and the
  # model settings below, and of nothing else. Each series is cached under a digest of exactly those
  # inputs (`cache_key` is only the prefix that says whose entry it is, so data deletion can find it):
  # * any change to an amount, a day, a currency rate, an exclusion or the calendar day is a different key,
  #   whichever way it was written (update_all, import, SQL): the key is computed from the figures the
  #   model is about to read, not from row timestamps;
  # * a change that leaves a series as it was keeps that series' fit: excluding an income entry refits
  #   income only, and the Forecast page's second projection (receivable exclusions) reuses spending;
  # * the two series are fitted side by side (Stan runs in a child process), and identical requests that
  #   arrive together in one process wait for one fit instead of each starting their own.
  class ProphetProjector
    MAX_HORIZON = 90
    MIN_HISTORY_DAYS = 60 # calendar span between first and last observation
    MIN_ACTIVE_DAYS = 10 # days that actually had a transaction
    INTERVAL_WIDTH = 0.8
    # Everything that changes what a fit returns for the same series. Part of every cache key.
    MODEL_SIGNATURE = ["weekly", "monthly:30.5:3", INTERVAL_WIDTH, MAX_HORIZON, Prophet::VERSION].join("|").freeze
    CACHE_TTL = 12.hours

    Day = Struct.new(:date, :income, :income_lower, :income_upper, :expenses, :expenses_lower, :expenses_upper, keyword_init: true)

    # daily_income / daily_expenses: {Date => positive Numeric} (days without activity may be absent)
    def self.eligible?(daily_income, daily_expenses, today:)
      dates = (daily_income.keys + daily_expenses.keys).uniq
      dates.size >= MIN_ACTIVE_DAYS && (today - dates.min).to_i + 1 >= MIN_HISTORY_DAYS
    end

    # The digest of what one fit reads: the frame's first and last day, each active day with the float the
    # model is given, and the model settings. Quiet days are implied by the frame, so they are not listed.
    def self.series_digest(series, first_date:, today:)
      digest = Digest::SHA256.new
      digest << MODEL_SIGNATURE << "|" << first_date.iso8601 << "|" << today.iso8601
      series.select { |date, _| date.between?(first_date, today) }.sort_by(&:first).each do |date, value|
        amount = value.to_f
        digest << "|" << date.iso8601 << "=" << amount.to_s unless amount.zero?
      end
      digest.hexdigest
    end

    # `cache_key`: the prefix of this person's entries (an array ending in their id), or nil for no cache.
    def initialize(daily_income:, daily_expenses:, today:, cache_key: nil)
      @income = daily_income
      @expenses = daily_expenses
      @today = today
      @cache_key = cache_key
    end

    # Returns an array of MAX_HORIZON Day structs for today+1 .. today+MAX_HORIZON.
    def call
      first_date = (@income.keys + @expenses.keys).min
      income, expenses = fits([@income, @expenses], first_date)
      (0...MAX_HORIZON).map do |i|
        Day.new(date: @today + i + 1,
          income: income["yhat"][i], income_lower: income["lower"][i], income_upper: income["upper"][i],
          expenses: expenses["yhat"][i], expenses_lower: expenses["lower"][i], expenses_upper: expenses["upper"][i])
      end
    end

    private

    # One fit per series, from the cache where it is there; the missing ones are computed side by side.
    def fits(series, first_date)
      keys = series.map { |values| [*Array(@cache_key), "series", self.class.series_digest(values, first_date: first_date, today: @today)] }
      cached = @cache_key ? Rails.cache.read_multi(*keys.uniq).then { |found| keys.map { |key| valid(found[key]) } } : [nil, nil]
      pending = series.each_index.reject { |index| cached[index] }
      # The same series twice (a ledger with equal income and spending days) is one fit.
      work = pending.uniq { |index| keys[index] }.map do |index|
        compute = -> { SingleFlight.run(keys[index]) { predict(series[index], first_date).transform_keys(&:to_s) } }
        [index, (work_in_thread?(pending) && index != pending.last) ? Thread.new { Thread.current.report_on_exception = false; compute.call } : compute]
      end
      # The fit on this thread runs first, while the others run in theirs; only then are they joined. (Joining a
      # thread before starting the inline fit would run the two fits one after the other.)
      results = work.reject { |_, job| job.is_a?(Thread) }.to_h { |index, job| [index, job.call] }
      work.each { |index, job| results[index] = job.value if job.is_a?(Thread) }
      work.each do |index, _job|
        fit = results.fetch(index)
        pending.each { |other| cached[other] = fit if keys[other] == keys[index] }
        Rails.cache.write(keys[index], fit, expires_in: CACHE_TTL) if @cache_key
      end
      cached
    end

    def work_in_thread?(pending) = pending.size > 1

    # A cached fit is used only when it has the shape #call reads; anything else is fitted again.
    def valid(fit)
      fit if fit.is_a?(Hash) && %w[yhat lower upper].all? { |name| fit[name].is_a?(Array) && fit[name].size == MAX_HORIZON }
    end

    # Callers that ask for the same key while it is being computed wait for that result (or its error).
    module SingleFlight
      Flight = Struct.new(:mutex, :done, :value, :error, :finished)
      @flights = {}
      @lock = Mutex.new

      def self.run(key)
        leader = false
        flight = @lock.synchronize { @flights[key] ||= (leader = true) && Flight.new(Mutex.new, ConditionVariable.new) }
        unless leader
          flight.mutex.synchronize { flight.done.wait(flight.mutex) until flight.finished }
          raise flight.error if flight.error
          return flight.value
        end
        begin
          flight.value = yield
        rescue => error
          flight.error = error
          raise
        ensure
          @lock.synchronize { @flights.delete(key) }
          flight.mutex.synchronize do
            flight.finished = true
            flight.done.broadcast
          end
        end
      end
    end

    def predict(series, first_date)
      return {yhat: Array.new(MAX_HORIZON, 0.0), lower: Array.new(MAX_HORIZON, 0.0), upper: Array.new(MAX_HORIZON, 0.0)} if series.empty?

      # Fill quiet days with 0 so Prophet sees the true daily rhythm.
      dates = (first_date..@today).to_a
      frame = Rover::DataFrame.new({"ds" => dates, "y" => dates.map { |d| series.fetch(d, 0).to_f }})
      model = Prophet.new(
        yearly_seasonality: false, # too little history per user to learn a yearly cycle
        weekly_seasonality: true,
        daily_seasonality: false,
        interval_width: INTERVAL_WIDTH
      )
      model.add_seasonality(name: "monthly", period: 30.5, fourier_order: 3) # pay day, rent, bills
      model.fit(frame)
      forecast = model.predict(model.make_future_dataframe(periods: MAX_HORIZON, include_history: false))
      # A daily income or spending amount can't be negative.
      {
        yhat: forecast["yhat"].to_a.map { |v| [v, 0.0].max },
        lower: forecast["yhat_lower"].to_a.map { |v| [v, 0.0].max },
        upper: forecast["yhat_upper"].to_a.map { |v| [v, 0.0].max }
      }
    end
  end
end
