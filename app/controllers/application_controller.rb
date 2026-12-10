class ApplicationController < ActionController::Base
  include Controllers::Base
  include SettingsPaths

  # A GET that tried to write on the read-only standby (OAuth callback, e-mail confirmation, ...) or a write refused by
  # the Neon fence: a clear "paused" answer, nothing committed (lib/billie_standby.rb).
  rescue_from ActiveRecord::ReadOnlyError, BillieWriteFence::Fenced do |error|
    fenced = error.is_a?(BillieWriteFence::Fenced)
    status, headers, body = BillieStandby.refusal(request.env, BillieStandby.of(request.env),
      error: fenced ? "write_fenced" : "standby_readonly",
      message: fenced ? "Changes are paused while Production ownership moves. Try again in a few minutes." : nil)
    response.set_header("Retry-After", headers["retry-after"])
    render body: body.join, status: status, content_type: headers["content-type"]
  end
  # Demo Data Studio's workspace switcher: keeps the signed-in person, swaps the finance data owner.
  include DemoStudio::DataContext

  protect_from_forgery with: :exception, prepend: true
  before_action :configure_billie_authentication, if: :devise_controller?

  def after_sign_in_path_for(resource_or_scope)
    destination = url_from(stored_location_for(resource_or_scope))
    return finance_dashboard_path if destination.blank?

    path = URI.parse(destination).path
    return finance_dashboard_path if path.blank? || path == new_user_session_path
    Rails.application.routes.recognize_path(path, method: :get)
    destination
  rescue URI::InvalidURIError, ActionController::RoutingError
    finance_dashboard_path
  end

  def after_sign_up_path_for(resource_or_scope)
    finance_dashboard_path
  end

  private

  # Keep the visitor's explicit choice across navigation, sign-in and sign-out.
  # with_locale also restores the previous locale when a request raises an error.
  def set_locale(&action)
    requested_locale = request.query_parameters["locale"]
    if requested_locale.is_a?(String) && I18n.available_locales.include?(requested_locale.to_sym)
      cookies.signed[:billie_locale] = {
        value: requested_locale, expires: 1.year.from_now, httponly: true, same_site: :lax, secure: request.ssl?
      }
    end
    # Settings › Language: a signed-in person's interface language belongs to the account, so the apps
    # (which read and write users.locale) show the same language. The cookie is for signed-out pages.
    # Only a choice the person made on this site counts: not a link from another site, not a prefetch.
    # The signed-in account, never a Demo workspace's synthetic data owner (DemoStudio::DataContext).
    person = authenticated_user
    account_locale = person&.locale
    if requested_locale.is_a?(String) && I18n.available_locales.include?(requested_locale.to_sym) && person && account_locale != requested_locale && own_locale_choice?
      person.update_column(:locale, requested_locale)
      account_locale = requested_locale
    end
    # Candidates are evaluated lazily, in order: the team lookup is a query and is usually not needed.
    locale = [
      -> { requested_locale },
      -> { account_locale },
      -> { cookies.signed[:billie_locale] },
      -> { person&.current_team&.locale },
      -> { browser_locale },
      -> { I18n.default_locale.to_s }
    ].lazy.map(&:call).find { |value| value.is_a?(String) && I18n.available_locales.include?(value.to_sym) }
    I18n.with_locale(locale, &action)
  end

  def own_locale_choice?
    return false if request.headers["Sec-Purpose"].to_s.include?("prefetch") || request.headers["Purpose"] == "prefetch" || request.headers["X-Sec-Purpose"].to_s.include?("prefetch")
    request.headers["Sec-Fetch-Site"].blank? || %w[same-origin none].include?(request.headers["Sec-Fetch-Site"])
  end

  def configure_billie_authentication
    devise_parameter_sanitizer.permit(:sign_up, keys: [:nickname, :usage_region])
    devise_parameter_sanitizer.permit(:account_update, keys: [:usage_region])
  end

  # Visitor preferences only (never current_user): for code that runs before set_locale, such as
  # prepended rate limits and CSRF rejection, where reading the user could authenticate the request.
  def visitor_locale
    [request.query_parameters["locale"], cookies.signed[:billie_locale], browser_locale, I18n.default_locale.to_s]
      .find { |value| value.is_a?(String) && I18n.available_locales.include?(value.to_sym) }
  end

  def browser_locale
    available = I18n.available_locales.map(&:to_s)
    http_accept_language.user_preferred_languages.each do |preference|
      normalized = preference.downcase
      exact = available.find { |locale| locale.downcase == normalized }
      return exact if exact
      parts = normalized.split("-")
      if parts.first == "zh"
        traditional = parts.include?("hant") || (!parts.include?("hans") && (parts & %w[tw hk mo]).any?)
        chinese = traditional ? "zh-TW" : "zh-CN"
        return chinese if available.include?(chinese)
      end
      compatible = available.find { |locale| locale.downcase.split("-").first == parts.first }
      return compatible if compatible
    end
    nil
  end
end
