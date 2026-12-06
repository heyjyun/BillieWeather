module Feedback
  # Automated review at submission (owner required capability: automated settlement alongside manual review).
  # Deterministic and conservative:
  # - every report gets a quality evaluation (Feedback::Quality);
  # - a report with no caution flags and quality >= TRIAGE_SCORE moves to "triaged" (actor "system");
  # - a report is validated automatically only when independent people reported the same cluster
  #   (>= RECURRENCE distinct other users), quality >= VALIDATE_SCORE and there are no caution flags. Automated
  #   validation never settles credits: the claim stays with the credits lane (its policy's automated settlement
  #   or its manual review queue).
  # Everything else waits for a developer in Support Admin › Feedback triage.
  module AutoReview
    TRIAGE_SCORE = 40
    VALIDATE_SCORE = 70
    RECURRENCE = 2
    CAUTION = %w[low_effort sensitive_data injection_like].freeze

    module_function

    def run!(report)
      return report if report.kind == "rating"
      recurrence = Quality.recurrence(report)
      report.update!(Quality.evaluate(report, recurrence: recurrence))
      return report if (report.quality_flags & CAUTION).any?
      if recurrence >= RECURRENCE && report.quality_score >= VALIDATE_SCORE
        Lifecycle.validate!(report, reviewer: nil, reason: "automatic_recurrence")
      elsif report.quality_score >= TRIAGE_SCORE
        report.with_lock { Lifecycle.transition!(report, "triaged", actor: "system", reason: "automatic_quality") }
      end
      report
    end
  end
end
