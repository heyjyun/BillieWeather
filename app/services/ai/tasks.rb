module Ai
  # The AI tasks BillieWeather runs. Task-specific provider overrides use these keys.
  module Tasks
    CHAT = "chat"
    INSIGHTS = "insights"
    CATEGORIZE = "categorize"
    AGENT = "agent"
    ADVANCED_INSIGHTS = "advanced_insights"
    VERIFY = "verify"
    ALL = [CHAT, INSIGHTS, CATEGORIZE, AGENT, ADVANCED_INSIGHTS].freeze
  end
end
