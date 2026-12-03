module Finance
  # Only a standalone, explicit request or the authenticated preferences API can change these
  # values. Provider text, past conversation excerpts and inferred habits never reach this writer.
  module ResponsePreference
    KEY = "response_style"
    STYLES = {
      "concise" => "Keep the answer brief.",
      "detailed" => "Explain the result in detail when evidence permits.",
      "table" => "Use a table for comparisons when appropriate."
    }.freeze
    COMMANDS = {
      "concise" => /\A(?:以后(?:请)?(?:简短|简洁)回答|(?:from now on,? |always )keep (?:your )?(?:answers|replies) (?:short|brief))\z/i,
      "detailed" => /\A(?:以后(?:请)?详细回答|(?:from now on,? |always )(?:give detailed answers|explain in detail))\z/i,
      "table" => /\A(?:以后(?:请)?用表格比较|(?:from now on,? |always )use tables for comparisons)\z/i,
      "reset" => /\A(?:忘记我的回答偏好|forget my (?:answer|response) preference)\z/i
    }.freeze

    module_function

    def requested(question)
      return unless question.is_a?(String) && question.length <= 100
      text = question.strip.unicode_normalize(:nfkc).sub(/[.!。!]\z/, "").strip
      COMMANDS.find { |_value, pattern| pattern.match?(text) }&.first
    end

    def guidance(user)
      style = Profile.where(user: user).pick(Arel.sql("assistant_state ->> 'response_style'"))
      STYLES[style]
    end

    def respond(user, question)
      style = requested(question)
      return unless style
      profile = Profile.find_or_create_by!(user: user)
      AssistantFeedback.apply(profile, KEY, (style unless style == "reset"))
      chinese = question.match?(/\p{Han}/)
      answer = if style == "reset"
        chinese ? "已清除回答风格偏好。" : "I’ve cleared your response style preference."
      else
        chinese ? "已记住你的回答风格偏好。" : "I’ll remember that response style."
      end
      {answer: answer, provider: "BillieWeather", usage: {requests: 0}, sources: [], proposals: [], notices: []}
    end
  end
end
