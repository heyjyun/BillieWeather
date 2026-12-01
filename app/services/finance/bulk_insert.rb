module Finance
  # Persists many new records of one model in a few statements instead of one INSERT each. Each record has
  # already passed `validate!`, so every model validation ran exactly as `save!` would run it. The model
  # must have no save/create callbacks beyond before_validation (true for Transaction, TransactionLink,
  # AuditEvent, ReceivableInvoice and ReceivablePayment): bulk inserts skip them. Database constraints
  # (checks, foreign keys, unique indexes) still apply to every row.
  #
  # Each record gets its uuid here, and the ids come back matched by uuid, never by row order.
  module BulkInsert
    SLICE = 1_000

    module_function

    def insert!(records)
      return records if records.empty?
      model = records.first.class
      raise ArgumentError, "one model per call" unless records.all? { |record| record.instance_of?(model) }
      raise ArgumentError, "only new, validated records" unless records.all?(&:new_record?)
      columns = model.columns_hash
      functions = columns.select { |_, column| column.default_function }.keys - ["uuid"]
      now = Time.current
      records.each_slice(SLICE) do |slice|
        rows = slice.map do |record|
          record.uuid = SecureRandom.uuid if record.uuid.blank?
          attributes = record.attributes.except("id")
          functions.each { |name| attributes.delete(name) if attributes[name].nil? }
          attributes["created_at"] ||= now if columns.key?("created_at")
          attributes["updated_at"] ||= now if columns.key?("updated_at")
          attributes
        end
        ids = model.insert_all!(rows, returning: [:id, :uuid], record_timestamps: false).rows.to_h { |id, uuid| [uuid.to_s, id] }
        slice.each do |record|
          record.id = ids.fetch(record.uuid.to_s)
          record.created_at ||= now if columns.key?("created_at")
          record.updated_at ||= now if columns.key?("updated_at")
        end
      end
      records
    end
  end
end
