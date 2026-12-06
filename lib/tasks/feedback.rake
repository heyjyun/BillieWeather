namespace :feedback do
  desc "Purge feedback attachments past their retention (BILLIE_FEEDBACK_ATTACHMENT_RETENTION_DAYS, default 30)"
  task purge_expired_attachments: :environment do
    total = 0
    loop do
      purged = Feedback::Retention.purge_expired!
      total += purged
      break if purged.zero?
    end
    puts "feedback attachments purged: #{total}"
  end
end
