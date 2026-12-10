module OfficialAccountSync
  class Dataset
    class Referenced < Refused; end
    class MissingReference < Refused; end

    MAX_ROWS = 40_000
    TEMPLATE_FIELDS = %w[kind amount account_id to_account_id category merchant_name project_id note description].freeze
    TEMPLATE_REFS = {"account_id" => "accounts", "to_account_id" => "accounts", "project_id" => "projects"}.freeze
    def initialize(user)
      @user = user
      @key_cache = {}
    end

    def scope(name)
      model = Catalog::TABLES.fetch(name).model
      return model.where(bank_account_id: Finance::BankAccount.where(user_id: @user.id).select(:id)) if name == "currency_balances"
      model.where(user_id: @user.id)
    end

    def key_for(name, row)
      Catalog::TABLES.fetch(name).keys.map { |key| row.fetch(key) }
    end

    def validate_incoming!(groups)
      remaining = MAX_ROWS
      Catalog.selection(groups.keys).each do |name|
        rows = groups.fetch(name)
        raise Refused, "Invalid or oversized dataset." unless rows.is_a?(Array) && rows.size <= remaining
        remaining -= rows.size
        spec = Catalog::TABLES.fetch(name)
        rows.each do |row|
          raise Refused, "Unknown business fields." unless row.is_a?(Hash) && Catalog.accepts_fields?(name, row.keys)
          spec.keys.each { |key| raise Refused, "Missing business key." if row[key].nil? }
          assert_portable!(row)
        end
      end
    end

    def snapshot(names)
      remaining = MAX_ROWS
      names.to_h do |name|
        definition = Catalog::TABLES.fetch(name)
        records = scope(name).limit(remaining + 1).to_a
        raise Refused, "Selection exceeds the account transfer size limit." if records.size > remaining
        remaining -= records.size
        if name == "receipts" && ActiveStorage::Attachment.where(record_type: Finance::Receipt.polymorphic_name, record_id: records.map(&:id)).exists?
          raise Refused, "This selection contains private receipt files. Select other datasets to preserve the files."
        end
        rows = records.map do |record|
          row = record.as_json(only: Catalog.export_fields(name))
          definition.references.each { |field, group| row[field] = export_ref(group, row[field]) if row[field] }
          if name == "recurring_rules"
            row["template"] = template(row.fetch("template")) { |group, id| export_ref(group, id) }
          end
          assert_portable!(row)
          row
        end
        [name, rows.sort_by { |row| key_for(name, row).to_json }]
      end
    end

    def target(name, row)
      lookup(name, row.values_at(*Catalog::TABLES.fetch(name).keys))
    end

    # The local record with this business key. A key field that is itself a reference (a subledger is
    # identified by its account and currency) holds the business key of the record it points to.
    def lookup(name, key)
      definition = Catalog::TABLES.fetch(name)
      conditions = definition.keys.zip(key).to_h do |field, value|
        group = definition.references[field]
        [field, group ? resolve(group, value).id : value]
      end
      scope(name).find_by(conditions)
    end

    def write!(name, row)
      definition = Catalog::TABLES.fetch(name)
      raise Refused, "Unrecognized fields in transfer." unless Catalog.accepts_fields?(name, row.keys)
      attributes = row.dup
      attributes = attributes.except(*Catalog::OPTIONAL_FIELDS.fetch(name, [])) unless Catalog.optional_fields_exported?
      definition.references.each { |field, group| attributes[field] = resolve(group, row[field]).id if row[field] }
      if name == "recurring_rules"
        attributes["template"] = template(row.fetch("template")) { |group, key| resolve(group, key).id }
      end
      record = target(name, row)
      # Model callbacks such as Statement#sync_transaction_account can rewrite unselected rows.
      # Both the source signature and the database constraints are verified; write only the rows
      # that appeared in this preview. IDs and other environment-local attributes stay local.
      if record
        # One UPDATE, not update_columns: Finance::Transaction marks original_description and source_currency
        # read-only for the application, which made every update of an existing transaction fail. The
        # destination row must equal the signed source row; the snapshot comparison after the writes proves it.
        definition.model.where(definition.model.primary_key => record.id).update_all(attributes.merge("updated_at" => Time.current))
      else
        attributes["user_id"] = @user.id unless name == "currency_balances"
        definition.model.insert_all!([attributes])
      end
    end

    def resolve(group, key)
      definition = Catalog::TABLES.fetch(group)
      raise Refused, "Invalid business reference." unless key.is_a?(Array) && key.size == definition.keys.size
      record = lookup(group, key)
      raise MissingReference, "A referenced record is missing. Include its dataset or import it first." unless record
      record
    end

    # After a transfer has been written and before it commits: every entry it touched must agree with the
    # confirmed settlements now present at the destination, exactly as Finance::Settlements::Recorder keeps
    # them (an entry is settled or partially settled if and only if it has confirmed allocations, and its
    # settled amount and currency are their total). This is what refuses settled entries imported without
    # their settlements, and settlements imported onto entries that say they are not settled.
    def verify_settlement_facts!(*snapshots)
      rows = snapshots.flat_map { |groups| groups.fetch("settlement_allocations", []) }
      entry_uuids = snapshots.flat_map { |groups| groups.fetch("transactions", []).map { |row| row.fetch("uuid") } } +
        rows.map { |row| row.fetch("transaction_id").first }
      settlement_uuids = snapshots.flat_map { |groups| groups.fetch("settlements", []).map { |row| row.fetch("uuid") } } +
        rows.map { |row| row.fetch("settlement_id").first }
      allocations = Finance::SettlementAllocation.where(user_id: @user.id)
      entries = scope("transactions").where(uuid: entry_uuids.uniq)
        .or(scope("transactions").where(id: allocations.where(settlement_id: scope("settlements").where(uuid: settlement_uuids.uniq).select(:id)).select(:transaction_id)))
      entries.pluck(:id, :uuid, :settlement_status, :settled_amount, :settled_currency, :settled_on).each_slice(1000) do |records|
        confirmed = allocations.joins(:settlement).merge(Finance::Settlement.confirmed).where(transaction_id: records.map(&:first))
          .group(:transaction_id, "finance_settlements.settled_currency")
          .pluck(:transaction_id, "finance_settlements.settled_currency", Arel.sql("SUM(finance_settlement_allocations.settled_amount)"),
            Arel.sql("MAX(finance_settlements.settlement_date)"))
          .group_by(&:first)
        records.each do |id, uuid, status, amount, currency, on|
          parts = confirmed[id]
          settled = %w[settled partially_settled].include?(status)
          # The cache Finance::Settlements::Recorder#refresh! writes: total, currency and latest date of the
          # confirmed allocations, and nothing at all when there are none (finance:multi_currency:verify).
          consistent = if parts
            settled && parts.size == 1 && parts.first == [id, currency, amount, on]
          else
            !settled && amount.nil? && currency.nil? && on.nil?
          end
          next if consistent
          raise Refused, "Entry #{uuid} would not match its bank settlements at the destination " \
            "(settlement status #{status}, #{parts ? "different" : "no"} confirmed settlement allocations). " \
            "Transfer transactions, settlements and settlement allocations together. No changes were applied."
        end
      end
    end

    # Never allow a cascade or SET NULL to modify a row outside the displayed differences.
    def delete!(name, row, dependencies)
      record = target(name, row)
      return unless record
      if (name == "profile" && record.assistant_state.present?) || (name == "receipts" && record.client_request_id.present?)
        raise Refused, "Deleting this row would also remove local workflow data."
      end
      dependencies.fetch(record.class.table_name, []).each do |table, fk|
        key = Array(fk.column).zip(Array(fk.primary_key)).to_h.transform_values { |column| record[column] }
        relation = Arel::Table.new(table)
        query = relation.project(Arel.sql("1")).where(key.map { |field, value| relation[field].eq(value) }.reduce(:and)).take(1)
        next unless record.class.connection.select_value(query)
        if table == Finance::JournalLine.table_name
          raise Refused, "The destination Business journal references a currency ledger this transfer would remove. No changes were applied."
        end
        raise Referenced, "A destination row is still referenced. Include its dependents or use merge."
      end
      record.delete
    end

    def self.dependencies
      connection = ActiveRecord::Base.connection
      result = {}
      connection.tables.each do |table|
        connection.foreign_keys(table).each { |fk| (result[fk.to_table] ||= []) << [table, fk] }
      end
      result
    end

    private

    def assert_portable!(row)
      # Arbitrary OCR/parser/valuation metadata is never treated as an account reference.
      # Keys containing local identifiers or credentials have no portable meaning.
      row.each do |field, value|
        if field == "template"
          value.except(*TEMPLATE_REFS.keys).each_value { |item| inspect_value!(item) }
        else
          inspect_value!(value)
        end
      end
    end

    def inspect_value!(value)
      case value
      when Hash
        value.each do |key, child|
          if key.match?(/(?:token|password|secret|private.?key|session|credential|authorization|(?:^|_)ids?$)/i) || key.match?(/(?:Id|ID)s?$/)
            raise Refused, "Embedded credentials or local identifiers cannot be transferred."
          end
          inspect_value!(child)
        end
      when Array then value.each { |item| inspect_value!(item) }
      when String
        if value.match?(/-----BEGIN [^\n]*PRIVATE KEY-----|\bBearer\s+\S+|\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,})/i)
          raise Refused, "Credential-like material cannot be transferred."
        end
      end
    end

    def export_ref(group, id)
      @key_cache[[group, id]] ||= begin
        definition = Catalog::TABLES.fetch(group)
        record = scope(group).find_by(id: id)
        raise Refused, "A referenced record is outside the official account." unless record
        values = record.as_json(only: definition.keys).values_at(*definition.keys)
        definition.keys.zip(values).map do |field, value|
          reference = definition.references[field]
          reference ? export_ref(reference, value) : value
        end
      end
    end

    def template(value)
      raise Refused, "Unknown recurring template fields." unless value.is_a?(Hash) && (value.keys - TEMPLATE_FIELDS).empty?
      data = value.dup
      TEMPLATE_REFS.each { |field, group| data[field] = yield(group, data[field]) if data[field].present? }
      data
    end
  end
end
