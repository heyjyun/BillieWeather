module BillieCommand
  module Observability
    # Retention for command records (run daily by BillieCommand::RetentionJob, and from PrivacyRetention):
    #   - retained raw input text is erased at raw_expires_at (≤ 30 days);
    #   - executions lose their plan/preview/undo data 30 days after creation (the plan contains the
    #     person's own words for merchants and notes), keeping status and timestamps;
    #   - request metadata (no text) is deleted after 180 days; aggregate statistics are computed from it.
    module Retention
      PLAN_DAYS = 30
      METADATA_DAYS = 180

      module_function

      def call(now: Time.current)
        erased = CommandRequest.where(raw_expires_at: ..now).update_all(normalized_input: nil, raw_expires_at: nil)
        scrubbed = CommandExecution.where(created_at: ...(now - PLAN_DAYS.days)).where.not(plan: {}).update_all(plan: {}, preview: {}, result: nil, undo_payload: nil, record_versions: {})
        deleted = CommandRequest.where(created_at: ...(now - METADATA_DAYS.days)).delete_all
        {raw_inputs_erased: erased, executions_scrubbed: scrubbed, requests_deleted: deleted}
      end
    end
  end
end
