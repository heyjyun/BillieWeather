module BillieCommand
  module Observability
    # Retention for Billie Command records only (docs/architecture/billie-command.md §Privacy). Scheduled daily
    # (`rake billie:command:retention`, Cloud Run job "command-retention"; BillieCommand::RetentionJob).
    #
    # Touches ONLY these tables — never financial records, login history (five-year policy, LoginEvents), AI
    # usage (PrivacyRetention), security/audit events, or anything else with its own retention policy:
    #   billie_command_requests       raw text erased at raw_expires_at (≤ 30 days); the interpret-only plan kept for a
    #                                 retry erased at interpretation_expires_at (1 day); rows deleted after 180 days
    #   billie_command_executions     plan/preview/result/undo data scrubbed after 30 days (rows cascade with requests)
    #   billie_command_samples        samples deleted at their recorded expires_at
    #   billie_command_shadow_results deleted after 180 days
    #   billie_command_turns          conversation turns deleted once expired (TTL policy: BillieCommand::Turn.ttl)
    # Rules, rule history, eval runs and personal preferences are kept (the person can delete preferences).
    #
    # Safety: one run at a time (transaction-level advisory lock; a concurrent run is recorded as "skipped"); each person's rows
    # are processed in their own transaction (tenant isolation: a failure for one person changes nothing for
    # them and does not stop the others); everything is time-based, so a rerun after a failure simply finishes
    # the work (idempotent). Every run leaves a RetentionRun row and one log line for monitoring.
    module Retention
      PLAN_DAYS = 30
      METADATA_DAYS = 180
      SHADOW_DAYS = 180
      LOCK_KEY = 0x0B11_1E_C0 # pg advisory xact lock id for this job
      BATCH = 500

      module_function

      def call(now: Time.current)
        run = RetentionRun.create!(status: "running", started_at: now)
        counts = Hash.new(0)
        failures = 0
        # Transaction-level advisory lock: released at COMMIT/ROLLBACK on the same server connection, so it stays
        # correct behind PgBouncer transaction pooling (a session lock could be taken and released on different
        # backends there). Each person's work runs in a savepoint, so one failure still changes nothing for them.
        skipped = false
        ActiveRecord::Base.transaction do
          connection = ActiveRecord::Base.connection
          unless connection.select_value("SELECT pg_try_advisory_xact_lock(#{LOCK_KEY})")
            skipped = true
            next
          end
          users_with_work(now).each do |user_id|
            ActiveRecord::Base.transaction(requires_new: true) do
              for_user(user_id, now).each { |key, value| counts[key] += value }
            end
          rescue ActiveRecord::ActiveRecordError => error
            failures += 1
            Rails.logger.warn("[billie_command_retention] user #{user_id} failed: #{error.class}")
          end
          counts[:global_samples_deleted] += Sample.where(scope: "global", user_id: nil, expires_at: ..now).delete_all
          counts[:shadow_results_deleted] += ShadowResult.where(created_at: ...(now - SHADOW_DAYS.days)).delete_all
        end
        if skipped
          run.update!(status: "skipped", finished_at: Time.current, error: "another retention run holds the lock")
          return report(run)
        end
        run.update!(status: failures.zero? ? "succeeded" : "partial", counts: counts, failures: failures, finished_at: Time.current)
        report(run)
      rescue => error
        run&.update_columns(status: "failed", error: error.class.to_s.first(300), counts: counts, failures: failures, finished_at: Time.current)
        report(run)
        raise
      end

      # People who have anything to clean (only ids; no content is read).
      def users_with_work(now)
        ids = CommandRequest.where(raw_expires_at: ..now).distinct.pluck(:user_id)
        ids |= CommandRequest.where(interpretation_expires_at: ..now).distinct.pluck(:user_id)
        ids |= CommandRequest.where(created_at: ...(now - METADATA_DAYS.days)).distinct.pluck(:user_id)
        ids |= expired_payloads(now).distinct.pluck(:user_id)
        ids |= Turn.where(expires_at: ..now).distinct.pluck(:user_id)
        ids | Sample.where(scope: "personal", expires_at: ..now).distinct.pluck(:user_id)
      end

      def expired_payloads(now)
        CommandExecution.where(created_at: ...(now - PLAN_DAYS.days))
          .where("plan <> '{}' OR preview <> '{}' OR record_versions <> '{}' OR result IS NOT NULL OR undo_payload IS NOT NULL")
      end

      # Everything below is scoped to one person.
      def for_user(user_id, now)
        requests = CommandRequest.where(user_id: user_id)
        executions = expired_payloads(now).where(user_id: user_id)
        {
          raw_inputs_erased: requests.where(raw_expires_at: ..now).update_all(normalized_input: nil, raw_expires_at: nil),
          interpretations_erased: requests.where(interpretation_expires_at: ..now).update_all(interpretation: nil, interpretation_expires_at: nil),
          executions_scrubbed: executions.update_all(plan: {}, preview: {}, result: nil, undo_payload: nil, record_versions: {}),
          # Executions are removed with their request (foreign key ON DELETE CASCADE).
          requests_deleted: requests.where(created_at: ...(now - METADATA_DAYS.days)).limit(BATCH * 20).delete_all,
          personal_samples_deleted: Sample.where(scope: "personal", user_id: user_id, expires_at: ..now).delete_all,
          conversation_turns_deleted: Turn.where(user_id: user_id, expires_at: ..now).delete_all
        }
      end

      def report(run)
        summary = {status: run.status, counts: run.counts, failures: run.failures, run_id: run.id}
        Rails.logger.info("[billie_command_retention] #{summary.to_json}")
        summary
      end
    end
  end
end
