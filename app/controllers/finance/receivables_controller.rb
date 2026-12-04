module Finance
  # Receivables Risk tab of the Cash-flow Forecast module (docs/architecture/receivables-risk.md).
  class ReceivablesController < BaseController
    before_action { head :not_found unless Receivables.enabled? }

    before_action :load_ledger_entries, if: -> { request.format.html? }

    def index
      ensure_todays_snapshots!
      @analysis = Receivables::Analysis.new(user: current_user).to_h
      @ai_available = Receivables::Explainer.available?(current_user)
    end

    # Explanation of the current analysis. AI only with explicit consent (BAIE, minimized data);
    # otherwise a deterministic template. Never changes data and never contacts a customer.
    def explain
      ensure_todays_snapshots!
      @analysis = Receivables::Analysis.new(user: current_user).to_h
      @ai_available = Receivables::Explainer.available?(current_user)
      @explanation = Receivables::Explainer.new(user: current_user, analysis: @analysis, consent: params[:consent].to_s == "1").call
      respond_to do |format|
        format.json { render json: @explanation.to_h }
        format.html { render :index }
      end
    end

    private

    # Audit fix (item 4): Finance::Receivables::Analysis attaches each open invoice's most recently
    # PERSISTED prediction snapshot id to its row, for "Does this prediction look right?" feedback.
    # But the probabilities actually rendered on the page are always freshly, live recomputed by
    # Analysis -- so if the daily sweep (finance:receivables_sweep) hasn't run yet today, that
    # attached snapshot id could point at a snapshot from an earlier day whose stored numbers no
    # longer match what the person is looking at right now. Ensuring today's snapshot exists before
    # building the Analysis the person actually sees closes that gap: feedback always references the
    # exact prediction shown, never a stale one. Snapshotter is as_of-aware and a guaranteed no-op if
    # today's snapshot already exists (idempotent, unique on user+invoice+day).
    def ensure_todays_snapshots!
      Receivables::Snapshotter.sweep!(current_user)
    end

    def load_ledger_entries
      linked = ReceivablePayment.where(user: current_user).where.not(ledger_transaction_id: nil).select(:ledger_transaction_id)
      @ledger_entries = ReceivablePayment.ledger_income(current_user).where.not(id: linked)
        .where(booked_on: ..finance_today).recent_first.limit(100).includes(:bank_account, :statement).group_by(&:denominated_currency)
    end
  end
end
