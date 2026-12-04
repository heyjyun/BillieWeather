# JSON responses shared by the Billie Credits web, client and admin endpoints
# (docs/architecture/billie-credits-api.md). Error bodies carry a stable code, never internals.
module BillieCreditsResponses
  extend ActiveSupport::Concern

  STATUS = {
    "disabled" => :not_found, "invalid" => :unprocessable_entity, "conflict" => :conflict, "forbidden" => :forbidden,
    "ineligible" => :forbidden, "insufficient_credits" => :unprocessable_entity, "reservation_closed" => :conflict,
    "reservation_expired" => :conflict, "invalid_transition" => :conflict, "policy_mismatch" => :conflict,
    "rate_limited" => :too_many_requests, "cap_reached" => :unprocessable_entity, "duplicate" => :conflict
  }.freeze

  included do
    rescue_from BillieCredits::Errors::Base do |error|
      render json: {error: error.code}, status: STATUS.fetch(error.code, :unprocessable_entity)
    end
  end

  private

  def require_billie_credits
    head :not_found unless BillieCredits::Feature.enabled?
  end

  def credits_owner_json(user, part)
    case part
    when :summary then BillieCredits::WalletSummary.summary(user)
    when :grants then {contract: BillieCredits::WalletSummary::CONTRACT, grants: BillieCredits::WalletSummary.grants(user)}
    when :entries then BillieCredits::WalletSummary.entries(user, before: params[:before], limit: params[:limit] || BillieCredits::WalletSummary::PAGE).merge(contract: BillieCredits::WalletSummary::CONTRACT)
    when :rewards then {contract: BillieCredits::WalletSummary::CONTRACT, rewards: BillieCredits::WalletSummary.rewards(user), membership: BillieCredits::WalletSummary.membership(user)}
    when :reservations then {contract: BillieCredits::WalletSummary::CONTRACT, reservations: BillieCredits::WalletSummary.reservations(user)}
    end
  end
end
