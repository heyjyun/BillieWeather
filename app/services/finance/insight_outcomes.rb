module Finance
  # Advances Finance::Insight#outcome_state conservatively. The owner's spec is explicit: dismissal,
  # inactivity or elapsed time alone must never be read as evidence an insight was right or wrong.
  # So elapsed time alone only ever advances pending -> observed ("enough time has passed that
  # subsequent financial data could show something, nothing attributed yet") — never -> verified.
  # "verified" requires a registered category verifier that inspected actual subsequent financial
  # data and found a measurable, attributable change; with no verifier registered for a category (the
  # default — none ship here), insights in that category simply stay at "observed" indefinitely. This
  # is intentionally a thin, honest skeleton: real outcome attribution needs per-category domain logic
  # (spending patterns, budget adherence, etc.) that isn't wired up yet.
  class InsightOutcomes
    OBSERVATION_WINDOW = 14.days

    # category (String) => callable(Finance::Insight) -> true (verified) | false (checked, inconclusive)
    # | nil (not enough data yet, try again later). Exceptions propagate — a broken verifier must not
    # silently mark things "observed" as if it had checked.
    @verifiers = {}
    class << self
      attr_reader :verifiers
    end

    def self.register(category, &verifier)
      raise ArgumentError, "unknown category #{category}" unless Finance::Insight::CATEGORIES.include?(category)
      verifiers[category] = verifier
    end

    def self.sweep!(user)
      candidates = Finance::Insight.cards.where(user: user, outcome_state: %w[pending observed], action_state: "action_completed")
        .where(generated_at: ..OBSERVATION_WINDOW.ago)
      candidates.find_each { |insight| advance!(insight) }
    end

    def self.advance!(insight)
      verdict = verifiers[insight.category]&.call(insight)
      if verdict == true
        return if insight.outcome_state == "verified"
        insight.update!(outcome_state: "verified")
        InsightEvent.record!(insight, "outcome_verified", metadata: {"category" => insight.category})
      else
        return if insight.outcome_state == "observed"
        insight.update!(outcome_state: "observed")
        InsightEvent.record!(insight, "outcome_observed", metadata: {"category" => insight.category, "verifier_registered" => verifiers.key?(insight.category)})
      end
    end
  end
end
