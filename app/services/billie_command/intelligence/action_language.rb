require "bigdecimal"

module BillieCommand
  module Intelligence
    # The Structured Action Language "billie-actions/1" on the trusted side: the Ruby reading of
    # packages/billie-commands/src/intelligence/actionLanguage.ts. Plans are plain JSON (string-keyed
    # hashes, decimal strings for money); nothing here depends on ActiveRecord, so the contract moves to
    # another backend unchanged (docs/architecture/nl-intelligence-engine.md).
    #
    # An operation:
    #   {"ref" => "op2", "operation" => "credit_facility.create", "entity" => "credit_facility", "selected" => true,
    #    "fields" => {"credit_limit" => {"value" => "170000.00", "state" => "stated", "editable" => true}, ...},
    #    "relationships" => [{"type" => "draws_on", "target" => "op2"}], "depends_on" => ["op2"], "unknown" => [...]}
    #
    # On the billie-command/1.0 wire (Protocol.sanitize_plan allows arrays of flat string maps) an operation
    # travels flattened: see .flatten / .expand.
    module ActionLanguage
      LANGUAGE = "billie-actions/1"
      ENTITIES = %w[account credit_facility payment_instrument].freeze
      STATES = %w[stated inferred derived unknown edited].freeze
      MONEY_FIELDS = %w[balance credit_limit available_credit utilized_credit outstanding_balance].freeze
      FIELDS = %w[name institution account_type currency balance balance_date credit_limit available_credit utilized_credit outstanding_balance
        shared installments label settles_into settlement_mode last4].freeze
      EDITABLE = (FIELDS - %w[utilized_credit]).freeze
      DECIMAL = /\A-?\d{1,15}(?:\.\d{1,2})?\z/
      MAX_OPERATIONS = 12

      class Invalid < StandardError
        attr_reader :code

        def initialize(code)
          @code = code
          super
        end
      end

      module_function

      # ------------------------------------------------------------ money

      def to_minor(value)
        return nil if value.nil?
        clean = value.to_s.delete(",，").gsub(/\s/, "")
        return nil unless DECIMAL.match?(clean)
        (BigDecimal(clean) * 100).to_i
      end

      def from_minor(minor)
        sign = minor.negative? ? "-" : ""
        abs = minor.abs
        format("%s%d.%02d", sign, abs / 100, abs % 100)
      end

      # ------------------------------------------------------------ fields

      def field(value, state, note: nil)
        {"value" => (state == "unknown") ? nil : value, "state" => state, "editable" => state != "derived", "note" => note}.compact
      end

      def unknown(note: nil) = {"value" => nil, "state" => "unknown", "editable" => true, "note" => note}.compact

      # Utilized credit = limit − available, never the amount owed.
      def derive(op)
        return op unless op["entity"] == "credit_facility"
        limit = to_minor(op.dig("fields", "credit_limit", "value"))
        available = to_minor(op.dig("fields", "available_credit", "value"))
        utilized = if limit && available && available <= limit && available >= 0
          field(from_minor(limit - available), "derived", note: "utilized_not_owed")
        else
          unknown(note: "utilized_not_owed").merge("editable" => false)
        end
        op.merge("fields" => op["fields"].merge("utilized_credit" => utilized))
      end

      # ------------------------------------------------------------ edits (deterministic, no model)

      # edits: [{"ref" => "op2", "field" => "available_credit", "value" => "100000"}, {"ref" => "op3", "selected" => false}]
      def apply_edits(operations, edits)
        raise Invalid, "edits_invalid" unless edits.is_a?(Array) && edits.size <= 100
        edits.reduce(operations) do |ops, edit|
          raise Invalid, "edits_invalid" unless edit.is_a?(Hash) && ops.any? { |op| op["ref"] == edit["ref"] }
          if edit.key?("selected")
            raise Invalid, "edits_invalid" unless [true, false].include?(edit["selected"])
            set_selected(ops, edit["ref"], edit["selected"])
          else
            name = edit["field"].to_s
            raise Invalid, "edits_invalid" unless EDITABLE.include?(name) && edit["value"].is_a?(String) && edit["value"].length <= 120
            edit_field(ops, edit["ref"], name, edit["value"])
          end
        end
      end

      def edit_field(operations, ref, name, value)
        operations.map do |op|
          next op unless op["ref"] == ref
          current = op.dig("fields", name)
          next op if current && current["editable"] == false
          text = value.strip
          note = current&.dig("note")
          next_field = text.empty? ? unknown(note: note) : {"value" => text, "state" => "edited", "editable" => true, "note" => note}.compact
          unknown_list = text.empty? ? (Array(op["unknown"]) | [name]) : Array(op["unknown"]) - [name]
          derive(op.merge("fields" => op["fields"].merge(name => next_field), "unknown" => unknown_list))
        end
      end

      def set_selected(operations, ref, selected)
        affected = selected ? prerequisites(operations, ref) : dependents(operations, ref)
        affected << ref
        operations.map { |op| affected.include?(op["ref"]) ? op.merge("selected" => selected) : op }
      end

      def dependents(operations, ref)
        found = Set.new
        frontier = [ref]
        until frontier.empty?
          frontier = operations.select { |op| !found.include?(op["ref"]) && (Array(op["depends_on"]) & frontier).any? }.map { |op| op["ref"] }
          found.merge(frontier)
        end
        found
      end

      def prerequisites(operations, ref)
        by_ref = operations.index_by { |op| op["ref"] }
        found = Set.new
        visit = ->(r) { Array(by_ref[r]&.dig("depends_on")).each { |d| visit.call(d) if found.add?(d) } }
        visit.call(ref)
        found
      end

      # ------------------------------------------------------------ validation

      def issues(operations, required: ->(_operation) { [] })
        list = []
        refs = operations.map { |op| op["ref"] }.to_set
        selected = operations.select { |op| op["selected"] }.map { |op| op["ref"] }.to_set
        operations.each do |op|
          (Array(op["depends_on"]) + Array(op["relationships"]).map { |r| r["target"] }).each { |t| list << {ref: op["ref"], code: "unknown_reference"} unless refs.include?(t) }
          next unless op["selected"]
          Array(op["depends_on"]).each { |d| list << {ref: op["ref"], code: "dependency_not_selected"} unless selected.include?(d) }
          required.call(op["operation"]).each { |name| list << {ref: op["ref"], field: name, code: "required"} if op.dig("fields", name, "value").blank? }
          op["fields"].each do |name, f|
            next if f["value"].nil?
            list << {ref: op["ref"], field: name, code: "amount"} if MONEY_FIELDS.include?(name) && to_minor(f["value"]).nil?
            list << {ref: op["ref"], field: name, code: "currency"} if name == "currency" && !f["value"].match?(/\A[A-Z]{3}\z/)
          end
          next unless op["entity"] == "credit_facility"
          limit = to_minor(op.dig("fields", "credit_limit", "value"))
          available = to_minor(op.dig("fields", "available_credit", "value"))
          list << {ref: op["ref"], field: "credit_limit", code: "negative"} if limit&.negative?
          list << {ref: op["ref"], field: "available_credit", code: "available_exceeds_limit"} if limit && available && available > limit
        end
        list
      end

      # ------------------------------------------------------------ wire projection (billie-command/1.0 items)

      # A flat string map per operation, so it survives Protocol.sanitize_plan (no nested hashes).
      def flatten(operations)
        operations.map do |op|
          values = op["fields"].transform_values { |f| f["value"] }.compact
          states = op["fields"].map { |name, f| "#{name}:#{f["state"]}" }.join(",")
          settles = Array(op["relationships"]).find { |r| r["type"] == "settles_into" }
          values.merge("ref" => op["ref"], "operation" => op["operation"], "entity" => op["entity"], "selected" => op["selected"].to_s,
            "depends_on" => Array(op["depends_on"]).join(","), "unknown" => Array(op["unknown"]).join(","), "states" => states,
            "relationships" => Array(op["relationships"]).map { |r| "#{r["type"]}:#{r["target"]}" }.join(","),
            "settlement" => settles ? "#{settles.dig("detail", "currency")}:#{settles.dig("detail", "mode")}" : nil).compact
        end
      end

      # Untrusted items → validated operations. Unknown keys are dropped; every value is re-checked here and
      # again (financially) when the rows reach Finance::AccountCapture.
      def expand(items)
        raise Invalid, "operations_invalid" unless items.is_a?(Array) && items.all?(Hash) && items.size.between?(1, MAX_OPERATIONS)
        ops = items.map do |item|
          entity = item["entity"].to_s
          raise Invalid, "operations_invalid" unless ENTITIES.include?(entity) && item["ref"].to_s.match?(/\Aop\d{1,2}\z/)
          states = item["states"].to_s.split(",").to_h { |pair| pair.split(":", 2) }.select { |name, state| FIELDS.include?(name) && STATES.include?(state) }
          fields = (FIELDS & (item.keys | states.keys)).to_h do |name|
            value = item[name].is_a?(String) ? item[name].strip.first(120).presence : nil
            state = states[name] || (value ? "stated" : "unknown")
            state = "unknown" if value.nil?
            [name, {"value" => value, "state" => state, "editable" => name != "utilized_credit"}]
          end
          relationships = item["relationships"].to_s.split(",").filter_map do |pair|
            type, target = pair.split(":", 2)
            {"type" => type, "target" => target} if %w[draws_on settles_into linked_to].include?(type) && target.to_s.match?(/\Aop\d{1,2}\z/)
          end
          if (settlement = item["settlement"].to_s.match(/\A([A-Z]{3}):(partial|full)\z/))
            relationships.each { |r| r["detail"] = {"currency" => settlement[1], "mode" => settlement[2]} if r["type"] == "settles_into" }
          end
          derive({"ref" => item["ref"], "operation" => operation_for(entity), "entity" => entity, "selected" => item["selected"] != "false",
                  "fields" => fields, "relationships" => relationships, "depends_on" => item["depends_on"].to_s.split(",").select { |r| r.match?(/\Aop\d{1,2}\z/) },
                  "unknown" => item["unknown"].to_s.split(",").map(&:strip).reject(&:empty?).first(20)})
        end
        raise Invalid, "operations_invalid" unless ops.map { |op| op["ref"] }.uniq.size == ops.size
        ops
      end

      ENTITY_OPERATIONS = {"account" => "account.create", "credit_facility" => "credit_facility.create", "payment_instrument" => "payment_instrument.create"}.freeze

      def operation_for(entity) = ENTITY_OPERATIONS.fetch(entity)
      def operation_for_inverse(operation) = ENTITY_OPERATIONS.key(operation)

      # ------------------------------------------------------------ persistence rows (Finance::AccountCapture)

      # The SELECTED operations folded into AccountCapture rows: cards ride on the credit line they draw on.
      def capture_rows(operations)
        problems = issues(operations, required: ->(operation) { REQUIRED.fetch(operation, []) })
        raise Invalid, problems.first[:code] if problems.any?
        chosen = operations.select { |op| op["selected"] }
        value = ->(op, name) { op.dig("fields", name, "value").to_s }
        chosen.reject { |op| op["entity"] == "payment_instrument" }.map do |op|
          row = {"name" => value.call(op, "name"), "type" => value.call(op, "account_type").presence || ((op["entity"] == "credit_facility") ? "credit_card" : "other"),
                 "currency" => value.call(op, "currency"), "institution" => value.call(op, "institution"), "last4" => value.call(op, "last4"), "amount" => "", "date" => ""}
          evidence_fields = {
            "name" => "name", "type" => "account_type", "currency" => "currency", "institution" => "institution", "last4" => "last4",
            "amount" => (op["entity"] == "credit_facility") ? "outstanding_balance" : "balance", "date" => "balance_date"
          }
          row["origins"] = evidence_fields.transform_values do |field|
            case op.dig("fields", field, "state")
            when "stated" then "text"
            when "derived", "inferred" then "suggested"
            when "edited" then "edited"
            else "unknown"
            end
          end
          if op["entity"] == "credit_facility"
            owed = value.call(op, "outstanding_balance")
            cards = chosen.select { |c| c["entity"] == "payment_instrument" && Array(c["depends_on"]).include?(op["ref"]) }
            row["amount"] = owed
            row["date"] = owed.present? ? value.call(op, "balance_date") : ""
            row["credit_limit"] = value.call(op, "credit_limit") if value.call(op, "credit_limit").present?
            row["available_credit"] = value.call(op, "available_credit") if value.call(op, "available_credit").present?
            row["shared_credit"] = "true" if value.call(op, "shared") == "true" || cards.size > 1
            row["installments"] = "true" if value.call(op, "installments") == "true"
            if cards.any?
              row["cards"] = cards.map do |c|
                {"currency" => value.call(c, "currency"), "label" => value.call(c, "label"), "settles_into" => value.call(c, "settles_into").presence,
                 "settlement_mode" => value.call(c, "settles_into").present? ? (value.call(c, "settlement_mode").presence || "full") : nil, "last4" => value.call(c, "last4").presence}.compact
              end
            end
          else
            amount = value.call(op, "balance")
            row["amount"] = amount
            row["date"] = amount.present? ? value.call(op, "balance_date") : ""
          end
          row
        end
      end

      REQUIRED = {"account.create" => %w[name account_type currency], "credit_facility.create" => %w[name currency], "payment_instrument.create" => %w[currency]}.freeze
    end
  end
end
