module Feedback
  # Raw feedback attachments are kept only for a short, configurable time (owner decision D05).
  # BILLIE_FEEDBACK_ATTACHMENT_RETENTION_DAYS, default 30: PROVISIONAL, privacy-preserving default pending
  # owner confirmation of the final period. Expired files are purged; the report keeps its text and status.
  module Retention
    ENV_NAME = "BILLIE_FEEDBACK_ATTACHMENT_RETENTION_DAYS"
    DEFAULT_DAYS = 30
    MAX_DAYS = 365

    module_function

    def days
      value = ENV[ENV_NAME].to_s
      value.match?(/\A\d{1,3}\z/) ? value.to_i.clamp(1, MAX_DAYS) : DEFAULT_DAYS
    end

    def expires_at(from = Time.current) = from + days.days

    # Idempotent; safe to run from any scheduler (rake feedback:purge_expired_attachments).
    def purge_expired!(now: Time.current, batch: 200)
      purged = 0
      Report.where(attachments_expire_at: ..now).limit(batch).find_each do |report|
        report.with_lock do
          report.erase_attachments!
          report.update_columns(attachments_expire_at: nil, updated_at: Time.current)
          purged += 1
        end
      end
      purged
    end
  end
end
