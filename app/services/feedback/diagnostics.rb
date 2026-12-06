module Feedback
  # The minimized, server-observed diagnostic snapshot (BAIE phase 22). A fixed vocabulary of short scalar
  # values and id lists: never request or response text, never amounts, account names, plan arguments or
  # anything a client sent. The owner previews exactly this before consenting; the stored copy is bound to the
  # preview's digest, so a changed snapshot needs a new preview.
  module Diagnostics
    KEYS = %i[request_id response_id route status tier api_interface model_id instruction_version intent action_guard
      learning_signal validation execution tool_selection plan plan_risk error client app_version financial_context
      page artifact insight_kind insight_category source].freeze
    SCALAR = /\A[\w.:\/ -]{0,120}\z/
    VERSION = "diagnostics/1"

    module_function

    def minimize(snapshot)
      data = (snapshot || {}).to_h.symbolize_keys.slice(*KEYS).merge(app_version: app_version)
      data.each_with_object({}) do |(key, value), out|
        clean = case value
                when true, false then value
                when Integer then value.to_s
                when String then value if value.match?(SCALAR)
                when Array then value.grep(String).select { |item| item.match?(SCALAR) }.first(8).presence
                end
        out[key] = clean unless clean.nil?
      end
    end

    def digest(snapshot) = Digest::SHA256.hexdigest([VERSION, JSON.generate(snapshot.sort.to_h)].join("\n"))

    def app_version = ENV["BILLIE_SOURCE_REVISION"].to_s[/\A[0-9a-f]{7,40}\z/]&.first(12) || ENV["BILLIE_BUILD_NUMBER"].to_s[/\A\d{1,12}\z/] || "unversioned"
  end
end
