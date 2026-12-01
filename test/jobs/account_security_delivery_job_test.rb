require "test_helper"

class AccountSecurityDeliveryJobTest < ActiveSupport::TestCase
  test "security notices use their own delivery job" do
    assert_equal AccountSecurityDeliveryJob, AccountSecurityMailer.delivery_job
    assert_operator AccountSecurityDeliveryJob, :<, ActionMailer::MailDeliveryJob
  end

  test "Production delivers security notices asynchronously, never inline in the sign-in request" do
    source = Rails.root.join("app/jobs/account_security_delivery_job.rb").read
    assert_match(/self\.queue_adapter = :async if Rails\.env\.production\?/, source)
  end

  test "a delivery failure is logged by class name only and does not raise" do
    logged = StringIO.new
    previous = Rails.logger
    Rails.logger = ActiveSupport::Logger.new(logged)
    job = AccountSecurityDeliveryJob.new("AccountSecurityMailer", "new_sign_in", "deliver_now", args: [])
    job.define_singleton_method(:handle_exception_with_mailer_class) { |e| raise e }
    assert_nothing_raised { job.send(:rescue_with_handler, Net::ReadTimeout.new("secret detail")) }
    assert_includes logged.string, "Account security notice new_sign_in was not sent (Net::ReadTimeout)."
    refute_includes logged.string, "secret detail"
  ensure
    Rails.logger = previous
  end
end
