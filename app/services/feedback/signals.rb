module Feedback
  # Converts reports into structured learning signals (schema feedback-signal/1, docs/architecture/feedback-signals.md).
  #
  # Owner decision D05, two scopes:
  # - personal  emitted at submission for a correction, so it can apply to the owner immediately; tenant-isolated
  #             (carries "tenant/<user id>"); free text only as {"untrusted_text": ...}. Counted as "correction"
  #             evidence on the owner's Finance::LearningScope.
  # - global    emitted only when a reviewer (or automated review) validates the report AND the person gave the
  #             separate global-improvement consent AND the correction is generalizable AND Feedback::Sanitizer's
  #             privacy validation accepts the de-identified text. No tenant, report or record ids, no request or
  #             response ids, no attachments (Flag::GLOBAL_ATTACHMENT_EXPORT is false).
  # Withdrawal and deletion remove both and leave tombstones (retract!/tombstones!).
  module Signals
    KIND = {"intent" => "intent_correction", "entity" => "entity_correction", "classification" => "classification_correction",
            "context" => "context_gap", "financial_reasoning" => "reasoning_error", "extraction" => "extraction_error",
            "suggested_action" => "action_correction", "unhelpful" => "unhelpful_response"}.freeze
    GLOBAL_DIAGNOSTICS = %w[route status tier api_interface model_id instruction_version intent action_guard learning_signal
      validation execution tool_selection plan plan_risk error app_version insight_kind].freeze
    ANSWER_KEYS = %w[reasoning_part extraction_field action_issue].freeze

    module_function

    # A rating alone teaches nothing specific; only an issue/correction/teach report produces a personal signal.
    def emit_personal!(report)
      return if report.kind == "rating" || report.failure_type.nil?
      signal = report.learning_signals.create!(user_id: report.user_id, schema_version: LearningSignal::SCHEMA_VERSION,
        kind: KIND.fetch(report.failure_type), scope: "personal", payload: personal_payload(report), created_at: Time.current)
      Finance::LearningScope.for_user(report.user).record!("correction")
      signal
    end

    # Returns the global outcome code stored on the report.
    def emit_global!(report)
      return "no_consent" unless report.global_improvement_consent
      return "personal_only" unless report.correction_scope == "generalizable"
      text, outcome = Sanitizer.generalize(report)
      structured = report.answers.to_h.slice(*ANSWER_KEYS).presence || report.corrections.to_h.slice("intent").presence
      return outcome if text.nil? && structured.nil?
      report.learning_signals.create!(user_id: report.user_id, schema_version: LearningSignal::SCHEMA_VERSION,
        kind: KIND.fetch(report.failure_type, "unhelpful_response"), scope: "global", payload: global_payload(report, text), created_at: Time.current)
      text ? "accepted" : "structured_only"
    end

    def personal_payload(report)
      base(report).merge("scope" => "personal", "tenant" => "tenant/#{report.user_id}", "report_id" => report.id,
        "subject" => {"surface" => report.surface, "ref" => report.subject_ref}, "corrections" => report.corrections.to_h,
        "diagnostics" => report.diagnostics_consent ? (report.diagnostics || {}) : {},
        "expected_behavior" => untrusted(report.expected_behavior), "description" => untrusted(report.description)).compact
    end

    def global_payload(report, text)
      diagnostics = report.diagnostics_consent ? (report.diagnostics || {}).slice(*GLOBAL_DIAGNOSTICS) : {}
      base(report).merge("scope" => "global", "diagnostics" => diagnostics,
        "corrections" => report.corrections.to_h.slice("intent").reject { |_k, v| v == "other" },
        "pattern" => text && {"untrusted_text" => text, "sanitizer" => "feedback-sanitizer/1"},
        "validated_at" => report.reviewed_at&.utc&.iso8601).compact
    end

    def base(report)
      {"schema_version" => LearningSignal::SCHEMA_VERSION, "surface" => report.surface, "failure_type" => report.failure_type,
       "root_cause" => report.root_cause, "severity" => report.severity, "cluster_key" => report.cluster_key,
       "reproducible" => report.reproducible, "answers" => report.answers.to_h.slice(*ANSWER_KEYS)}
    end

    def untrusted(text) = text.present? ? {"untrusted_text" => text} : nil

    def tombstones!(report, reason)
      ids = report.learning_signals.pluck(:id)
      rows = (ids.presence || [nil]).map { |id| {report_id: report.id, signal_id: id, reason: reason, created_at: Time.current} }
      Tombstone.insert_all!(rows)
    end

    def retract!(report, reason)
      tombstones!(report, reason)
      report.learning_signals.delete_all
    end
  end
end
