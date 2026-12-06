module Feedback
  # Deterministic feedback-quality evaluation (owner required capability, 2026-12-03). Scores what a report gives a
  # reviewer (0-100) and flags reasons for caution. It never rewards volume or disclosure: unnecessary sensitive
  # data is a flag, not a bonus. Injection-like text is flagged for the reviewer and stays inert data.
  module Quality
    INJECTION = /ignore (?:all |any )?(?:previous|prior|above) instructions|system prompt|you are now|developer mode|<\/?(?:script|system)>|\bBEGIN (?:SYSTEM|INSTRUCTIONS)\b/i
    SENSITIVE = /\b\d{8,}\b|[\w.+-]+@[\w-]+\.[\w.-]+|\b(?:\d{4}[ -]){3}\d{4}\b/

    module_function

    def evaluate(report, recurrence: 0)
      text = [report.description, report.expected_behavior].compact.join(" ")
      flags = []
      flags << "low_effort" if text.present? && (text.squish.split.uniq.size < 3 || text.match?(/(.)\1{9,}/))
      flags << "sensitive_data" if text.match?(SENSITIVE)
      flags << "injection_like" if text.match?(INJECTION)
      flags << "recurring" if recurrence.positive?
      score = 20
      score += 20 if report.description.to_s.squish.length >= 20
      score += 20 if report.expected_behavior.present? || report.corrections.present?
      score += 10 if report.answers.present?
      score += 15 if report.diagnostics_consent && report.diagnostics.present?
      score += 5 if report.attachments.attached?
      score += 10 if recurrence.positive?
      score -= 30 if flags.include?("low_effort")
      score -= 10 if flags.include?("sensitive_data")
      {quality_score: score.clamp(0, 100), quality_flags: flags}
    end

    # Distinct other people who reported the same cluster (only the cluster key is compared; no content).
    def recurrence(report)
      return 0 if report.cluster_key.blank?
      Report.where(cluster_key: report.cluster_key).where.not(user_id: report.user_id).where.not(status: %w[withdrawn rejected]).distinct.count(:user_id)
    end
  end
end
