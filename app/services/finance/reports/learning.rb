module Finance
  module Reports
    # Reports 2.0 learning loop (docs/architecture/reports-2.md §Learning). Four template scopes:
    #   1. System templates — packages/reporting/registry/templates.json (Registry).
    #   2. Personal templates — Finance::ReportDefinition kind "template" the person saved.
    #   3. Learned personal templates — Finance::ReportDefinition origin "learned": created only from an explicit
    #      approval (saving or a thumbs-up) of a report that natural language produced, and only after the same
    #      request (by fingerprint) has been resolved at least LEARN_AFTER times. Exports and opens are implicit
    #      and never approve anything.
    #   4. Validated global template candidates — not created: cross-user learning is intentionally off
    #      (BILLIE_COMMAND_CROSS_USER_LEARNING; owner decision 2026-12-03). `global_candidates_enabled?` is the
    #      single switch, and nothing private (filters, ids, titles, text) would ever be part of a candidate.
    # Learned configurations feed Level 0 of the deterministic resolver (`learned_configurations`).
    module Learning
      LEARN_AFTER = 2

      module_function

      def fingerprint(text)
        normalized = text.to_s.unicode_normalize(:nfkc).downcase.gsub(/[[:punct:]]+/, " ").squish
        normalized.empty? ? nil : Digest::SHA256.hexdigest(normalized)
      end

      # Never raises: a learning signal must not break the request that produced it.
      def record(user, signal, platform: "web", **attrs)
        ReportSignal.create!(user: user, signal: signal, platform: platform, **attrs.slice(:template_key, :report_uuid, :visualization, :format, :request_fingerprint, :level, :capability))
      rescue ActiveRecord::ActiveRecordError, ArgumentError => error
        Rails.logger.warn("reports.learning signal dropped: #{error.class}")
        nil
      end

      # Explicit approval of an NL-produced definition: keep it as a learned personal template when the request
      # has recurred. Returns the learned definition or nil.
      def approve(user, definition_json:, request_text:, platform: "web")
        print = fingerprint(request_text)
        return nil unless print && definition_json.is_a?(Hash) && DefinitionValidator.call(definition_json).ok?
        record(user, "feedback_positive", platform: platform, request_fingerprint: print)
        return nil if ReportSignal.for_user(user).where(request_fingerprint: print).where.not(signal: "unsupported_request").count < LEARN_AFTER
        existing = ReportDefinition.for_user(user).live.where(origin: "learned").find { |row| row.definition.dig("origin", "command") == print }
        return existing if existing
        learned = definition_json.deep_dup.merge("origin" => {"kind" => "learned", "level" => 0, "command" => print})
        ReportDefinition.create!(user: user, kind: "template", status: "saved", origin: "learned", title: learned["title"].to_s.first(160).presence || "Learned report",
          schema_version: ReportDefinition::SCHEMA_VERSION, definition: learned)
      end

      # Learned configurations for the resolver's Level 0, matched by request fingerprint (never by raw text).
      def learned_configurations(user)
        ReportDefinition.for_user(user).live.where(origin: "learned").limit(200).map do |row|
          {"id" => row.uuid, "fingerprint" => row.definition.dig("origin", "command"), "definition" => row.definition}
        end
      end

      def global_candidates_enabled? = false # owner decision 2026-12-03: stays off even if the env switch is set
    end
  end
end
