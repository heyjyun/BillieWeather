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
    SUBJECT = /\A(?:reconcile|discover|recurring|categories_review):[1-9]\d{0,18}\z/
    STATUS = %w[accepted deferred dismissed completed invalidated].freeze

    def self.without_legacy(state) = state.except(*LEGACY_PREFERENCES)

    def self.portable(state)
      LEGACY_VALUES.merge(state.slice(*PORTABLE).select { |_key, value| %w[dismissed deferred].include?(value["status"]) })
    end

    def self.apply(profile, key, value, portable_only: false, expected: :any)
      if LEGACY_PREFERENCES.include?(key)
        raise Invalid unless value == true || value == false
        return profile.assistant_state
      end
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
  end
end
