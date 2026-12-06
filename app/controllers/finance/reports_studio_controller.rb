module Finance
  # Reports 2.0 Studio JSON endpoints (config/routes/reports_studio.rb; docs/architecture/reports-2.md) used
  # by the web bundle's ReportsBackend (clients/universal/web/reportsBackend.ts). Every action is scoped
  # to current_user: another person's uuid is simply not found (404). JSON writes go through the
  # application's CSRF protection (the bundle sends X-CSRF-Token). Keys are camelCase to match the
  # TypeScript contracts in clients/universal/src/reports/backend.ts.
  #
  # Preferences are stored in the person's existing per-user settings document,
  # finance_profiles.assistant_state, under one key (PREFERENCES_KEY). That jsonb is the only per-user
  # settings store the site has; Finance::AssistantFeedback.portable never exports unknown keys, so
  # this key never reaches the desktop assistant-preferences sync.
  class ReportsStudioController < BaseController
    PREFERENCES_KEY = "reports_studio_preferences".freeze
    PRESETS = %w[this_month last_month last_3_months last_6_months last_12_months year_to_date last_year all_time custom].freeze
    COMPARISONS = %w[none previous_period previous_year].freeze
    SECTIONS = %w[executive_summary income_expense income_sources spending_composition cash_flow_history
      net_worth_history assets_liabilities budget_vs_actual recurring_expenses major_changes merchant_analysis
      transaction_register data_quality].freeze
    MAX_YEARS = 20
    MAX_BODY = 5.megabytes
    UUID = /\A[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z/i

    class Invalid < StandardError; end

    before_action :refuse_oversized_body
    rescue_from Invalid, ActionController::ParameterMissing, JSON::ParserError do |error|
      render json: {error: "invalid", detail: error.message.to_s.first(200)}, status: :unprocessable_entity
    end
    rescue_from ActiveRecord::RecordNotFound do
      render json: {error: "not_found"}, status: :not_found
    end

    # GET /app/reports/facts?start=YYYY-MM-DD&end=YYYY-MM-DD (start optional = all available history,
    # bounded to MAX_YEARS before end).
    def facts
      finish = parse_date!(params[:end], "end")
      start = params[:start].present? ? parse_date!(params[:start], "start") : nil
      raise Invalid, "start after end" if start && start > finish
      raise Invalid, "end too far in the future" if finish > finance_today.next_year
      earliest = finish.years_ago(MAX_YEARS)
      raise Invalid, "range longer than #{MAX_YEARS} years" if start && start < earliest
      start ||= earliest
      return render(json: {error: "unavailable"}, status: :service_unavailable) unless defined?(Finance::Reports::FactProvider)

      facts = Finance::Reports::FactProvider.new(user: current_user, start_date: start, end_date: finish, today: finance_today).to_h
      render json: facts
    end

    def preferences
      render json: {preferences: @profile.assistant_state[PREFERENCES_KEY]}
    end

    def update_preferences
      clean = clean_preferences(body.fetch("preferences", body))
      @profile.with_lock do
        @profile.update!(assistant_state: @profile.assistant_state.merge(PREFERENCES_KEY => clean))
      end
      render json: {preferences: clean}
    end

    def saved_index
      render json: {reports: definitions.live.recent_first.limit(500).map { |row| saved_json(row) }}
    end

    def saved_create
      input = body
      row = definitions.new(saved_attributes(input))
      uuid = input["uuid"].to_s
      row.uuid = (uuid.match?(UUID) && !ReportDefinition.exists?(uuid: uuid.downcase)) ? uuid.downcase : SecureRandom.uuid
      row.definition = row.definition.merge("id" => row.uuid) if row.definition.is_a?(Hash)
      row.save!
      render json: {report: saved_json(row)}, status: :created
    rescue ActiveRecord::RecordInvalid => error
      render json: {error: "invalid", detail: error.record.errors.full_messages.first(5)}, status: :unprocessable_entity
    end

    def saved_update
      row = definitions.live.find_by!(uuid: params[:uuid].to_s.downcase)
      input = body
      raise Invalid, "revision required" unless input["revision"].is_a?(Integer)
      return render(json: {error: "conflict", report: saved_json(row)}, status: :conflict) if input["revision"] != row.lock_version

      row.assign_attributes(saved_attributes(input, partial: true))
      row.definition = row.definition.merge("id" => row.uuid) if row.definition.is_a?(Hash)
      row.lock_version = input["revision"]
      row.save!
      render json: {report: saved_json(row)}
    rescue ActiveRecord::StaleObjectError
      render json: {error: "conflict", report: saved_json(definitions.find_by!(uuid: params[:uuid].to_s.downcase))}, status: :conflict
    rescue ActiveRecord::RecordInvalid => error
      render json: {error: "invalid", detail: error.record.errors.full_messages.first(5)}, status: :unprocessable_entity
    end

    def saved_destroy
      definitions.live.find_by!(uuid: params[:uuid].to_s.downcase).soft_delete!
      head :no_content
    end

    def snapshots_index
      rows = snapshots.recent_first.limit(500)
        .select(:id, :uuid, :report_definition_id, :title, :period_start, :period_end, :currency, :calculation_version, :generated_at)
      reports = definitions.where(id: rows.map(&:report_definition_id).compact).pluck(:id, :uuid).to_h
      render json: {snapshots: rows.map { |row| snapshot_summary(row, reports[row.report_definition_id]) }}
    end

    def snapshots_show
      row = snapshots.find_by!(uuid: params[:uuid].to_s.downcase)
      report_uuid = row.report_definition_id && definitions.where(id: row.report_definition_id).pick(:uuid)
      render json: {snapshot: snapshot_summary(row, report_uuid).merge(definition: row.definition, result: row.result)}
    end

    def snapshots_create
      input = body
      definition = definition_param!(input["definition"])
      result = input["result"]
      raise Invalid, "result" unless result.is_a?(Hash) && result["schema"] == "billie-report-result/1"
      period = result["period"].is_a?(Hash) ? result["period"] : {}
      report = input["reportUuid"].present? ? definitions.live.find_by!(uuid: input["reportUuid"].to_s.downcase) : nil
      row = snapshots.create!(
        report_definition: report, title: text!(input["title"], 160), definition: definition, result: result,
        period_start: period["start"].present? ? parse_date!(period["start"], "period.start") : nil,
        period_end: parse_date!(period["end"], "period.end"), currency: result["currency"].to_s,
        calculation_version: result["calculationVersion"].to_s, facts_digest: result["factsDigest"].to_s,
        exchange_rates: Array(result["exchangeRates"]).first(2000), generated_at: parse_time!(result["generatedAt"])
      )
      render json: {snapshot: snapshot_summary(row, report&.uuid)}, status: :created
    rescue ActiveRecord::RecordInvalid => error
      render json: {error: "invalid", detail: error.record.errors.full_messages.first(5)}, status: :unprocessable_entity
    end

    # Snapshots are immutable: deleting one first detaches the export history that referenced it (the
    # history itself is kept), then removes the row without loading it as a writable record.
    def snapshots_destroy
      row = snapshots.find_by!(uuid: params[:uuid].to_s.downcase)
      ReportSnapshot.transaction do
        ReportExport.where(user_id: current_user.id, report_snapshot_id: row.id).update_all(report_snapshot_id: nil)
        ReportSnapshot.where(user_id: current_user.id, id: row.id).delete_all
      end
      head :no_content
    end

    def exports_index
      rows = ReportExport.for_user(current_user).recent_first.limit(500)
      reports = definitions.where(id: rows.map(&:report_definition_id).compact).pluck(:id, :uuid).to_h
      snaps = snapshots.where(id: rows.map(&:report_snapshot_id).compact).pluck(:id, :uuid).to_h
      render json: {exports: rows.map { |row| export_json(row, reports[row.report_definition_id], snaps[row.report_snapshot_id]) }}
    end

    # Metadata only: the file itself never reaches the server.
    def exports_create
      input = body
      report = input["reportUuid"].present? ? definitions.find_by!(uuid: input["reportUuid"].to_s.downcase) : nil
      snapshot = input["snapshotUuid"].present? ? snapshots.find_by!(uuid: input["snapshotUuid"].to_s.downcase) : nil
      sha = input["sha256"].presence
      row = ReportExport.create!(
        user: current_user, report_definition: report, report_snapshot: snapshot, title: text!(input["title"], 160),
        format: input["format"].to_s, scope: input["scope"].presence || "report", block_key: input["blockKey"].presence&.to_s&.first(64),
        filename: text!(input["filename"], 200), byte_size: input["byteSize"].is_a?(Integer) ? input["byteSize"] : nil,
        sha256: sha&.to_s&.downcase, status: input["status"].to_s, platform: "web"
      )
      render json: {export: export_json(row, report&.uuid, snapshot&.uuid)}, status: :created
    rescue ActiveRecord::RecordInvalid => error
      render json: {error: "invalid", detail: error.record.errors.full_messages.first(5)}, status: :unprocessable_entity
    end

    private

    # The studio never shows the dashboard balance summary, so skip BalanceSync on these JSON calls.
    def load_finance_profile
      @profile = Profile.find_or_create_by!(user: current_user)
    end

    def refuse_oversized_body
      head 413 if request.content_length.to_i > MAX_BODY
    end

    def definitions = ReportDefinition.for_user(current_user)
    def snapshots = ReportSnapshot.for_user(current_user)

    def body
      @body ||= begin
        parsed = request.request_parameters
        parsed = JSON.parse(request.raw_post) if parsed.blank? && request.raw_post.present?
        raise Invalid, "body" unless parsed.is_a?(Hash)
        parsed.deep_dup.to_h
      end
    end

    def parse_date!(value, name)
      text = value.to_s
      raise Invalid, name unless text.match?(/\A\d{4}-\d{2}-\d{2}\z/)
      Date.iso8601(text)
    rescue Date::Error
      raise Invalid, name
    end

    def parse_time!(value)
      Time.iso8601(value.to_s)
    rescue ArgumentError
      raise Invalid, "generatedAt"
    end

    def text!(value, max)
      text = value.to_s.strip
      raise Invalid, "text" if text.empty? || text.length > max || text.match?(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/)
      text
    end

    def clean_preferences(input)
      raise Invalid, "preferences" unless input.is_a?(Hash)
      period = input["period"]
      raise Invalid, "period" unless period.is_a?(Hash) && PRESETS.include?(period["preset"])
      clean_period = {"preset" => period["preset"]}
      if period["preset"] == "custom"
        start = parse_date!(period["start"], "period.start")
        finish = parse_date!(period["end"], "period.end")
        raise Invalid, "period" if start > finish || start < finish.years_ago(MAX_YEARS)
        clean_period["start"] = start.iso8601
        clean_period["end"] = finish.iso8601
      end
      raise Invalid, "comparison" unless COMPARISONS.include?(input["comparison"])
      currency = input["currency"]
      raise Invalid, "currency" unless currency == "base" || currency.to_s.match?(/\A[A-Z]{3}\z/)
      hidden = input["hiddenSections"] || []
      raise Invalid, "hiddenSections" unless hidden.is_a?(Array) && hidden.all? { |id| SECTIONS.include?(id) }
      {"period" => clean_period, "comparison" => input["comparison"], "currency" => currency, "hiddenSections" => hidden.uniq}
    end

    def saved_attributes(input, partial: false)
      attrs = {}
      attrs[:definition] = definition_param!(input["definition"]) if !partial || input.key?("definition")
      attrs[:title] = text!(input["title"], 160) if !partial || input.key?("title")
      %w[kind status origin].each do |key|
        attrs[key.to_sym] = input[key].to_s if input.key?(key) || !partial
      end
      attrs[:template_key] = input["templateKey"].presence&.to_s&.first(64) if !partial || input.key?("templateKey")
      if attrs[:definition]
        attrs[:schema_version] = attrs[:definition]["schema"]
        template = attrs[:definition]["template"]
        attrs[:template_version] = template["version"] if template.is_a?(Hash) && template["version"].is_a?(Integer)
      end
      attrs
    end

    # Finance::Reports::DefinitionValidator (workstream F) is authoritative when it is loaded; until then
    # a minimal structural check keeps obviously malformed or oversized documents out.
    def definition_param!(value)
      raise Invalid, "definition" unless value.is_a?(Hash)
      raise Invalid, "definition too large" if value.to_json.bytesize > ReportDefinition::MAX_BYTES
      validator = definition_validator
      if validator
        outcome = validator.call(value)
        ok = if outcome.respond_to?(:ok?)
          outcome.ok?
        else
          (outcome.is_a?(Hash) ? (outcome[:ok] || outcome["ok"]) : outcome)
        end
        raise Invalid, "definition" unless ok
      else
        raise Invalid, "definition" unless minimal_definition?(value)
      end
      value
    end

    def definition_validator
      return nil unless defined?(Finance::Reports::DefinitionValidator)
      klass = Finance::Reports::DefinitionValidator
      if klass.respond_to?(:validate) then ->(value) { klass.validate(value) }
      elsif klass.respond_to?(:call) then ->(value) { klass.call(value) }
      end
    end

    def minimal_definition?(value)
      value["schema"] == ReportDefinition::SCHEMA_VERSION && value["title"].is_a?(String) && value["title"].strip.present? &&
        value["title"].length <= 160 && value["period"].is_a?(Hash) && PRESETS.include?(value["period"]["preset"]) &&
        COMPARISONS.include?(value["comparison"]) && value["filters"].is_a?(Array) && value["blocks"].is_a?(Array) &&
        value["blocks"].length <= 40 && value["blocks"].all? { |block| block.is_a?(Hash) && block["id"].is_a?(String) && block["type"].is_a?(String) }
    end

    def saved_json(row)
      {uuid: row.uuid, kind: row.kind, status: row.status, title: row.title, origin: row.origin, templateKey: row.template_key,
       definition: row.definition, revision: row.lock_version, updatedAt: row.updated_at.iso8601(3),
       lastOpenedAt: row.last_opened_at&.iso8601(3)}
    end

    def snapshot_summary(row, report_uuid)
      {uuid: row.uuid, reportUuid: report_uuid, title: row.title, periodStart: row.period_start&.iso8601, periodEnd: row.period_end.iso8601,
       currency: row.currency, calculationVersion: row.calculation_version, generatedAt: row.generated_at.iso8601(3)}
    end

    def export_json(row, report_uuid, snapshot_uuid)
      {uuid: row.uuid, title: row.title, format: row.format, scope: row.scope, filename: row.filename, byteSize: row.byte_size,
       status: row.status, reportUuid: report_uuid, snapshotUuid: snapshot_uuid, createdAt: row.created_at.iso8601(3)}
    end
  end
end
