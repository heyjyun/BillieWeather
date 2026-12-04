module ClientApi
  module V1
    # Read-only Receivables Risk Analysis for the apps: the same contract as the website
    # (Finance::Receivables::Analysis, docs/architecture/receivables-risk.md), for the signed-in
    # person only. 404 while the feature flag is off.
    class ReceivablesController < BaseController
      before_action { head :not_found unless Finance::Receivables.enabled? }
      before_action :authenticate_client!
      rate_limit to: 30, within: 1.minute, by: -> { current_user.id }, with: -> { head :too_many_requests }

      def show
        # Audit fix (item 4): keep the attached prediction_snapshot_id in sync with what this exact
        # response shows, the same as the web controller -- see its #ensure_todays_snapshots! comment.
        Finance::Receivables::Snapshotter.sweep!(current_user)
        render json: Finance::Receivables::Analysis.new(user: current_user).to_h
      end
    end
  end
end
