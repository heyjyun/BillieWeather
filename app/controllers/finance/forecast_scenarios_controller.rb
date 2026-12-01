module Finance
  # Scenario Analysis tab: the forecast's income/expense adjustments plus receivables-driven
  # scenarios (expected collections, top-risk invoices not collected, all on time, 30 days late).
  # Read-only: nothing here changes a record.
  class ForecastScenariosController < BaseController
    before_action { head :not_found unless Receivables.enabled? }

    def show
      @forecast = CashFlowForecast.new(user: current_user, days: params.fetch(:days, 30),
        income_adjustment: params.fetch(:income_adjustment, 0), expense_adjustment: params.fetch(:expense_adjustment, 0),
        engine: params[:engine]).to_h
      load_scenarios
    rescue CashFlowForecast::InvalidScenario => error
      @forecast_error = error.message
      @forecast = CashFlowForecast.new(user: current_user, engine: (params[:engine] if CashFlowForecast::ENGINES.include?(params[:engine]))).to_h
      load_scenarios
      render :show, status: :unprocessable_entity
    end

    private

    def load_scenarios
      analysis = Receivables::Analysis.new(user: current_user)
      @analysis = analysis.to_h
      scenarios = Receivables::Scenarios.new(analysis: analysis)
      @top_risk = scenarios.top_risk.map { |row| row[:json] }
      @scenarios = scenarios.compare(@forecast)
      @selected = Receivables::Scenarios::KEYS.include?(params[:scenario]) ? params[:scenario] : "top_risk_not_collected"
    end
  end
end
