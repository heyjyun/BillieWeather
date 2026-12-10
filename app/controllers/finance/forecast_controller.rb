module Finance
  class ForecastController < BaseController
    def show
      @forecast = CashFlowForecast.new(user: current_user, days: params.fetch(:days, 30),
        income_adjustment: params.fetch(:income_adjustment, 0), expense_adjustment: params.fetch(:expense_adjustment, 0),
        engine: params[:engine], fold_expected_collections: true, receivables_analysis: receivables_analysis).to_h
      capture_snapshot
      load_receivables_layer
    rescue CashFlowForecast::InvalidScenario => error
      @forecast_error = error.message
      engine = params[:engine] if %w[prophet chronos linear].include?(params[:engine])
      @forecast = CashFlowForecast.new(user: current_user, engine: engine, fold_expected_collections: true).to_h
      render :show, status: :unprocessable_entity
    end

    private

    # One receivables Analysis per request, shared by the forecast's expected-collections fold and the
    # receivables layer below (it was built twice per page view). Read-only, and nothing in this action
    # writes receivables data between the two uses.
    def receivables_analysis
      return unless Receivables.enabled?
      @receivables_analysis ||= Receivables::Analysis.new(user: current_user)
    end

    # Preserves this forecast as evidence for later reconciliation (docs/architecture/
    # cash-flow-forecast-2.md §Immutable Forecast Snapshots). Never blocks the page: a failure here
    # only means this view has nothing to attach feedback to, not that the forecast itself is wrong.
    def capture_snapshot
      balance_age_days = @balance_summary&.dig(:as_of_start)&.then { |date| (finance_today - date.to_date).to_i }
      @forecast_snapshot = ForecastSnapshotter.capture!(user: current_user, forecast: @forecast, balance_age_days: balance_age_days)
      # nil past the day's limit of preserved shapes (Finance::ForecastSnapshotter::DAILY_LIMIT): the page shows the forecast alone.
      @forecast_feedback = @forecast_snapshot && ForecastFeedback.for_user(current_user).find_by(forecast_snapshot_id: @forecast_snapshot.id)
      @forecast_assumptions = @forecast_snapshot ? @forecast_snapshot.forecast_assumptions.order(:expected_on) : []
    rescue => error
      Rails.logger.error("Forecast snapshot capture failed (#{error.class}).")
      @forecast_snapshot = nil
      @forecast_feedback = nil
      @forecast_assumptions = []
    end

    # Additive: expected receivable collections shown beside the forecast (flag on and invoices only).
    # A failure here never breaks the forecast page.
    def load_receivables_layer
      return unless Receivables.enabled? && ReceivableInvoice.for_user(current_user).where(status: "open").exists?
      analysis = receivables_analysis.to_h
      exclusions = ReceivablePayment.forecast_exclusions(current_user, as_of: finance_today)
      baseline = @forecast
      if @forecast[:balance_available] && (exclusions.any? || @forecast[:expected_collections].any?)
        baseline = CashFlowForecast.new(user: current_user, days: @forecast[:days], engine: @forecast[:requested_engine],
          income_adjustment: @forecast[:income_adjustment], expense_adjustment: @forecast[:expense_adjustment],
          excluded_income_ids: exclusions).to_h(sync_balance: false)
      end
      @receivables_layer = Receivables::ForecastLayer.call(forecast: baseline, analysis: analysis).merge(totals: analysis[:totals])
    rescue => error
      Rails.logger.error("Receivables forecast layer failed (#{error.class}).")
      @receivables_layer = nil
    end
  end
end
