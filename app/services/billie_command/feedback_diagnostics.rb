module BillieCommand
  # Only this vocabulary can appear in a contributor's diagnostic preview.
  # Never select stored user text, identifiers of financial records or plan arguments.
  module FeedbackDiagnostics
    module_function

    def preview(user, request_id)
      row = CommandRequest.where(user_id: user.id).select(:request_id, :route, :status, :intent, :rule_id, :prompt_version, :error_code, :validation_outcome, :execution_outcome)
        .find_by!(request_id: request_id)
      instruction = Ai::InstructionRegistry::REVISIONS[["command_plan", row.prompt_version]]
      {request_id: row.request_id, route: CommandRequest::ROUTES.find { |value| value == row.route },
        status: CommandRequest::STATUSES.find { |value| value == row.status },
        intent: Registry.fetch(row.intent)&.id, instruction_version: instruction&.version,
        action_guard: (%w[negated hypothetical].find { |reason| row.rule_id == "guard:#{reason}" } if row.route == "system1_server"),
        learning_signal: {"unsupported" => "unrecognized_task", "ai_invalid_result" => "invalid_plan"}[row.error_code],
        validation: %w[valid clarification].find { |value| value == row.validation_outcome },
        execution: %w[read committed not_committed].find { |value| value == row.execution_outcome }}.compact
    end
  end
end
