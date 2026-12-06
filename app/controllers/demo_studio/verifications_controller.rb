module DemoStudio
  # One-time ownership proof for the Demo Data Studio address: a signed link (30 minutes) is emailed to the
  # account's own stored address; opening it while signed in to that same account and confirming binds
  # Demo Data Studio to the account's immutable finance_owner_uid (DemoStudio::Operator).
  class VerificationsController < BaseController
    skip_before_action :require_operator
    before_action :require_eligible
    rate_limit to: 5, within: 1.hour, by: -> { current_user.id }, only: :create, with: -> { redirect_to demo_studio_root_path, alert: t("billie.demo_studio.verify.rate_limited") }

    def create
      return redirect_to(demo_studio_root_path) if Access.authorized?(current_user)
      # Never report "sent" when mail cannot be delivered (Private Beta suspension, missing Postmark configuration).
      return redirect_to(demo_studio_root_path, alert: t("billie.demo_studio.verify.unavailable")) unless MailDeliveryState.available?
      DemoStudioMailer.with(locale: I18n.locale.to_s).verify(current_user, demo_studio_verification_link_url(token: Access.bind_token(current_user))).deliver_now
      redirect_to demo_studio_root_path, notice: t("billie.demo_studio.verify.sent", email: current_user.email)
    end

    def show
      @token = params[:token].to_s
    end

    def confirm
      Access.bind!(current_user, params[:token])
      redirect_to demo_studio_root_path, notice: t("billie.demo_studio.verify.done")
    rescue ActiveSupport::MessageVerifier::InvalidSignature, ActiveRecord::RecordInvalid
      redirect_to demo_studio_root_path, alert: t("billie.demo_studio.verify.invalid")
    end

    private

    def require_eligible
      not_found unless user_signed_in? && Access.eligible?(current_user)
    end
  end
end
