# Third-party lookups that run implicitly in the Rails test run and would otherwise reach the real service.
# Found by test/support/network_guard.rb (PWA-118): every `create(:user)` ran Devise's pwned-password validation against
# api.pwnedpasswords.com. Tests answer "not breached" here; a test that needs another answer stubs Pwned::Password.new
# or User#password_pwned? (see test/lib/billie_official_accounts_task_test.rb).
require "pwned"

module OfflineProviders
  module PwnedPasswordNotBreached
    def pwned_count(*)
      0
    end

    def pwned?(*)
      false
    end
  end
end

Pwned::Password.prepend(OfflineProviders::PwnedPasswordNotBreached)
