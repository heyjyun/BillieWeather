# Informational account-security email (docs/design/TRANSACTIONAL_EMAIL.md): two-factor turned on or off, new
# recovery codes, Google linked, and a sign-in from a browser this account has not used before. Nothing here
# requires or changes two-factor, and a failed notice never fails the change or the sign-in that caused it
# (AccountSecurityNotice rescues and logs). Included into User by config/initializers/account_security_notifications.rb.
module Users::SecurityNotifications
  extend ActiveSupport::Concern

  included do
    after_update_commit :send_account_security_notices
  end

  # Devise's trackable hook calls this once per real sign-in (password, Google, remember-me), with the request.
  # The first sign-in of a new account only remembers the browser.
  def update_tracked_fields!(request)
    first_sign_in = sign_in_count.to_i.zero?
    super.tap { AccountSecurityNotice.sign_in(self, request, quiet: first_sign_in) }
  end

  private

  def send_account_security_notices
    account_security_notice_kinds.each { |kind| AccountSecurityNotice.deliver(self, kind) }
  end

  def account_security_notice_kinds
    kinds = []
    if has_attribute?(:otp_required_for_login)
      before, after = saved_change_to_otp_required_for_login
      if saved_change_to_otp_required_for_login?
        kinds << :two_factor_enabled if after
        kinds << :two_factor_disabled if before && !after
      elsif otp_required_for_login? && recovery_codes_replaced?
        kinds << :recovery_codes_regenerated
      end
    end
    kinds << :google_linked if has_attribute?(:google_uid) && saved_change_to_google_uid? && google_uid.present?
    kinds
  end

  # Signing in with a recovery code removes one code; regenerating replaces them all.
  def recovery_codes_replaced?
    return false unless has_attribute?(:otp_backup_codes) && saved_change_to_otp_backup_codes?

    before, after = saved_change_to_otp_backup_codes
    Array(after).any? && (Array(before) & Array(after)).empty?
  end
end
