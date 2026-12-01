class RegistrationsController < Devise::RegistrationsController
  include Registrations::ControllerBase

  layout "billie"

  # Production website sign-up is closed: Devise here has no :confirmable, so an account would exist
  # without proof that its owner reads the mailbox. New accounts are created in the app through the
  # Identity service, which requires an emailed code (services/identity-api). Accepting a team
  # invitation still works: the invitation link was delivered to that mailbox.
  before_action :refuse_unverified_sign_up, only: [:new, :create]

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

  private def refuse_unverified_sign_up
    return if self.class.web_sign_up_open?
    uuid = params[:invitation_uuid].presence || session[:invitation_uuid]
    invitation = Invitation.find_by(uuid: uuid) if uuid.is_a?(String) && uuid.present?
    if invitation && (action_name == "new" || invitation_matches_registration?(invitation))
      session[:invitation_uuid] = invitation.uuid
      return
    end
    redirect_to new_user_session_path, status: :see_other,
      alert: t("billie.registration.web_closed", default: "Create your account in the BillieWeather app. It verifies your email address before the account exists.")
  end

  private def invitation_matches_registration?(invitation)
    user_params = params[:user]
    return false unless user_params.is_a?(ActionController::Parameters)

    email = user_params[:email]
    email.is_a?(String) && email.strip.casecmp?(invitation.email.strip)
  end

  # Devise's stock DELETE /users destroys the account immediately. BillieWeather requires
  # explicit confirmation and refuses when team data is shared; see AccountDeletion.
  def destroy
    account = params[:user].respond_to?(:permit) ? params[:user].permit(:current_password, :confirm_email) : {}
    deletion = AccountDeletion.new(resource, password: account[:current_password], confirmation: account[:confirm_email])
    if deletion.call
      Devise.sign_out_all_scopes ? sign_out : sign_out(resource_name)
      redirect_to billie_home_path, status: :see_other, notice: t("billie.privacy.account.deleted")
    else
      redirect_to settings_anchor_path("settings-privacy"), status: :see_other, alert: deletion.error
    end
  end
end
