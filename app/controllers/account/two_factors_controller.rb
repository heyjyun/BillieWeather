# 2FA/MFA has been fully removed for ordinary users and administrators (owner policy; see
# docs/architecture/email-verification.md). The bullet_train gem still mounts `resource :two_factor`
# under `/account/two_factor` (its own config/routes.rb) and still defines its own Account::TwoFactorsController,
# but nothing links to it: the settings page's two-factor section is gated by `two_factor_authentication_enabled?`,
# which config/initializers/devise.rb now pins to false. This override, loaded in place of the gem's controller
# (same autoload path, app/ wins), closes the routes outright instead of leaving them to 500 on the gem's otp
# calls, which are undefined now that the devise-two-factor module is never mixed into User.
class Account::TwoFactorsController < Account::ApplicationController
  before_action { head :not_found }

  def verify = nil

  def create = nil

  def destroy = nil
end
