# Multi-Account 1.0 on the website (docs/architecture/multi-account.md §2.2): switch between the BillieWeather users
# signed in on this browser, add another, remove one, sign out of all. Every account keeps its own server-side
# UserSession; nothing here signs anyone in without that account's own live session, and nothing deletes an
# account or its data.
class MultiAccountsController < ApplicationController
  layout "billie"

  rate_limit to: 30, within: 1.minute, by: -> { request.remote_ip }, only: %i[switch add destroy destroy_all],
    with: -> { redirect_to fallback_path, alert: t("billie.multi_account.rate_limited"), status: :see_other }

  before_action :authenticate_user!, only: %i[index add]
  before_action :no_store

  def index
    @device_accounts = device_accounts
    @current_account_id = signed_in_person&.id
  end

  # One click in the account menu or on the sign-in page's account chooser. The target must be in this browser's
  # encrypted list with a live session; a user id alone (a forged or edited form) finds nothing.
  def switch
    target_id = Integer(params.require(:user_id).to_s, exception: false)
    entry = target_id && device_accounts.entry_for(target_id)
    return render_not_listed unless entry
    return redirect_to(after_sign_in_path_for(entry.user), status: :see_other) if entry.usable? && entry.user_id == signed_in_person&.id
    return reauthenticate(entry) unless entry.usable?

    activate(entry)
    flash[:login_toast] = t("billie.multi_account.switched", name: display_name(entry.user))
    redirect_to finance_dashboard_path, status: :see_other
  end

  # "Add another account": keeps every listed session (this one included) and opens the normal sign-in page.
  def add
    listed = device_accounts.size + (device_accounts.listed?(signed_in_person.id) ? 0 : 1)
    if listed >= DeviceAccounts.limit
      return redirect_to(fallback_path, alert: t("billie.multi_account.limit_reached", count: DeviceAccounts.limit), status: :see_other)
    end
    park(signed_in_person)
    redirect_to new_user_session_path, status: :see_other
  end

  # Removes one account from this browser and ends its session here. Its other devices, the account itself and all
  # of its data are untouched. Removing the current account is signing out of it.
  def destroy
    user_id = Integer(params[:user_id].to_s, exception: false)
    if user_id && user_id == signed_in_person&.id
      sign_out(:user)
      return redirect_to(new_user_session_path, notice: t("billie.multi_account.signed_out_current"), status: :see_other)
    end
    removed = user_id && device_accounts.forget(user_id, revoke: true)
    return render_not_listed unless removed
    redirect_to (user_signed_in? ? multi_accounts_path : new_user_session_path),
      notice: t("billie.multi_account.removed"), status: :see_other
  end

  # Ends this browser's session of every listed account (other devices keep theirs) and forgets the list.
  def destroy_all
    current_secret = DeviceAccounts.warden_secret(session)
    device_accounts.sign_out_all!
    UserSession.revoke_secret(current_secret, kind: "web") if current_secret
    sign_out_all_scopes
    redirect_to new_user_session_path, notice: t("billie.multi_account.signed_out_all"), status: :see_other
  end

  private

  def device_accounts = @device_accounts_store ||= DeviceAccounts.for(request)

  # The signed-in person (never Demo Studio's workspace data owner).
  def signed_in_person = authenticated_user

  def display_name(user) = user.nickname.presence || user.email

  def fallback_path = user_signed_in? ? multi_accounts_path : new_user_session_path

  def no_store
    response.headers["Cache-Control"] = "no-store"
  end

  def render_not_listed
    respond_to do |format|
      format.json { render json: {error: "not_found"}, status: :not_found }
      format.any { redirect_to fallback_path, alert: t("billie.multi_account.not_available"), status: :see_other }
    end
  end

  # Makes a listed account the active one, using that account's own existing session (no new session is issued).
  # reset_session gives the browser a new session id and CSRF token, so forms in tabs still showing the previous
  # account fail instead of running as this one, and drops the previous account's per-browser state (workspace
  # mode, tax year, Demo Studio context, pending Google link, ...). The remember-me cookie belongs to whoever
  # signed in with it and is removed so it cannot bring the previous account back.
  def activate(entry)
    previous = signed_in_person
    reset_session
    cookies.delete("remember_user_token")
    session[warden.session_serializer.key_for(:user)] = [entry.user.to_key, entry.user.authenticatable_salt, entry.secret]
    warden.set_user(entry.user, scope: :user, store: false, run_callbacks: false)
    device_accounts.remember(entry.user, entry.secret)
    entry.session.touch_use
    LoginEvents::Recorder.record(request: request, user: entry.user, status: "success", method: "account_switch",
      session_id: entry.session.id)
    Rails.logger.info("Account switch user=#{entry.user.id} from=#{previous&.id || "-"}")
  end

  # Leaves the current account signed in (but inactive) and shows the sign-in page for another one.
  def park(user, hint: nil)
    device_accounts.remember(user, DeviceAccounts.warden_secret(session)) if user
    reset_session
    cookies.delete("remember_user_token")
    session[:billie_adding_account] = user&.id
    session[:billie_login_hint] = hint if hint
  end

  # A listed account whose session ended (signed out elsewhere, password changed, expired, locked): sign in again
  # with the address filled in. The current account stays signed in and listed.
  def reauthenticate(entry)
    if signed_in_person
      park(signed_in_person, hint: entry.user.email)
    else
      session[:billie_login_hint] = entry.user.email
    end
    redirect_to new_user_session_path, alert: t("billie.multi_account.sign_in_again", name: display_name(entry.user)), status: :see_other
  end
end
