module Finance
  # Read model for the Forecast Performance tab (docs/architecture/cash-flow-forecast-2.md §10):
  # "how well did BillieWeather's forecasts match what actually happened". Every number here is
  # computed from persisted Finance::ForecastOutcome rows — nothing is fabricated or interpolated.
  # Only "verified" outcomes (the full horizon has elapsed with usable transaction coverage) ever
  # enter these statistics, so an immature forecast never pollutes a completed one's accuracy figures.
  module ForecastPerformance
    HORIZONS = [30, 60, 90].freeze
    # A balance this small or smaller makes a percentage error meaningless (dividing by near-zero);
    # such rows are excluded from the percentage figure only, not from the absolute-error figures.
    BALANCE_EPSILON = BigDecimal("1.00")

    module_function

    def summarize(user)
      {
        verified_count: ForecastOutcome.for_user(user).verified.count,
        by_horizon: HORIZONS.index_with { |days| horizon_metrics(user, days) },
        error_attribution: error_attribution(user)
      }
    end

    def horizon_metrics(user, days)
      scope = ForecastOutcome.for_user(user).verified.where(horizon_days: days)
      verified_count = scope.count
      return {verified_count: 0} if verified_count.zero?

      balance_rows = scope.where.not(balance_error: nil)
      balance_evaluable_count = balance_rows.count
      mean_absolute_error = balance_evaluable_count.positive? ? balance_rows.average(Arel.sql("ABS(balance_error)"))&.round(2) : nil
      signed_bias = balance_evaluable_count.positive? ? balance_rows.average(:balance_error)&.round(2) : nil

      percentage_rows = balance_rows.where("ABS(actual_ending_balance) > ?", BALANCE_EPSILON)
      percentage_evaluable_count = percentage_rows.count
      mean_absolute_percentage_error = percentage_evaluable_count.positive? ?
        percentage_rows.average(Arel.sql("ABS(balance_error) / ABS(actual_ending_balance) * 100"))&.round(1) : nil

      {
        verified_count: verified_count, balance_evaluable_count: balance_evaluable_count,
        mean_absolute_error: mean_absolute_error, signed_bias: signed_bias,
        percentage_evaluable_count: percentage_evaluable_count, mean_absolute_percentage_error: mean_absolute_percentage_error,
        mean_absolute_inflow_error: scope.average(Arel.sql("ABS(actual_inflows - predicted_inflows)"))&.round(2),
        mean_absolute_outflow_error: scope.average(Arel.sql("ABS(actual_outflows - predicted_outflows)"))&.round(2)
      }
    end

    # One row per distinct cause across every verified outcome that has at least one (a single
    # outcome can carry more than one cause, so this is causes-attributed, not outcomes-with-errors).
    def error_attribution(user)
      sql = <<~SQL
        SELECT cause, COUNT(*) AS count
        FROM finance_forecast_outcomes, jsonb_array_elements_text(error_causes) AS cause
        WHERE user_id = ? AND state = 'verified'
        GROUP BY cause
        ORDER BY count DESC, cause ASC
      SQL
      ForecastOutcome.connection.select_all(ForecastOutcome.sanitize_sql_array([sql, user.id])).map { |row| {cause: row["cause"], count: row["count"].to_i} }
    end
  end
end
