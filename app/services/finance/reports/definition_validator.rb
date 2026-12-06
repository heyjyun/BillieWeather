module Finance
  module Reports
    # Faithful Ruby mirror of packages/reporting/src/studio/validate.ts (validateDefinition and
    # compatibilityIssues). Every Report Definition the server stores, runs or returns — saved by a person,
    # synced from a desktop app, or produced by the BAIE layer — goes through .call. Same inputs give the same
    # ok flag and the same issues (path, code, params) as the TypeScript validator: the shared fixtures in
    # packages/reporting/fixtures/validation/cases.json are run by both suites. Never raises.
    #
    # Lengths are measured in UTF-16 code units, like JavaScript's String#length, so the limits agree.
    module DefinitionValidator
      REPORT_SCHEMA = "billie-report/1".freeze
      LIMITS = {
        blocks: 40, metrics_per_query: 8, dimensions_per_query: 2, filters_per_query: 12, filter_values: 200,
        title_length: 160, text_length: 8000, top_n: 100, transaction_rows: 10_000, definition_bytes: 262_144,
        custom_range_days: 366 * 20
      }.freeze
      SECTIONS = %w[executive_summary income_expense income_sources spending_composition cash_flow_history net_worth_history
        assets_liabilities budget_vs_actual recurring_expenses major_changes merchant_analysis transaction_register data_quality].freeze
      PRESETS = %w[this_month last_month last_3_months last_6_months last_12_months year_to_date last_year all_time custom].freeze
      COMPARISONS = %w[none previous_period previous_year].freeze
      GRANULARITIES = %w[day week month quarter year].freeze
      ISO_DATE = /\A\d{4}-\d{2}-\d{2}\z/
      BLOCK_ID = /\A[a-z0-9][a-z0-9_-]{0,63}\z/i
      CURRENCY = /\A[A-Z]{3}\z/
      CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/
      # What JavaScript's String#trim removes.
      JS_BLANK = /\A[\s\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]*\z/

      Issue = Data.define(:path, :code, :params) do
        def initialize(path:, code:, params: nil) = super
        def to_h = {"path" => path, "code" => code}.tap { |h| h["params"] = params.transform_keys(&:to_s) if params }
      end

      Result = Data.define(:ok, :issues) do
        def ok? = ok
        def codes = issues.map(&:code)
        def as_json(*) = {"ok" => ok, "issues" => issues.map(&:to_h)}
      end

      module_function

      def call(input)
        issues = []
        return Result.new(ok: false, issues: [Issue.new(path: "$", code: "not_an_object")]) unless input.is_a?(Hash)
        input = input.deep_stringify_keys
        size = begin
          js_length(JSON.generate(input))
        rescue JSON::GeneratorError, EncodingError
          return Result.new(ok: false, issues: [Issue.new(path: "$", code: "not_serializable")])
        end
        issues << issue("$", "too_large") if size > LIMITS[:definition_bytes]
        issues << issue("$.schema", "unsupported_schema") unless input["schema"] == REPORT_SCHEMA
        issues << issue("$.title", "invalid_title") if !plain_text?(input["title"], LIMITS[:title_length]) || JS_BLANK.match?(input["title"])
        issues << issue("$.description", "invalid_text") if input.key?("description") && !plain_text?(input["description"], 1000)
        period = input["period"]
        if !period.is_a?(Hash) || !PRESETS.include?(period["preset"])
          issues << issue("$.period", "invalid_period")
        elsif period["preset"] == "custom"
          if !valid_date?(period["start"]) || !valid_date?(period["end"]) || period["start"] > period["end"]
            issues << issue("$.period", "invalid_custom_range")
          elsif (Date.iso8601(period["end"]) - Date.iso8601(period["start"])).to_i > LIMITS[:custom_range_days]
            issues << issue("$.period", "range_too_long")
          end
        end
        issues << issue("$.comparison", "invalid_comparison") unless COMPARISONS.include?(input["comparison"])
        issues << issue("$.currency", "invalid_currency") if input["currency"] != "base" && !(input["currency"].is_a?(String) && CURRENCY.match?(input["currency"]))
        validate_filters(input["filters"], "$.filters", issues, present: input.key?("filters"))
        issues << issue("$.filters", "invalid_filters") unless input["filters"].is_a?(Array)
        if input["blocks"].is_a?(Array)
          issues << issue("$.blocks", "too_many_blocks") if input["blocks"].length > LIMITS[:blocks]
          ids = Set.new
          input["blocks"].each_with_index { |block, i| validate_block(block, "$.blocks[#{i}]", issues, ids) }
        else
          issues << issue("$.blocks", "invalid_blocks")
        end
        if input.key?("template") && (!input["template"].is_a?(Hash) || !input["template"]["id"].is_a?(String) || !integer?(input["template"]["version"]))
          issues << issue("$.template", "invalid_template_ref")
        end
        Result.new(ok: issues.empty?, issues: issues)
      rescue => error
        Rails.logger.warn("[reports] definition validation failed: #{error.class}")
        Result.new(ok: false, issues: [Issue.new(path: "$", code: "invalid_definition")])
      end

      def valid?(input) = call(input).ok

      # Visualization compatibility (registry rules). Issue codes; empty = compatible.
      def compatibility_issues(query, spec)
        viz = Registry.visualization(spec.is_a?(Hash) ? spec["type"] : nil)
        return ["unknown_visualization"] unless viz
        rules_for(viz, query, spec)
      end

      def rules_for(viz, query, spec)
        issues = []
        dims = Array(query["dimensions"])
        metric_ids = Array(query["metrics"])
        metrics = metric_ids.filter_map { |id| Registry.metric(id) }
        issues << "dimension_count" if dims.length < viz["dims"][0] || dims.length > viz["dims"][1]
        issues << "metric_count" if metric_ids.length < viz["metrics"][0] || metric_ids.length > viz["metrics"][1]
        primary = dims[0].is_a?(Hash) ? Registry.dimension(dims[0]["id"]) : nil
        issues << "needs_ordered_dimension" if viz["orderedPrimary"] && !primary&.dig("ordered")
        issues << "needs_daily_granularity" if viz["granularity"] && dig_dim(dims[0], "granularity") != viz["granularity"]
        units = metrics.map { |entry| entry["unit"] }.uniq
        options = spec["options"].is_a?(Hash) ? spec["options"] : {}
        normalized = options["normalize"].present? && options["normalize"] != "none"
        if viz["sameUnit"] && units.length > 1 && !(viz["normalizable"] && normalized)
          issues << (viz["normalizable"] ? "mixed_units_need_normalization" : "mixed_units")
        end
        if viz["composition"]
          ok = metrics.all? { |e| e["additive"] && e["kind"] != "balance" && (e["nonnegative"] || %w[total_spending total_income].include?(e["id"])) }
          issues << "composition_needs_nonnegative_parts" unless ok
          issues << "composition_overlapping_dimension" if dims[0] && Registry.dimension(dig_dim(dims[0], "id"))&.dig("multiValued")
          issues << "composition_over_time" if dig_dim(dims[0], "id") == "date"
        end
        issues << "stack_needs_additive_metric" if viz["additive"] && metrics.any? { |e| !e["additive"] }
        issues << "stack_overlapping_dimension" if viz["additive"] && dims[1] && Registry.dimension(dig_dim(dims[1], "id"))&.dig("multiValued")
        issues << "waterfall_needs_flow_metric" if viz["reconciles"] && metrics.any? { |e| !e["additive"] || e["kind"] == "balance" }
        issues << "scatter_needs_numeric_metrics" if viz["numericAxes"] && metrics.any? { |e| e["unit"].nil? }
        issues << "sankey_needs_category_or_account" if viz["flow"] && dims[0] && !%w[category account].include?(dig_dim(dims[0], "id"))
        if viz["id"] == "radar" && metrics.any? { |e| e["kind"] == "balance" } && metrics.any? { |e| e["kind"] != "balance" } && !normalized
          issues << "mixed_units_need_normalization"
        end
        issues
      end

      def dig_dim(ref, key) = ref.is_a?(Hash) ? ref[key] : nil

      def validate_dimension(ref, path, issues)
        unless ref.is_a?(Hash) && ref["id"].is_a?(String) && Registry.dimension(ref["id"])
          issues << issue(path, "unknown_dimension")
          return false
        end
        issues << issue(path, "invalid_granularity") if ref.key?("granularity") && (ref["id"] != "date" || !GRANULARITIES.include?(ref["granularity"]))
        issues << issue(path, "invalid_level") if ref.key?("level") && (ref["id"] != "category" || ![1, 2, "leaf"].include?(ref["level"]))
        true
      end

      def validate_filters(filters, path, issues, present:)
        return unless present
        if !filters.is_a?(Array) || filters.length > LIMITS[:filters_per_query]
          issues << issue(path, "too_many_filters")
          return
        end
        filters.each_with_index do |filter, i|
          p = "#{path}[#{i}]"
          unless filter.is_a?(Hash) && filter["dimension"].is_a?(String) && Registry.dimension(filter["dimension"])
            issues << issue(p, "unknown_dimension")
            next
          end
          issues << issue(p, "invalid_operator") unless %w[in not_in].include?(filter["op"])
          values = filter["values"]
          unless values.is_a?(Array) && !values.empty? && values.length <= LIMITS[:filter_values] && values.all? { |v| plain_text?(v, 200) }
            issues << issue(p, "invalid_filter_values")
          end
        end
      end

      def validate_query(query, path, issues)
        unless query.is_a?(Hash)
          issues << issue(path, "invalid_query")
          return false
        end
        metrics = query["metrics"]
        if !metrics.is_a?(Array) || metrics.length > LIMITS[:metrics_per_query]
          issues << issue("#{path}.metrics", "invalid_metrics")
        else
          metrics.each_with_index do |id, i|
            issues << issue("#{path}.metrics[#{i}]", "unknown_metric", id: js_string(id)) unless id.is_a?(String) && Registry.metric(id)
          end
        end
        dims = query["dimensions"]
        if !dims.is_a?(Array) || dims.length > LIMITS[:dimensions_per_query]
          issues << issue("#{path}.dimensions", "too_many_dimensions")
        else
          dims.each_with_index { |ref, i| validate_dimension(ref, "#{path}.dimensions[#{i}]", issues) }
        end
        validate_filters(query["filters"], "#{path}.filters", issues, present: query.key?("filters"))
        if query.key?("top")
          top = query["top"]
          unless top.is_a?(Hash) && integer?(top["n"]) && top["n"] >= 1 && top["n"] <= LIMITS[:top_n] && [true, false].include?(top["other"])
            issues << issue("#{path}.top", "invalid_top")
          end
        end
        if query.key?("sort")
          sort = query["sort"]
          sort_valid = sort.is_a?(Hash) && %w[label value].include?(sort["by"]) && %w[asc desc].include?(sort["direction"]) && (!sort.key?("metric") || Registry.metric(sort["metric"]))
          issues << issue("#{path}.sort", "invalid_sort") unless sort_valid
        end
        issues << issue("#{path}.comparison", "invalid_comparison") if query.key?("comparison") && ![true, false].include?(query["comparison"])
        true
      end

      def validate_block(block, path, issues, ids)
        return issues << issue(path, "invalid_block") unless block.is_a?(Hash) && block["type"].is_a?(String)
        if !block["id"].is_a?(String) || !BLOCK_ID.match?(block["id"])
          issues << issue("#{path}.id", "invalid_block_id")
        elsif ids.include?(block["id"])
          issues << issue("#{path}.id", "duplicate_block_id")
        else
          ids << block["id"]
        end
        %w[title description].each do |key|
          issues << issue("#{path}.#{key}", "invalid_text") if block.key?(key) && !plain_text?(block[key], LIMITS[:title_length] * 4)
        end
        issues << issue("#{path}.width", "invalid_width") if block.key?("width") && !%w[full half third].include?(block["width"])
        case block["type"]
        when "heading"
          issues << issue(path, "invalid_heading") if !plain_text?(block["text"], LIMITS[:title_length]) || ![1, 2, 3].include?(integral(block["level"]))
        when "text"
          issues << issue(path, "invalid_text") unless plain_text?(block["text"], LIMITS[:text_length])
        when "divider"
          nil
        when "metric"
          m = block["metrics"]
          issues << issue(path, "invalid_metrics") if !m.is_a?(Array) || m.empty? || m.length > 6 || !m.all? { |id| Registry.metric(id) }
        when "chart"
          if validate_query(block["query"], "#{path}.query", issues)
            viz = block["visualization"]
            if !viz.is_a?(Hash) || !Registry.visualization(viz["type"])
              issues << issue("#{path}.visualization", "unknown_visualization")
            else
              compatibility_issues(block["query"], viz).each { |code| issues << issue("#{path}.visualization", code, type: viz["type"]) }
            end
          end
        when "table"
          issues << issue(path, "invalid_metrics") if validate_query(block["query"], "#{path}.query", issues) && Array(block["query"]["metrics"]).length < 1
        when "pivot"
          if validate_query(block["query"], "#{path}.query", issues) && (Array(block["query"]["dimensions"]).length != 2 || Array(block["query"]["metrics"]).length != 1)
            issues << issue(path, "pivot_needs_two_dimensions_one_metric")
          end
        when "transactions"
          validate_filters(block["filters"], "#{path}.filters", issues, present: block.key?("filters"))
          limit = block["limit"]
          issues << issue("#{path}.limit", "invalid_limit") if !integer?(limit) || limit < 1 || limit > LIMITS[:transaction_rows]
        when "section"
          issues << issue("#{path}.section", "unknown_section") unless SECTIONS.include?(block["section"])
        when "ai_commentary"
          content = block["content"]
          if !content.nil? && (!content.is_a?(Hash) || !plain_text?(content["text"], LIMITS[:text_length]) || !%w[S2 S3].include?(content["layer"]))
            issues << issue(path, "invalid_commentary")
          end
        else
          issues << issue(path, "unknown_block_type", type: js_string(block["type"]))
        end
      end

      def issue(path, code, **params) = Issue.new(path: path, code: code, params: params.presence)

      def plain_text?(value, max) = value.is_a?(String) && js_length(value) <= max && !CONTROL.match?(value)

      # JavaScript Number.isInteger: 5 and 5.0 are integers, 5.5 is not.
      def integer?(value) = value.is_a?(Integer) || (value.is_a?(Float) && value.finite? && value == value.floor)

      def integral(value) = integer?(value) ? value.to_i : value

      def valid_date?(text)
        return false unless text.is_a?(String) && ISO_DATE.match?(text)
        Date.iso8601(text).iso8601 == text
      rescue Date::Error
        false
      end

      # String#length as JavaScript counts it (UTF-16 code units).
      def js_length(text) = text.encode(Encoding::UTF_16LE).bytesize / 2

      def js_string(value)
        case value
        when nil then "null"
        when String then value
        when Float then integer?(value) ? value.to_i.to_s : value.to_s
        when Array then value.map { |v| v.nil? ? "" : js_string(v) }.join(",")
        when Hash then "[object Object]"
        else value.to_s
        end
      end
    end
  end
end
