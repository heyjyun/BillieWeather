class RegistrationsController < Devise::RegistrationsController
  include Registrations::ControllerBase

  layout "billie"

  # Devise cannot prove mailbox ownership. The public sign-up page registers through the Identity
  # service, which emails a single-use verification link (IdentitySignUp). An addressed team
  # invitation keeps the existing Devise flow.
  # Private beta (PublicRegistration): while closed, the page explains how to request a trial account and
  # nothing here creates one, except for the address an existing team invitation was sent to.
  before_action :refuse_closed_registration, only: [:new, :create]
  before_action :refuse_unverified_sign_up, only: [:new, :create]
  # While Demo Data Studio shows a Demo workspace (DemoStudio::DataContext), the privacy page describes that workspace;
  # deleting the signed-in account from there is refused until the person is back in their Personal Workspace.
  before_action only: :destroy do
    redirect_to settings_anchor_path("settings-privacy"), status: :see_other, alert: t("billie.demo_studio.context.account_deletion") if demo_data_context
  end

  def self.web_sign_up_open?(rails_env = Rails.env)
    !rails_env.to_s.casecmp?("production")
  end

  # A new account is welcomed by the nickname it just chose, in its own language. Prepended because
  # Bullet Train defines #create on this class (Registrations::ControllerBase `included` block: default
  # team, welcome email); `super` here runs all of that first.
  module WelcomeByNickname
    def create
      super
      flash[:notice] = helpers.personal_message("welcome.notice", current_user) if current_user && flash[:notice].present?
    end
  end
  prepend WelcomeByNickname

  private def refuse_closed_registration
    return if PublicRegistration.open?
    invitation = current_invitation
    return if invitation && (action_name == "new" || invitation_matches_registration?(invitation)) &&
      PublicRegistration.admits_new_account?(invitation)
    response.headers["Cache-Control"] = "no-store"
    render "devise/registrations/closed", status: (action_name == "new") ? :ok : :forbidden
  end

  private def refuse_unverified_sign_up
    if action_name == "new" && IdentitySignUp.available? && !invitation_requested?
      build_resource
      return render "devise/registrations/verified"
    end
    return if self.class.web_sign_up_open?
    invitation = current_invitation
    if invitation && (action_name == "new" || invitation_matches_registration?(invitation))
      session[:invitation_uuid] = invitation.uuid
      return
    end
    redirect_to new_user_session_path, status: :see_other,
      alert: t("billie.registration.web_closed", default: "Create your account in the BillieWeather app. It verifies your email address before the account exists.")
  end

  private def invitation_requested?
    params[:invitation_uuid].present? || session[:invitation_uuid].present?
  end

  private def current_invitation
    uuid = params[:invitation_uuid].presence || session[:invitation_uuid]
    Invitation.find_by(uuid: uuid) if uuid.is_a?(String) && uuid.present?
  end

  private def invitation_matches_registration?(invitation)
    user_params = params[:user]
    return false unless user_params.is_a?(ActionController::Parameters)

    email = user_params[:email]
    email.is_a?(String) && email.strip.casecmp?(invitation.email.strip)
  end

  # The invitation sign-up form: the person typed this password (users.password_chosen_at).
  protected def build_resource(hash = {})
    super
    resource.password_chosen = true if action_name == "create"
  end

  # Devise's stock DELETE /users destroys the account immediately. BillieWeather requires
  # explicit confirmation and refuses when team data is shared; see AccountDeletion.
  def destroy
    account = params[:user].respond_to?(:permit) ? params[:user].permit(:current_password, :confirm_email) : {}
    deletion = AccountDeletion.new(resource, password: account[:current_password], confirmation: account[:confirm_email],
      user_session: UserWebSession.current(warden))
    deleted = deletion.call
    # After a successful deletion the account's history is gone with it; a refused proof is kept.
    RecentAuthentication.audit(deletion.reauthentication, request: request, user: resource) unless deleted
    if deleted
      Devise.sign_out_all_scopes ? sign_out : sign_out(resource_name)
      redirect_to billie_home_path, status: :see_other, notice: t("billie.privacy.account.deleted")
    else
      redirect_to settings_anchor_path("settings-privacy"), status: :see_other, alert: deletion.error
    end
  end
end
