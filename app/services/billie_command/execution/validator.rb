module BillieCommand
  module Execution
    # Admits an untrusted plan step against the Registry: the command must be registered and available,
    # unknown parameters are dropped, every value is parsed to its declared type (decimal-safe, dates in
    # the person's time zone). Problems become per-field issues the panel can ask about; nothing here
    # resolves entities or touches records (handlers do, through EntityResolver).
    class Validator
      Step = Data.define(:command, :params, :issues, :ambiguities) do
        def issue_fields = issues.map { |issue| issue[:field] }
      end

      class Rejected < StandardError
        attr_reader :code

        def initialize(code)
          @code = code
          super
        end
      end

      def initialize(user:, context:)
        @user = user
        @context = context
        @available = Registry.available_for(user).map(&:id).to_set
      end

      def step(raw)
        command = Registry.fetch(raw["intent"])
        raise Rejected, "unsupported_command" unless command && @available.include?(command.id)
        params = {}
        issues = []
        raw["parameters"].each do |name, value|
          spec = command.param(name)
          next if spec.nil? || value.nil? || (value.is_a?(String) && value.strip.empty?)
          begin
            params[name] = coerce(spec, value)
          rescue Values::Invalid => error
            issues << {field: name, code: error.code}
          end
        end
        (raw["missing_fields"] & command.params.map(&:name)).each do |field|
          issues << {field: field, code: "missing"} unless params.key?(field) || issues.any? { |issue| issue[:field] == field }
        end
        if command.id == "transaction.batch_create"
          raw["missing_fields"].uniq.each do |field|
            match = /\Aitems\.(0|[1-9]\d?)\.account\z/.match(field)
            next unless match
            item = params["items"]&.at(match[1].to_i)
            issues << {field: field, code: "missing"} if item && item["account"].blank?
          end
        end
        command.required.each do |field|
          issues << {field: field, code: "missing"} unless params.key?(field) || issues.any? { |issue| issue[:field] == field }
        end
        Step.new(command: command, params: params, issues: issues, ambiguities: raw["ambiguities"])
      end

      private

      def coerce(spec, value)
        case spec.type
        when "decimal" then Values.decimal(spec.name, value)
        when "currency" then Values.currency(spec.name, value)
        when "date" then Values.date(spec.name, value, @context.today)
        when "period" then Values.period(spec.name, value, @context.today)
        when "integer" then Values.integer(spec.name, value, min: spec.min, max: spec.max)
        when "enum", "page"
          text = value.to_s.strip.downcase
          allowed = Array(spec.values)
          raise Values::Invalid.new(spec.name, "value_invalid") unless allowed.include?(text)
          text
        when "category" then Values.text(spec.name, value, max: spec.max, preserve_spelling: true)
        when "text", "account" then Values.text(spec.name, value, max: spec.max)
        when "items" then items(spec, value)
        when "budget_lines" then budget_lines(spec, value)
        when "operations"
          begin
            Intelligence::ActionLanguage.expand(value)
          rescue Intelligence::ActionLanguage::Invalid => error
            raise Values::Invalid.new(spec.name, error.code)
          end
        when "record_id"
          text = value.to_s.strip
          raise Values::Invalid.new(spec.name, "value_invalid") unless text.match?(/\A\d{1,18}\z/)
          text
        else raise Values::Invalid.new(spec.name, "value_invalid")
        end
      end

      # Plan lines of a whole-budget proposal (budget.plan_create): only the known string fields, bounded. Amounts,
      # percents, kinds and sources are validated by Finance::BudgetDrafts (System 0), never trusted here.
      BUDGET_LINE_FIELDS = {"label" => 100, "amount" => 20, "percent" => 10, "kind" => 20, "category" => 100, "source" => 20,
                            "provider" => 100, "retrieved_at" => 40, "note" => 300}.freeze

      def budget_lines(spec, value)
        raise Values::Invalid.new(spec.name, "items_invalid") unless value.is_a?(Array) && value.all?(Hash)
        raise Values::Invalid.new(spec.name, "items_too_many") if value.size > spec.max
        value.map do |line|
          line.each_with_object({}) do |(name, raw), out|
            limit = BUDGET_LINE_FIELDS[name.to_s]
            next if limit.nil? || !raw.is_a?(String) || raw.strip.empty?
            raise Values::Invalid.new(spec.name, "text_too_long") if raw.strip.length > limit
            out[name.to_s] = raw.strip
          end.tap { |row| raise Values::Invalid.new(spec.name, "items_invalid") unless row["label"] }
        end
      end

      def items(spec, value)
        raise Values::Invalid.new(spec.name, "items_invalid") unless value.is_a?(Array) && value.all?(Hash) && value.any?
        raise Values::Invalid.new(spec.name, "items_too_many") if value.size > spec.max
        create = Registry.fetch("transaction.create")
        value.map do |item|
          item.each_with_object({}) do |(name, raw), out|
            item_spec = create.param(name)
            next if item_spec.nil? || raw.blank?
            out[name] = coerce(item_spec, raw)
          end.tap do |row|
            raise Values::Invalid.new(spec.name, "items_amount_missing") unless row["amount"]
          end
        end
      end
    end
  end
end
