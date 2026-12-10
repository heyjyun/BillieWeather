# PWA-013: prepared constraint change (not applied, owner decision)

Three composite foreign keys are `ON DELETE SET NULL` without a column list, so PostgreSQL nulls `user_id` too
(`NOT NULL`) and refuses to delete the referenced row. The application now clears the pointers before a
`Finance::Transaction` is destroyed, but every `delete_all` path has to remember to do the same. The durable repair
is the constraint. It is raw SQL that drops and re-adds constraints, so `ops/migration_safety.rb` classifies it
"review" and it was not added to `db/migrate`.

Pre-check (must return 0 rows on each database before applying; each finds rows the new constraint would reject):

```sql
SELECT a.id FROM finance_forecast_assumptions a LEFT JOIN finance_transactions t ON t.id = a.matched_transaction_id AND t.user_id = a.user_id
 WHERE a.matched_transaction_id IS NOT NULL AND t.id IS NULL;
SELECT e.id FROM finance_receivable_collection_events e LEFT JOIN finance_receivable_prediction_snapshots s ON s.id = e.prediction_snapshot_id AND s.user_id = e.user_id
 WHERE e.prediction_snapshot_id IS NOT NULL AND s.id IS NULL;
SELECT r.id FROM finance_transactions r LEFT JOIN finance_transactions t ON t.id = r.settled_into_id AND t.user_id = r.user_id
 WHERE r.settled_into_id IS NOT NULL AND t.id IS NULL;
```

The existing constraints already guarantee these, so a non-empty result means the database is damaged: stop.

Migration (file name `db/migrate/20261210070900_set_null_only_the_pointer_on_owner_foreign_keys.rb`; PostgreSQL 15+,
which Neon and local PostgreSQL 18 are). `NOT VALID` then `VALIDATE` keeps the write lock short:

```ruby
class SetNullOnlyThePointerOnOwnerForeignKeys < ActiveRecord::Migration[8.1]
  KEYS = [
    ["finance_forecast_assumptions", "fk_finance_forecast_assumptions_matched_transaction_owner", "matched_transaction_id", "finance_transactions"],
    ["finance_receivable_collection_events", "fk_finance_receivable_collection_events_snapshot_owner", "prediction_snapshot_id", "finance_receivable_prediction_snapshots"],
    ["finance_transactions", "fk_finance_transactions_settled_into_owner", "settled_into_id", "finance_transactions"]
  ].freeze

  def up
    KEYS.each do |table, name, column, target|
      execute "ALTER TABLE #{table} DROP CONSTRAINT #{name}"
      execute "ALTER TABLE #{table} ADD CONSTRAINT #{name} FOREIGN KEY (#{column}, user_id) REFERENCES #{target} (id, user_id) ON DELETE SET NULL (#{column}) NOT VALID"
      execute "ALTER TABLE #{table} VALIDATE CONSTRAINT #{name}"
    end
  end

  def down
    KEYS.each do |table, name, column, target|
      execute "ALTER TABLE #{table} DROP CONSTRAINT #{name}"
      execute "ALTER TABLE #{table} ADD CONSTRAINT #{name} FOREIGN KEY (#{column}, user_id) REFERENCES #{target} (id, user_id) ON DELETE SET NULL"
    end
  end
end
```

Caveat: `db/schema.rb` cannot express the column list (Rails dumps `on_delete: :nullify` for both forms), so a
database created from `schema.rb` (every test database) keeps the old behaviour. The application-side clears
therefore stay, and the tests that cover them keep passing either way. Not run against any database.
