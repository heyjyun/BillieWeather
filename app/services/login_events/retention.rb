# Retention for sign-in records (owner decision 2026-12-01, Privacy Policy §1.7 and §10): login history,
# the IP addresses in it and on the account (Devise's current/previous sign-in IP), and the Login History access
# audit are kept for five years from the event, then removed by PrivacyRetention. A sign-in's date and time
# never expires before its IP address does. Account deletion removes the account's history at once
# (ON DELETE CASCADE).
#
# Configurable per deployment in whole years (1..10), so an applicable legal requirement can shorten either period:
#   BILLIE_LOGIN_HISTORY_RETENTION_YEARS  login events and the access audit (default 5)
#   BILLIE_LOGIN_IP_RETENTION_YEARS       IP addresses (default 5; never longer than the history itself)
module LoginEvents
  module Retention
    DEFAULT_YEARS = 5
    RANGE = 1..10

    module_function

    def history_period(env = ENV) = years(env, "BILLIE_LOGIN_HISTORY_RETENTION_YEARS").years
    def ip_period(env = ENV) = [years(env, "BILLIE_LOGIN_IP_RETENTION_YEARS"), years(env, "BILLIE_LOGIN_HISTORY_RETENTION_YEARS")].min.years

    def years(env, name)
      value = env[name].to_s.strip
      return DEFAULT_YEARS if value.empty?
      number = Integer(value, 10)
      raise ArgumentError, "#{name} must be between #{RANGE.first} and #{RANGE.last} years" unless RANGE.cover?(number)
      number
    end

    # Returns the counts of what it removed.
    def call(now: Time.current, env: ENV)
      history_cutoff = now - history_period(env)
      ip_cutoff = now - ip_period(env)
      # One transaction: job processes run read-only outside a guarded transaction (lib/billie_job_guard.rb), and the
      # five-year rule is applied all or nothing.
      ActiveRecord::Base.transaction do
        {
          login_events_removed: LoginEvent.where(occurred_at: ...history_cutoff).delete_all,
          login_event_ips_cleared: LoginEvent.where.not(ip_address: nil).where(occurred_at: ...ip_cutoff).update_all(ip_address: nil),
          login_history_access_events_removed: LoginHistoryAccessEvent.where(created_at: ...history_cutoff).delete_all,
          current_sign_in_ips_cleared: User.where.not(current_sign_in_ip: nil)
            .where("current_sign_in_at < ? OR current_sign_in_at IS NULL", ip_cutoff).update_all(current_sign_in_ip: nil),
          last_sign_in_ips_cleared: User.where.not(last_sign_in_ip: nil)
            .where("last_sign_in_at < ? OR last_sign_in_at IS NULL", ip_cutoff).update_all(last_sign_in_ip: nil)
        }
      end
    end
  end
end
