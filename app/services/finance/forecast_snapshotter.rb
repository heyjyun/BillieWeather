module Finance
  # Captures an immutable Finance::ForecastSnapshot from a Finance::CashFlowForecast#to_h result,
  # deduplicated to one per person per day per request shape (docs/architecture/
  # cash-flow-forecast-2.md §Immutable Forecast Snapshots). Deliberately separate from
  # Finance::CashFlowForecast itself: the forecast engine stays focused on computing a projection,
  # and a controller decides when a computed projection is worth preserving as evidence.
  module ForecastSnapshotter
    # Heuristic only: balances older than this are "outdated" for readiness purposes even when
    # otherwise complete. Not a claim about forecast accuracy, just about how current the starting
    # point was. See Finance::ForecastSnapshot::DATA_READINESS.
    STALE_BALANCE_DAYS = 7
    # Distinct request shapes preserved per person per day. A snapshot is one row with up to 91 points plus
    # its assumptions, and every position of a scenario slider is a new shape: without a ceiling one
    # afternoon of exploring writes hundreds of rows that the daily reconciliation then re-reads for 90
    # days. Past the ceiling the forecast is still shown; it is only not preserved (no feedback form).
    DAILY_LIMIT = 24

    module_function

    # The snapshot for this forecast, or nil when the day's DAILY_LIMIT is reached and this shape is new.
    def capture!(user:, forecast:, balance_age_days: nil)
      attrs = attributes_for(user: user, forecast: forecast, balance_age_days: balance_age_days)
      existing = ForecastSnapshot.for_user(user).find_by(
        generated_on: attrs[:generated_on], days: attrs[:days], requested_engine: attrs[:requested_engine],
        income_adjustment: attrs[:income_adjustment], expense_adjustment: attrs[:expense_adjustment]
      )
      return if existing.nil? && ForecastSnapshot.for_user(user).where(generated_on: attrs[:generated_on]).count >= DAILY_LIMIT
      snapshot = existing || ForecastSnapshot.create!(attrs)
      ForecastAssumptionBuilder.build!(user: user, snapshot: snapshot, forecast: forecast)
      snapshot
    rescue ActiveRecord::RecordNotUnique
      snapshot = ForecastSnapshot.for_user(user).find_by!(
        generated_on: attrs[:generated_on], days: attrs[:days], requested_engine: attrs[:requested_engine],
        income_adjustment: attrs[:income_adjustment], expense_adjustment: attrs[:expense_adjustment]
      )
      ForecastAssumptionBuilder.build!(user: user, snapshot: snapshot, forecast: forecast)
      snapshot
    end

    def attributes_for(user:, forecast:, balance_age_days:)
      today = user.finance_today
      {
        user_id: user.id, generated_at: Time.current, generated_on: today,
        days: forecast.fetch(:days), requested_engine: forecast.fetch(:requested_engine).to_s, method: forecast.fetch(:method).to_s,
        income_adjustment: forecast.fetch(:income_adjustment), expense_adjustment: forecast.fetch(:expense_adjustment),
        excluded_income_ids: forecast[:excluded_income_ids] || [],
        currency: forecast.fetch(:currency), fx_snapshot_id: forecast[:fx_snapshot_id],
        starting_balance: forecast[:current_balance], balance_available: !!forecast[:balance_available],
        balance_complete: !!forecast[:balance_complete], has_history: !!forecast[:has_history],
        history_days: forecast[:history_days] || 0, daily_income: forecast[:daily_income] || 0, daily_expenses: forecast[:daily_expenses] || 0,
        projected_ending_balance: forecast[:projected_balance], points: (forecast[:points] || []).map { |point| point.transform_keys(&:to_s) },
        assumptions: forecast[:assumptions] || [], model_notice: forecast[:model_notice],
        data_readiness: data_readiness(forecast: forecast, balance_age_days: balance_age_days)
      }
    end

    # See Finance::ForecastSnapshot::DATA_READINESS. "ready"/"partial"/"insufficient" come directly
    # from what the forecast engine already determined about account coverage and history; "outdated"
    # is this service's own staleness check on top of that, since Finance::CashFlowForecast does not
    # classify balance age itself.
    def data_readiness(forecast:, balance_age_days:)
      return "insufficient" unless forecast[:balance_available] && forecast[:has_history]
      return "partial" unless forecast[:balance_complete]
      return "outdated" if balance_age_days && balance_age_days > STALE_BALANCE_DAYS
      "ready"
    end
  end
end
