module Ai
  # The AI tasks BillieWeather runs. Task-specific provider overrides use these keys.
  module Tasks
    CHAT = "chat"
    INSIGHTS = "insights"
    CATEGORIZE = "categorize"
    AGENT = "agent"
    VERIFY = "verify"
    ALL = [CHAT, INSIGHTS, CATEGORIZE, AGENT].freeze
  end
end
