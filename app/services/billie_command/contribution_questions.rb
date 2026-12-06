module BillieCommand
  # Question selectors are locale keys, never prompt fragments from a user or a model.
  module ContributionQuestions
    REASONS = %w[intent entity classification context financial_reasoning extraction suggested_action unhelpful].freeze

    module_function

    def for(preview, reason: nil)
      raise ArgumentError, "unknown reason" if reason && !REASONS.include?(reason)
      category = reason || infer(preview)
      {reason: category, question: I18n.t("billie.contribution.questions.#{category}"),
       optional: true, activity: "expected_behavior"}
    end

    def eligible_for_invitation?(preview)
      # Required clarification is part of the original task. Only a terminal
      # failure can suggest an optional separate contribution without interrupting it.
      return false if preview[:action_guard] || preview[:validation] == "clarification"
      case preview[:status]
      when "unsupported" then preview[:learning_signal] == "unrecognized_task"
      when "failed" then preview[:learning_signal] == "invalid_plan"
      else false
      end
    end

    def reward_quote_available?(preview)
      return false unless %w[completed failed rejected unsupported cancelled].include?(preview[:status])
      !(preview[:status] != "completed" && preview[:validation] == "clarification")
    end

    def infer(preview)
      intent = preview[:intent].to_s
      return "suggested_action" if preview[:action_guard]
      return "intent" if preview[:status] == "unsupported"
      return "classification" if intent.include?("recategorize") || intent.start_with?("category.")
      return "extraction" if intent.start_with?("receipt.", "statement.")
      return "financial_reasoning" if intent.start_with?("forecast.", "net_worth.")
      return "entity" if preview[:validation] == "clarification"
      (preview[:execution] == "committed") ? "suggested_action" : "unhelpful"
    end
  end
end
