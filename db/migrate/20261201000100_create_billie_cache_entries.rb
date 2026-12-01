# Shared cache and rate-limit counters (BilliePostgresCacheStore), replacing Redis. Additive: a new table that
# earlier releases ignore. Keys are namespaced cache keys (at most 250 bytes after Rails' truncation); values are
# serialized cache entries and never hold credentials (the store is not used for secrets).
class CreateBillieCacheEntries < ActiveRecord::Migration[8.0]
  def change
    create_table :billie_cache_entries, id: false do |t|
      t.text :key, null: false, primary_key: true
      t.bigint :counter
      t.binary :value
      t.datetime :expires_at
      t.datetime :updated_at, null: false
    end
    add_index :billie_cache_entries, :expires_at, where: "expires_at IS NOT NULL"
    # The restricted runtime role (where it exists) gets exactly what the store uses. Release rehearsals create the
    # role after migrating and grant it there (ops/neon-release-provision.sql, ops/cloud-run/dev_roles.py).
    # Rolling back drops the table, which removes the grant with it.
    reversible do |direction|
      direction.up do
        execute <<~SQL
          DO $grant$
          BEGIN
            IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'billie_rails_runtime') THEN
              GRANT SELECT, INSERT, UPDATE, DELETE ON public.billie_cache_entries TO billie_rails_runtime;
            END IF;
          END
          $grant$;
        SQL
      end
    end
  end
end
