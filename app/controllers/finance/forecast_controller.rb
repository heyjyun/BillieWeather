module Finance
  class ForecastController < BaseController
    def show
      @forecast = CashFlowForecast.new(user: current_user, days: params.fetch(:days, 30),
        income_adjustment: params.fetch(:income_adjustment, 0), expense_adjustment: params.fetch(:expense_adjustment, 0),
        engine: params[:engine]).to_h
      load_receivables_layer
    rescue CashFlowForecast::InvalidScenario => error
      @forecast_error = error.message
      engine = params[:engine] if %w[prophet chronos linear].include?(params[:engine])
      @forecast = CashFlowForecast.new(user: current_user, engine: engine).to_h
      render :show, status: :unprocessable_entity
    end

    private

    # Additive: expected receivable collections shown beside the forecast (flag on and invoices only).
    # A failure here never breaks the forecast page.
    def load_receivables_layer
      return unless Receivables.enabled? && ReceivableInvoice.for_user(current_user).where(status: "open").exists?
      analysis = Receivables::Analysis.new(user: current_user).to_h
      exclusions = ReceivablePayment.forecast_exclusions(current_user, as_of: finance_today)
      baseline = @forecast
      if @forecast[:balance_available] && exclusions.any?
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
