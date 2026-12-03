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

    # reconcile/discover/recurring/categories_review ids are local, device-scoped identifiers (e.g. a
    # desktop client's own SQLite transaction id), so they're deliberately excluded from the portable
    # device-sync endpoint below (AssistantPreferencesController's own comment: "Device-specific
    # evidence and local record identifiers never enter this endpoint"). `insight:<id>` is different:
    # it names a `Finance::Insight` row, a single global Postgres id every client shares, so it is
    # exempted from that exclusion and kept portable like the fixed PORTABLE keys.
    INSIGHT_SUBJECT = /\Ainsight:[1-9]\d{0,18}\z/

    # Explicit thumbs up/down on one AI Insight card (or an applicable Ask Billie response, keyed the
    # same way by the response's insight id). A different value shape from the status/until state above
    # ("rating" + reason codes + free text, not "status"), so it is validated and stored through its
    # own branch before the generic status check runs; same JSON column, a disjoint key namespace, so
    # an insight's action state (insight:<id>) and its rating (insight_rating:<id>) never collide. Also
    # a global Postgres id, so also portable (device sync requirement, AI Insight 2.0 owner spec).
    RATING_SUBJECT = /\Ainsight_rating:[1-9]\d{0,18}\z/
    RATINGS = %w[helpful not_helpful].freeze
    POSITIVE_REASONS = %w[accurate_information relevant_to_my_goals actionable_advice new_information clear_explanation other].freeze
    NEGATIVE_REASONS = %w[incorrect_information not_relevant_to_me already_knew_this unrealistic_suggestion too_repetitive poor_timing unclear_explanation other].freeze
    # Short enough that a sync round-trip (new value + the previous value echoed back as `expected`,
    # worst case both at the cap, plus reasons arrays) always fits AssistantPreferencesController's
    # existing 2-kilobyte request cap — raising that cap for notes alone isn't worth the bandwidth/DoS
    # tradeoff on a device-sync endpoint.
    NOTE_MAX_LENGTH = 300

    def self.without_legacy(state) = state.except(*LEGACY_PREFERENCES)

    def self.portable(state)
      dismissable = state.select { |key, value| value.is_a?(Hash) && (PORTABLE.include?(key) || (key.is_a?(String) && key.match?(INSIGHT_SUBJECT))) && %w[dismissed deferred].include?(value["status"]) }
      ratings = state.select { |key, _value| key.is_a?(String) && key.match?(RATING_SUBJECT) }
      style = state.slice(ResponsePreference::KEY).select { |_key, value| ResponsePreference::STYLES.key?(value) }
      LEGACY_VALUES.merge(dismissable).merge(ratings).merge(style)
    end

    def self.apply(profile, key, value, portable_only: false, expected: :any)
      if key == ResponsePreference::KEY
        raise Invalid unless value.nil? || ResponsePreference::STYLES.key?(value)
        return profile.with_lock do
          state = profile.assistant_state
          next state if (expected != :any && expected != state[key]) || state[key] == value
          updated = value ? state.merge(key => value) : state.except(key)
          profile.update!(assistant_state: updated)
          LearningScope.for_user(profile.user).record!("decision_feedback")
          updated
        end
      end
      if LEGACY_PREFERENCES.include?(key)
        raise Invalid unless value == true || value == false
        return profile.assistant_state
      end
      return apply_rating(profile, key, value, expected: expected) if key.is_a?(String) && key.match?(RATING_SUBJECT)
      insight_action = key.is_a?(String) && key.match?(INSIGHT_SUBJECT)
      subject = key.is_a?(String) && key.match?(SUBJECT) && (insight_action || !portable_only)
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
