module Finance
  # billie-response/1: the model supplies narrative only. Every other block is composed from the actual result of
  # a permitted tool (or from BillieWeather's own fixed texts), validated here, and stored with its block schema
  # version on the assistant turn (Finance::AssistantMessage#response_artifact). References are local to a response.
  #
  # Stored artifact (schema 2):
  #   {"version" => "billie-response/1", "schema" => 2, "request_id" => uuid?, "blocks" => [{"type", "v", "data"}]}
  # Schema 1 (5e698dee) stored only {"version", "monthly_summary"}; it is still read.
  #
  # Every read re-validates each stored block against the current block schemas and the reader's current
  # authorization (#present). Unknown, legacy-unsupported or corrupt blocks are dropped and the turn degrades to its
  # Markdown narrative. Nothing stored is executable: a proposal is restored as a historical record whose status is
  # re-read from the owner's own Billie Command execution, and never carries a confirmation token.
  module BillieResponse
    VERSION = "billie-response/1"
    ARTIFACT_SCHEMA = 2
    # Block type => current block schema version. A stored block with another version is not rendered.
    BLOCKS = {"monthly_comparison" => 1, "forecast" => 1, "sources" => 1, "notices" => 1, "disclaimer" => 1,
              "proposal" => 1, "clarification" => 1}.freeze
    # Blocks derived from the person's financial records: shown only with the current financial-data access.
    FINANCIAL = %w[monthly_comparison forecast sources proposal clarification].freeze
    DECIMAL = /\A-?\d{1,18}(?:\.\d{1,6})?\z/
    UUID = /\A\h{8}-\h{4}-\h{4}-\h{4}-\h{12}\z/
    MAX_BLOCKS = 12
    PROPOSAL_STATUSES = {"awaiting_confirmation" => "awaiting_confirmation", "awaiting_clarification" => "awaiting_confirmation",
                         "executing" => "confirmed", "committed" => "confirmed", "completed" => "confirmed", "failed" => "failed",
                         "cancelled" => "cancelled", "expired" => "expired", "undone" => "undone"}.freeze

    module_function

    def monthly_artifact(summary)
      return unless summary.is_a?(Hash)
      currency = summary[:currency] || summary["currency"]
      rows = summary[:monthly] || summary["monthly"]
      return unless currency.is_a?(String) && currency.match?(/\A[A-Z]{3}\z/) && rows.is_a?(Array) && rows.size.between?(1, 12)
      monthly = rows.map do |row|
        return nil unless row.is_a?(Hash)
        fields = row.stringify_keys.slice("month", "income", "expenses")
        month = fields["month"]
        return nil unless month.is_a?(String) && month.match?(/\A\d{4}-(?:0[1-9]|1[0-2])(?:-01)?\z/)
        return nil unless fields.values_at("income", "expenses").all? { |v| v.is_a?(String) && v.match?(DECIMAL) }
        fields
      end
      {"version" => VERSION, "monthly_summary" => {"currency" => currency, "monthly" => monthly}}
    end

    # The legacy reference layout (markdown + monthly_comparison by reference), kept for clients that predate #present.
    def layout(monthly_summary: nil)
      blocks = [{type: "markdown", ref: "answer"}]
      rows = monthly_summary[:monthly] || monthly_summary["monthly"] if monthly_summary.is_a?(Hash)
      if rows.is_a?(Array) && rows.size.between?(1, 12)
        blocks << {type: "monthly_comparison", ref: "monthly_summary", labels: monthly_labels}
      end
      {version: VERSION, blocks: blocks}
    end

    def monthly_labels = %w[month income expenses].map { |id| I18n.t("billie.export.workbook.columns.#{id}") }

    # The artifact to store for one answer. result: the assistant's result hash (answer, monthly_summary, forecast,
    # sources, notices, proposals, clarifications); disclaimer: {"kind" => "tax"|"tax_general", "jurisdiction" => "US"?}.
    def artifact(result, financial_context:, disclaimer: nil, request_id: nil)
      result = (result || {}).to_h.symbolize_keys
      blocks = []
      if financial_context
        monthly = monthly_artifact(result[:monthly_summary])
        blocks << block("monthly_comparison", monthly["monthly_summary"]) if monthly
        blocks << block("forecast", forecast_data(result[:forecast]))
        blocks << block("sources", {"items" => Array(result[:sources]).filter_map { |source| source_item(source) }.uniq.first(5)})
        Array(result[:proposals]).first(5).each { |proposal| blocks << block("proposal", proposal_data(proposal)) }
        Array(result[:clarifications]).first(3).each { |clarification| blocks << block("clarification", clarification_data(clarification)) }
      end
      blocks << block("notices", {"keys" => Array(result[:notices]).map(&:to_s).uniq.first(5)})
      blocks << block("disclaimer", disclaimer&.stringify_keys)
      blocks = blocks.compact.select { |entry| valid_data?(entry["type"], entry["data"]) }.first(MAX_BLOCKS)
      {"version" => VERSION, "schema" => ARTIFACT_SCHEMA, "request_id" => (request_id if request_id.to_s.match?(UUID)), "blocks" => blocks}.compact
    end

    # The render-ready response for a stored (or just-built) artifact, re-validated for this reader.
    # Returns {version:, blocks: [{type:, v:, data:}], degraded:}; the narrative is always the first block.
    def present(stored, user:, financial_access:, financial_context:)
      blocks = stored_blocks(stored)
      degraded = blocks.nil?
      allowed = financial_access == true && financial_context == true
      rendered = Array(blocks).filter_map do |entry|
        unless entry.is_a?(Hash) && BLOCKS[entry["type"]] && entry["v"] == BLOCKS[entry["type"]] && valid_data?(entry["type"], entry["data"])
          degraded = true
          next
        end
        next if FINANCIAL.include?(entry["type"]) && !allowed
        localize(entry["type"], entry["data"], user)
      end
      {version: VERSION, blocks: [{type: "markdown", ref: "answer"}] + rendered.first(MAX_BLOCKS), degraded: degraded == true}
    end

    # The monthly comparison of a stored artifact (either schema), canonical, or nil.
    def stored_monthly(stored)
      entry = Array(stored_blocks(stored)).find { |b| b.is_a?(Hash) && b["type"] == "monthly_comparison" && b["v"] == 1 }
      monthly_artifact(entry["data"])&.fetch("monthly_summary") if entry
    end

    def request_id(stored) = (stored["request_id"] if stored.is_a?(Hash) && stored["request_id"].to_s.match?(UUID))

    # Blocks of a stored artifact, or nil when it is unreadable (unknown version or schema, or not a Hash).
    def stored_blocks(stored)
      return [] if stored.nil?
      return nil unless stored.is_a?(Hash) && stored["version"] == VERSION
      case stored["schema"]
      when nil # schema 1 (5e698dee): the monthly comparison only
        monthly = monthly_artifact(stored["monthly_summary"])
        monthly ? [block("monthly_comparison", monthly["monthly_summary"])] : nil
      when ARTIFACT_SCHEMA
        (stored["blocks"].is_a?(Array) && stored["blocks"].size <= MAX_BLOCKS) ? stored["blocks"] : nil
      end
    end

    def block(type, data) = (data.nil? ? nil : {"type" => type, "v" => BLOCKS.fetch(type), "data" => data})

    def valid_data?(type, data)
      return false unless data.is_a?(Hash)
      case type
      when "monthly_comparison"
        data.keys.sort == %w[currency monthly] && monthly_artifact(data).present?
      when "forecast"
        data.keys.sort == %w[currency current_balance days first_shortfall projected_balance] &&
          data["currency"].to_s.match?(/\A[A-Z]{3}\z/) && [30, 60, 90].include?(data["days"]) &&
          data.values_at("current_balance", "projected_balance").all? { |v| v.is_a?(String) && v.match?(DECIMAL) } &&
          (data["first_shortfall"].nil? || (data["first_shortfall"].is_a?(Hash) && data["first_shortfall"].keys.sort == %w[balance date] &&
            data["first_shortfall"]["date"].to_s.match?(/\A\d{4}-\d{2}-\d{2}\z/) && data["first_shortfall"]["balance"].to_s.match?(DECIMAL)))
      when "sources"
        data.keys == ["items"] && data["items"].is_a?(Array) && data["items"].size.between?(1, 5) && data["items"].all? { |item| item == source_item(item) }
      when "notices"
        data.keys == ["keys"] && data["keys"].is_a?(Array) && data["keys"].size.between?(1, 5) && data["keys"].all? { |key| notice_text(key) }
      when "disclaimer"
        data.keys.sort == %w[jurisdiction kind] && %w[tax tax_general].include?(data["kind"]) &&
          (data["jurisdiction"].nil? || data["jurisdiction"].to_s.match?(/\A[A-Z]{2}\z/))
      when "proposal"
        data.keys.sort == %w[action execution_id expires_at summary] && data["execution_id"].to_s.match?(UUID) &&
          data["action"].to_s.match?(/\A[a-z][a-z0-9_.]{0,79}\z/) && data["summary"].is_a?(String) && data["summary"].length.between?(1, 1000) &&
          (data["expires_at"].nil? || begin
            Time.iso8601(data["expires_at"].to_s)
          rescue
            nil
          end.present?)
      when "clarification"
        data.keys.sort == %w[options question] && data["question"].is_a?(String) && data["question"].strip.length.between?(1, 300) &&
          data["options"].is_a?(Array) && data["options"].size <= 8 &&
          data["options"].all? { |option| option.is_a?(String) && option.strip.length.between?(1, 120) }
      else false
      end
    end

    def forecast_data(forecast)
      return unless forecast.is_a?(Hash)
      forecast = forecast.symbolize_keys
      return unless forecast[:balance_available] == true && forecast[:balance_complete] == true && forecast[:missing_valuations].to_i.zero?
      shortfall = forecast[:first_shortfall]
      {"currency" => forecast[:currency].to_s, "days" => forecast[:days],
       "current_balance" => decimal(forecast[:current_balance]), "projected_balance" => decimal(forecast[:projected_balance]),
       "first_shortfall" => (shortfall.is_a?(Hash) ? {"date" => shortfall[:date].to_s.presence || shortfall["date"].to_s, "balance" => decimal(shortfall[:balance] || shortfall["balance"])} : nil)}
    end

    def decimal(value)
      return value if value.is_a?(String)
      return unless value.is_a?(Numeric)
      whole, fraction = value.to_d.round(2).to_s("F").split(".")
      "#{whole}.#{fraction.to_s.ljust(2, "0")}"
    end

    # Only same-site paths; the label is BillieWeather's own summary text.
    def source_item(source)
      return unless source.is_a?(Hash)
      source = source.stringify_keys
      url = source["url"]
      return unless url.is_a?(String) && url.length <= 500 && url.match?(%r{\A/[^/\\]}) && !url.match?(/[\s<>"]/)
      label = source.key?("label") ? source["label"] : summary_text(source["summary"])
      label = label.to_s.strip.first(200)
      {"url" => url, "label" => label.presence || I18n.t("billie.response.source")}.then { |item| (source.key?("label") && source["label"] != item["label"]) ? nil : item }
    end

    def summary_text(summary)
      return summary if summary.is_a?(String)
      return "" unless summary.is_a?(Hash)
      message = summary["message"] || summary[:message]
      vars = (summary["vars"] || summary[:vars]).to_h.stringify_keys
      message.to_s.gsub(/\{(\w+)\}/) { (vars[$1].is_a?(String) || vars[$1].is_a?(Numeric)) ? vars[$1].to_s : "" }
    end

    def proposal_data(proposal)
      return unless proposal.is_a?(Hash)
      proposal = proposal.stringify_keys
      return unless proposal["kind"] == "billie_command"
      expires = proposal["expires_at"]
      {"execution_id" => proposal["execution_id"].to_s, "action" => proposal["action"].to_s,
       "summary" => proposal["summary"].to_s.first(1000), "expires_at" => (expires.respond_to?(:iso8601) ? expires.iso8601 : expires&.to_s)}
    end

    def clarification_data(clarification)
      return unless clarification.is_a?(Hash)
      clarification = clarification.stringify_keys
      options = Array(clarification["fields"]).flat_map { |field| Array(field.to_h.stringify_keys["options"]) }.filter_map do |option|
        label = option.is_a?(Hash) ? (option["label"] || option[:label] || option["value"] || option[:value]) : option
        label.to_s.strip.first(120).presence
      end.uniq.first(8)
      {"question" => clarification["question"].to_s.strip.first(300), "options" => options}
    end

    def notice_text(key) = (I18n.t("billie.ask_billie_global.notices.#{key}", default: nil) if key.is_a?(String) && key.match?(/\A[a-z_]{1,60}\z/))

    # Adds the reader's localized texts. Proposal status is the owner's current execution status, never stored state.
    def localize(type, data, user)
      out = case type
      when "monthly_comparison" then {"labels" => monthly_labels, "currency" => data["currency"], "monthly" => monthly_artifact(data)["monthly_summary"]["monthly"]}
      when "forecast"
        data.merge("title" => I18n.t("billie.response.forecast.title", days: data["days"]),
          "labels" => %w[current projected shortfall none].index_with { |id| I18n.t("billie.response.forecast.#{id}") })
      when "sources" then data.merge("title" => I18n.t("billie.response.sources"))
      when "notices" then {"texts" => data["keys"].map { |key| notice_text(key) }}
      when "disclaimer"
        text = if data["kind"] == "tax_general" then I18n.t("billie.ask_billie_global.tax.general")
        elsif data["jurisdiction"] then I18n.t("billie.ask_billie_global.tax.disclaimer", jurisdiction: data["jurisdiction"])
        else I18n.t("billie.ask_billie_global.tax.disclaimer_unknown")
        end
        {"text" => text}
      when "proposal"
        status = proposal_status(data, user)
        return unless status
        {"action" => data["action"], "summary" => data["summary"], "status" => status,
         "status_label" => I18n.t("billie.response.proposal.#{status}"), "note" => I18n.t("billie.response.proposal.note")}
      when "clarification" then data.merge("title" => I18n.t("billie.response.clarification"))
      end
      {type: type, v: BLOCKS.fetch(type), data: out}
    end

    # The owner's execution decides: confirmed / cancelled / expired / failed / undone / awaiting_confirmation.
    # A foreign or deleted execution is not shown at all.
    def proposal_status(data, user)
      execution = user && BillieCommand::CommandExecution.owned_by(user).find_by(id: data["execution_id"])
      return unless execution
      status = PROPOSAL_STATUSES.fetch(execution.status, "expired")
      status = "expired" if status == "awaiting_confirmation" && execution.expires_at <= Time.current
      status
    end
  end
end
