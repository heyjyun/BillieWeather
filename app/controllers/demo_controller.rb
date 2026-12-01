# POST /demo: "Explore Demo" from the home page. Creates a fresh synthetic account for this browser only
# (Finance::DemoAccount) and signs this browser in to it. No registration, no email, no shared account.
class DemoController < ApplicationController
  layout "billie"
  rate_limit to: 5, within: 1.hour, by: -> { request.remote_ip }, with: -> { redirect_to billie_home_path, alert: t("billie.demo.rate_limited") }

  def create
    if user_signed_in?
      return redirect_to(finance_dashboard_path) if current_user.demo?
      return redirect_to(finance_dashboard_path, notice: t("billie.demo.already_signed_in"))
    end
    user = Finance::DemoAccount.create!(locale: I18n.locale)
    sign_in(:user, user)
    redirect_to finance_dashboard_path, notice: t("billie.demo.welcome")
  rescue Finance::DemoAccount::Unavailable
    redirect_to billie_home_path, alert: t("billie.demo.unavailable")
  end
end
