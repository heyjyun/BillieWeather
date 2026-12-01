module Finance
  # Receivables Risk tab of the Cash-flow Forecast module (docs/architecture/receivables-risk.md).
  class ReceivablesController < BaseController
    before_action { head :not_found unless Receivables.enabled? }

    def index
      @analysis = Receivables::Analysis.new(user: current_user).to_h
      @ai_available = Receivables::Explainer.available?(current_user)
    end

    # Explanation of the current analysis. AI only with explicit consent (BAIE, minimized data);
    # otherwise a deterministic template. Never changes data and never contacts a customer.
    def explain
      @analysis = Receivables::Analysis.new(user: current_user).to_h
      @ai_available = Receivables::Explainer.available?(current_user)
      @explanation = Receivables::Explainer.new(user: current_user, analysis: @analysis, consent: params[:consent].to_s == "1").call
      respond_to do |format|
        format.json { render json: @explanation.to_h }
        format.html { render :index }
      end
    end
  end
end
