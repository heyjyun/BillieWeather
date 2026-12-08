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
      definition = Catalog::TABLES.fetch(name)
      keys = row.slice(*definition.keys)
      definition.references.slice(*definition.keys).each { |field, group| keys[field] = resolve(group, keys.fetch(field)).id }
      scope(name).find_by(keys)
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
        record.update_columns(attributes.merge("updated_at" => Time.current))
      else
        attributes["user_id"] = @user.id unless name == "currency_balances"
        definition.model.insert_all!([attributes])
      end
    end

    def resolve(group, key)
      definition = Catalog::TABLES.fetch(group)
      raise Refused, "Invalid business reference." unless key.is_a?(Array) && key.size == definition.keys.size
      record = scope(group).find_by(definition.keys.zip(key).to_h)
      raise MissingReference, "A referenced record is missing. Include its dataset or import it first." unless record
      record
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
        raise Referenced, "A destination row is still referenced. Include its dependents or use merge." if record.class.connection.select_value(query)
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
        record.as_json(only: definition.keys).values_at(*definition.keys)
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
