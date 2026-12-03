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
      insight.update!(action_state: "action_initiated")
      InsightEvent.record!(insight, "action_initiated", metadata: metadata)
      result = yield
      insight.update!(action_state: "action_completed")
      InsightEvent.record!(insight, "action_completed", metadata: metadata)
      result
    rescue => e
      insight.update!(action_state: "action_failed")
      InsightEvent.record!(insight, "action_failed", metadata: metadata.merge("error_class" => e.class.name))
      raise
    end
  end
end
