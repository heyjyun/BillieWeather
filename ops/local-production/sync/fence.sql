-- Cloud write fence (docs/campaigns/local-first-production/FAILOVER_PROTOCOL.md section 8.5 and APP_CHANGES.md).
-- Apply to the Neon standby ONLY (never to local Production, never to Development), as the schema owner:
--     psql "$NEON_OWNER_URL" -v ON_ERROR_STOP=1 -f ops/local-production/sync/fence.sql
-- Idempotent and additive: no existing object is changed. neon_sync.py excludes this table from the schema
-- fingerprint and never replicates it (it is not in the local publication), so the sync cannot overwrite it.
-- It is a plain SQL file rather than a Rails migration because db/schema.rb is shared with the sync'd Production
-- schema: a migration would create the table on local Production too and put it into the replication stream.
CREATE SCHEMA IF NOT EXISTS billie_release;

CREATE TABLE IF NOT EXISTS billie_release.write_fence (
  id         integer PRIMARY KEY CHECK (id = 1),
  epoch      bigint      NOT NULL DEFAULT 0 CHECK (epoch >= 0),
  writer     text        NOT NULL DEFAULT 'none' CHECK (writer IN ('local', 'cloud', 'none')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO billie_release.write_fence (id, epoch, writer) VALUES (1, 0, 'none') ON CONFLICT (id) DO NOTHING;

-- The runtime role reads the row (SELECT ... FOR SHARE needs UPDATE too) and claims it for a newer epoch.
-- It cannot insert or delete, so the single row cannot be removed to disable the fence.
GRANT USAGE ON SCHEMA billie_release TO billie_rails_runtime;
GRANT SELECT, UPDATE ON billie_release.write_fence TO billie_rails_runtime;
