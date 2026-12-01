# Delivers AccountSecurityMailer notices off the request thread in Production, where Active Job is otherwise
# :inline. A new-sign-in or Google-link notice must never make a sign-in wait on Postmark (up to its 15 s
# timeout); the mail is informational, so an in-process async queue is enough. Other environments keep their
# configured adapter so tests can assert on enqueued and delivered mail.
class AccountSecurityDeliveryJob < ActionMailer::MailDeliveryJob
  self.queue_adapter = :async if Rails.env.production?

  rescue_from(StandardError) do |error|
    Rails.logger.warn("Account security notice #{arguments[1]} was not sent (#{error.class}).")
  end
end
