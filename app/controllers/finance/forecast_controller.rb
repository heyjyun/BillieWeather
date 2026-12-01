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
      @receivables_layer = Receivables::ForecastLayer.call(forecast: @forecast, analysis: analysis).merge(totals: analysis[:totals])
    rescue => error
      Rails.logger.error("Receivables forecast layer failed (#{error.class}).")
      @receivables_layer = nil
    end
  end
end
