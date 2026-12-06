module Feedback
  # Deterministic triage hints (BAIE phase 22): root-cause class, severity and a clustering key computed only from
  # the server-observed diagnostics and the selected failure type. Distinguishes NLP instruction failures from
  # deterministic parser, entity resolution, retrieval, financial calculation, extraction and execution failures.
  # The key holds no user text or record ids, so recurrence can be compared across tenants (only for reports
  # with global-improvement consent; see Feedback::Signals).
  module Classifier
    module_function

    def classify(failure_type:, diagnostics:, rating: nil)
      d = (diagnostics || {}).to_h.transform_keys(&:to_s)
      cause = root_cause(failure_type, d)
      {root_cause: cause, severity: severity(failure_type, d, rating), cluster_key: cluster_key(cause, failure_type, d)}
    end

    def root_cause(type, d)
      deterministic = %w[system1_client system1_server].include?(d["route"]) || d["tier"] == "S0"
      return "execution" if d["error"].present? && d["execution"] != "committed" && d["status"] == "failed"
      case type
      when "intent" then deterministic ? "deterministic_parser" : "nlp_instruction"
      when "entity" then deterministic ? "deterministic_parser" : "entity_resolution"
      when "classification" then deterministic ? "deterministic_parser" : "nlp_instruction"
      when "context" then "retrieval"
      when "financial_reasoning" then "financial_calculation"
      when "extraction" then "extraction"
      when "suggested_action" then (d["execution"] == "not_committed") ? "execution" : "nlp_instruction"
      when "unhelpful" then deterministic ? "deterministic_parser" : "nlp_instruction"
      else "unknown"
      end
    end

    def severity(type, d, rating)
      return "low" if type.nil?
      return "high" if d["execution"] == "committed" && %w[suggested_action financial_reasoning entity classification].include?(type)
      return "high" if type == "financial_reasoning"
      (rating == "helpful") ? "low" : "medium"
    end

    def cluster_key(cause, type, d)
      anchor = d["intent"] || d["insight_kind"] || d["api_interface"] || "none"
      [cause, type || "rating", anchor, d["instruction_version"] || "-"].join(":").first(120)
    end
  end
end
