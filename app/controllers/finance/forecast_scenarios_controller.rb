module Finance
  # Scenario Analysis tab: the forecast's income/expense adjustments plus receivables-driven
  # scenarios (expected collections, top-risk invoices not collected, all on time, 30 days late).
  # Read-only: nothing here changes a record.
  class ForecastScenariosController < BaseController
    before_action { head :not_found unless Receivables.enabled? }

    def show
      @forecast = scenario_forecast(days: params.fetch(:days, 30), income_adjustment: params.fetch(:income_adjustment, 0),
        expense_adjustment: params.fetch(:expense_adjustment, 0), engine: params[:engine])
      load_scenarios
      # Data Loop E (informational only — never silently applied to a deliberate what-if; see
      # Finance::ForecastPatterns module doc). Honestly nil until there is real evidence.
      @scenario_learned_bias = ForecastPatterns.scenario_daily_bias(current_user)
    rescue CashFlowForecast::InvalidScenario => error
      @forecast_error = error.message
      @forecast = scenario_forecast(engine: (params[:engine] if CashFlowForecast::ENGINES.include?(params[:engine])))
      load_scenarios
      render :show, status: :unprocessable_entity
    end

    private

    def scenario_forecast(**options)
      exclusions = ReceivablePayment.forecast_exclusions(current_user, as_of: finance_today)
      CashFlowForecast.new(user: current_user, excluded_income_ids: exclusions, **options).to_h
    end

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
