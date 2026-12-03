module Finance
  class AssistantFeedback
    class Invalid < StandardError; end
    # AI Insight is always available. These retired visibility switches ("Show the AI Assistant Bar",
    # "Account and transaction suggestions", "Budget, report and forecast suggestions") are kept only
    # so installed clients from before their removal keep syncing:
    # - writes of them are accepted and ignored, so an older client's queued choice does not fail
    #   its whole sync;
    # - reads report them as true, so an older client that stored false converges to showing insight.
    # Stored values are dropped from the profile on its next write. Remove this once no supported
    # client sends them.
    LEGACY_PREFERENCES = %w[enabled organization planning].freeze
    LEGACY_VALUES = LEGACY_PREFERENCES.index_with(true).freeze
    PORTABLE = %w[account import classify duplicates matches budget forecast report].freeze
    # "categories_review:<transaction id>" — the Categories page's manual review queue (Dismiss/Later/
    # Reject outcomes; see Finance::CategoriesController#review_feedback). Same reuse-not-a-new-table
    # convention as discover/recurring: no migration, just one more allowlisted namespace.
    SUBJECT = /\A(?:reconcile|discover|recurring|categories_review|insight):[1-9]\d{0,18}\z/
    STATUS = %w[accepted deferred dismissed completed invalidated].freeze

    # Explicit thumbs up/down on one AI Insight card (or an applicable Ask Billie response, keyed the
    # same way by the response's insight id). A different value shape from the status/until state above
    # ("rating" + reason codes + free text, not "status"), so it is validated and stored through its
    # own branch before the generic status check runs; same JSON column, a disjoint key namespace, so
    # an insight's action state (insight:<id>) and its rating (insight_rating:<id>) never collide.
    RATING_SUBJECT = /\Ainsight_rating:[1-9]\d{0,18}\z/
    RATINGS = %w[helpful not_helpful].freeze
    POSITIVE_REASONS = %w[accurate_information relevant_to_my_goals actionable_advice new_information clear_explanation other].freeze
    NEGATIVE_REASONS = %w[incorrect_information not_relevant_to_me already_knew_this unrealistic_suggestion too_repetitive poor_timing unclear_explanation other].freeze
    NOTE_MAX_LENGTH = 2000

    def self.without_legacy(state) = state.except(*LEGACY_PREFERENCES)

    def self.portable(state)
      LEGACY_VALUES.merge(state.slice(*PORTABLE).select { |_key, value| %w[dismissed deferred].include?(value["status"]) })
    end

    def self.apply(profile, key, value, portable_only: false, expected: :any)
      if LEGACY_PREFERENCES.include?(key)
        raise Invalid unless value == true || value == false
        return profile.assistant_state
      end
      return apply_rating(profile, key, value, expected: expected) if !portable_only && key.is_a?(String) && key.match?(RATING_SUBJECT)
      subject = !portable_only && key.is_a?(String) && key.match?(SUBJECT)
      raise Invalid unless PORTABLE.include?(key) || subject
      raise Invalid unless value.is_a?(Hash) && STATUS.include?(value["status"])
      raise Invalid if portable_only && !%w[dismissed deferred].include?(value["status"])
      value = value.slice("status", "until")
      if value["status"] == "deferred" || (value["status"] == "completed" && value.key?("until"))
        raise Invalid unless value["until"].is_a?(Integer) && value["until"].between?(0, 8.days.from_now.to_i * 1000)
      else
        value.delete("until")
      end
      profile.with_lock do
        state = profile.assistant_state
        current = portable_only ? portable(state)[key] : state[key]
        return state if expected != :any && current != expected
        profile.update!(assistant_state: without_legacy(state).merge(key => value))
        LearningScope.for_user(profile.user).record!("decision_feedback") if current != value
        profile.assistant_state
      end
    end

    # value: {"rating" => "helpful"|"not_helpful", "reasons" => [...], "note" => "..."}. reasons/note are
    # optional; reasons outside the allowlist for the given rating are dropped rather than rejected
    # (keeps older clients' extra choices from failing the whole write). A blank value (nil or {})
    # withdraws the rating. Users may call this again with a different rating to change their feedback.
    def self.apply_rating(profile, key, value, expected: :any)
      sanitized =
        if value.nil? || value == {}
          nil
        else
          raise Invalid unless value.is_a?(Hash) && RATINGS.include?(value["rating"])
          allowed_reasons = (value["rating"] == "helpful") ? POSITIVE_REASONS : NEGATIVE_REASONS
          reasons = Array(value["reasons"]).map(&:to_s).select { |r| allowed_reasons.include?(r) }.uniq
          note = value["note"].to_s.strip.first(NOTE_MAX_LENGTH)
          {"rating" => value["rating"], "reasons" => reasons, "note" => note}
        end
      profile.with_lock do
        state = profile.assistant_state
        current = state[key]
        return state if expected != :any && current != expected
        next_state = sanitized ? without_legacy(state).merge(key => sanitized) : without_legacy(state).except(key)
        profile.update!(assistant_state: next_state)
        LearningScope.for_user(profile.user).record!("decision_feedback") if current != sanitized
        profile.assistant_state
      end
    end
  end
end
