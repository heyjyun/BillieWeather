module Ai
  # Every runtime failure, with a stable code callers map to their own messages.
  class Error < StandardError
    CODES = %i[
      not_configured unsupported consent_required blocked_by_policy limit_reached rate_limited quota
      auth_failed unavailable timeout cancelled invalid_result sensitive_content invalid_endpoint failed billing_unavailable
    ].freeze
    # Worth trying the person's next approved fallback.
    TRANSIENT = %i[unavailable timeout rate_limited quota].freeze

    attr_reader :code
    # The provider that failed, for messages such as "Anthropic API rejected the key".
    attr_accessor :provider_name
    # Usage events the gateway recorded for this request before it failed (callers attribute their cost).
    attr_writer :usage_event_ids

    def usage_event_ids = (@usage_event_ids ||= [])

    def initialize(code, detail = nil)
      @code = CODES.include?(code) ? code : :failed
      super(detail || I18n.t("billie.ai.errors.#{@code}", default: @code.to_s.humanize))
    end

    def transient? = TRANSIENT.include?(code)
  end
end

# The provider requested otherwise allowed tools after the agent exhausted its call budget.
class Ai::Error::ToolBudgetExceeded < Ai::Error
  def initialize = super(:invalid_result)
end
