namespace :finance do
  desc "Inspect the two finance foreign-key indexes; APPLY=1 builds missing indexes and rebuilds invalid ones"
  task foreign_key_indexes: :environment do
    indexes = [
      [:finance_journal_lines, %w[account_currency_ledger_id user_id],
        "index_finance_journal_lines_on_currency_ledger_owner", "account_currency_ledger_id IS NOT NULL"],
      [:finance_settlements, %w[source_statement_id],
        "index_finance_settlements_on_source_statement_id", "source_statement_id IS NOT NULL"]
    ]
    apply = ENV["APPLY"] == "1"
    abort "Use a direct PostgreSQL writer connection for concurrent index repair." if apply && BillieDatabasePooling.pooled?(ENV["DATABASE_URL"])

    ActiveRecord::Base.connection_pool.with_connection do |db|
      abort "This task requires PostgreSQL." unless db.adapter_name == "PostgreSQL"
      if Rails.env.production?
        target = BillieDatabaseTarget.release_url!(ENV.fetch("DATABASE_URL"), migration: apply)
        BillieDatabaseTarget.verify!(db, target, migration: true)
      end
      abort "Concurrent index repair must run outside a transaction." if apply && db.transaction_open?
      # Serialize repair runs on this database. Run on the direct writer connection.
      lock_id = 178_404_901_687_036
      locked = apply && db.get_advisory_lock(lock_id)
      abort "Another finance index repair is running." if apply && !locked

      begin
        indexes.each do |table, columns, name, predicate|
          index = db.indexes(table).find { |item| item.name == name }
          if index
            actual_predicate = index.where.to_s.delete_prefix("(").delete_suffix(")")
            expected = !index.unique && index.using == :btree && index.columns == columns && actual_predicate == predicate &&
              index.include.blank? && index.orders.blank? && index.opclasses.blank?
            abort "#{name}: unexpected index definition; inspect it before repairing." unless expected
          end
          state = if index.nil?
            "missing"
          elsif index.valid?
            "valid"
          else
            "invalid"
          end
          puts "#{name}: #{state}"
          next unless apply && state != "valid"

          db.remove_index(table, name: name, algorithm: :concurrently) if state == "invalid"
          db.add_index(table, columns, name: name, where: predicate, algorithm: :concurrently)
          abort "#{name}: still invalid after rebuild." unless db.index_exists?(table, columns, name: name, valid: true)
          puts "#{name}: repaired"
        end
      ensure
        db.release_advisory_lock(lock_id) if locked
      end
    end
  end
end
