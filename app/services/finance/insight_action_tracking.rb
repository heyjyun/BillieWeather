module Finance
  # Wraps the execution of an insight card's recommended action with the matching
  # Finance::InsightEvent lifecycle entries (action_initiated/action_completed/action_failed), and
  # advances Finance::Insight#action_state to match. Deliberately does not touch BillieCommand's
  # protocol or execution internals — any controller that already calls through to
  # BillieCommand::Execution (or any other consequential-action path) wraps that call with this
  # instead of recording ad hoc events, so the lifecycle stays consistent regardless of which
  # execution path an insight's action actually uses.
  class InsightActionTracking
    def self.around(insight, metadata: {})
      mark_initiated!(insight, metadata: metadata)
      result = yield
      mark_completed!(insight, metadata: metadata)
      result
    rescue => e
      mark_failed!(insight, metadata: metadata.merge("error_class" => e.class.name))
      raise
    end

    # Split lifecycle halves for a two-phase propose/confirm flow (BillieCommand::Gateway#propose then
    # a later, separate #confirm request) where initiation and completion are two different HTTP
    # requests, not one Ruby block — `around` stays the right choice for anything that executes
    # synchronously in one call.
    def self.mark_initiated!(insight, metadata: {})
      insight.update!(action_state: "action_initiated")
      InsightEvent.record!(insight, "action_initiated", metadata: metadata)
    end

    def self.mark_completed!(insight, metadata: {})
      insight.update!(action_state: "action_completed")
      InsightEvent.record!(insight, "action_completed", metadata: metadata)
    end

    def self.mark_failed!(insight, metadata: {})
      insight.update!(action_state: "action_failed")
      InsightEvent.record!(insight, "action_failed", metadata: metadata)
    end
  end
end
