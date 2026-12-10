module Admin
  # Developer-only Billie Credits administration (/supportadmin/credits). Admin::BaseController answers
  # 404 to anyone who is not a developer (BILLIE_ADMIN_OWNER_IDS -> finance_owner_uid), and the services
  # check the actor again. Reviews recheck Founding Member eligibility server-side.
  class BillieCreditsController < BaseController
    include BillieCreditsResponses

    before_action :require_billie_credits
    before_action :load_claim, only: [:validate, :reject, :reverse]

    rescue_from BillieCredits::Errors::Base do |error|
      respond_to do |format|
        format.html { redirect_back_or_to admin_billie_credits_path, alert: "#{error.code}: #{error.message}", status: :see_other }
        format.any { render json: {error: error.code, message: error.message}, status: BillieCreditsResponses::STATUS.fetch(error.code, :unprocessable_entity) }
      end
    end

    def index
      @status = params[:status].presence_in(BillieCredits::RewardClaim::STATUSES) || "pending"
      @claims = BillieCredits::RewardClaim.where(status: @status).order(:id).limit(200)
      respond_to do |format|
        format.html
        format.json { render json: {contract: BillieCredits::WalletSummary::CONTRACT, claims: @claims.map { |claim| BillieCredits::WalletSummary.claim_json(claim, admin: true) }} }
      end
    end

    # Validates the verified activities and issues the reward. If issuance is refused (membership ended,
    # cap reached) the claim stays validated and the error says why.
    def validate
      activities = params[:activities].presence && Array(params[:activities]).map(&:to_s)
      claim = BillieCredits::RewardClaims.validate!(claim: @claim, reviewer: current_user, activities: activities,
        quality_adjustment_percent: params[:quality_adjustment_percent].presence || 0)
      claim = BillieCredits::RewardClaims.issue!(claim: claim, actor: current_user) unless params[:issue].to_s == "0"
      respond(claim)
    end

    def reject
      respond(BillieCredits::RewardClaims.reject!(claim: @claim, reviewer: current_user, reason: params.require(:reason)))
    end

    def reverse
      respond(BillieCredits::RewardClaims.reverse!(claim: @claim, reviewer: current_user, reason: params.require(:reason)))
    end

    def adjust
      member = User.find(params.require(:user_id))
      units, reason, key = params.require(:units), params.require(:reason), params.require(:idempotency_key)
      # The adjustment and its audit event commit together or not at all (VL2-7): an audit that cannot be written
      # rolls the balance change back, so a retry with the same key posts and audits it then. A replayed key returns
      # the original result, whose audit event was written in the same transaction as the adjustment.
      result = BillieCredits::Wallet.transaction do
        adjusted = BillieCredits::Accounting.adjust!(user: member, units: units, actor: current_user, reason: reason, idempotency_key: key)
        unless adjusted["replayed"]
          BillieCredits::AuditEvent.record!(action: "wallet.adjust", decision: "recorded", user: member, actor: current_user, reason: reason, details: adjusted.slice("units", "operation_id"))
        end
        adjusted
      end
      render json: result
    end

    def reconcile
      render json: params[:user_id] ? BillieCredits::Reconciliation.check(BillieCredits::Wallet.find_by!(user_id: params[:user_id])) : BillieCredits::Reconciliation.check_all
    end

    def analytics
      render json: BillieCredits::Analytics.summary
    end

    # Reward amounts, caps, eligibility, settlement mode, duplicates (rewards); sources, expiry,
    # reservations (ledger); feature tariffs in credit units (pricing). Each save is a new audited version.
    def policies
      @policies = BillieCredits::PolicyVersion::KINDS.to_h { |kind| [kind, {settings: BillieCredits::PolicyStore.settings(kind), history: BillieCredits::PolicyStore.history(kind)}] }
      respond_to do |format|
        format.html
        format.json { render json: @policies }
      end
    end

    def save_policy
      raw = params[:settings]
      settings = raw.is_a?(String) ? JSON.parse(raw) : request.request_parameters["settings"]
      row = BillieCredits::PolicyStore.save!(kind: params[:kind], settings: settings, actor: current_user, note: params[:note])
      respond_to do |format|
        format.html { redirect_to admin_billie_credits_policies_path, notice: row.settings["version"], status: :see_other }
        format.json { render json: {kind: row.kind, version: row.settings["version"], settings: row.settings} }
      end
    rescue JSON::ParserError
      raise BillieCredits::Errors::Invalid, "settings must be JSON"
    end

    private

    def load_claim
      @claim = BillieCredits::RewardClaim.find_by!(public_id: params[:id])
    end

    def respond(claim)
      respond_to do |format|
        format.html { redirect_to admin_billie_credits_path(status: claim.status), notice: "#{claim.public_id}: #{claim.status}", status: :see_other }
        format.json { render json: BillieCredits::WalletSummary.claim_json(claim, admin: true) }
      end
    end
  end
end
