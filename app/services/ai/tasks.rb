module Ai
  # The AI tasks BillieWeather runs. Task-specific provider overrides use these keys.
  module Tasks
    CONVERSATION = "conversation"
    CHAT = "chat"
    INSIGHTS = "insights"
    CATEGORIZE = "categorize"
    AGENT = "agent"
    ADVANCED_INSIGHTS = "advanced_insights"
    VERIFY = "verify"
    # Billie Command (BillieCommand::SystemTwo): natural-language command → structured command plan.
    COMMAND = "command"
    ALL = [CHAT, INSIGHTS, CATEGORIZE, AGENT, ADVANCED_INSIGHTS, COMMAND, CONVERSATION].freeze
  end
end
