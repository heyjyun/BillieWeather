-- Version 18: personal institutions, account categories, account tags and crypto holdings
-- (docs/architecture/accounts-redesign.md). Additive only, mirrors the Rails
-- finance_user_institutions/finance_account_categories/finance_account_tags/finance_crypto_holdings
-- tables one-to-one minus the user_id scoping this single-user local database never needs. The
-- GLOBAL institution and crypto-asset registries stay in packages/finance-core (TS) — no local table
-- duplicates them; an account references a global institution by its string id or a personal one by
-- row id, never both. account_category_id/user_institution_id are nullified by the app before a
-- category/institution row is removed (ledger.ts), the same "detach, never cascade-delete the
-- account" rule the Rails models enforce in Ruby rather than in the database.

CREATE TABLE IF NOT EXISTS user_institutions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(name) BETWEEN 1 AND 100),
  country TEXT CHECK (country IS NULL OR length(country) = 2),
  institution_type TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS account_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uuid TEXT NOT NULL UNIQUE,
  parent_id INTEGER REFERENCES account_categories(id),
  built_in_key TEXT CHECK (built_in_key IS NULL OR built_in_key IN ('liquid','financial','crypto','liabilities','other')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (built_in_key IS NULL OR parent_id IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS index_account_categories_on_parent_name ON account_categories (COALESCE(parent_id, 0), name COLLATE NOCASE);

-- Reuses the existing `tags` table (currently joined only to transactions via transaction_tags): an
-- account tag is not a second, duplicate tag concept, same as Finance::AccountTag server-side.
CREATE TABLE IF NOT EXISTS account_tags (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (account_id, tag_id)
);

-- One row per (account, crypto asset) actually held. crypto_asset_id is the stable id from
-- packages/finance-core/schema/crypto-assets.json (e.g. "btc"), never the ticker symbol alone.
-- quantity/cost_basis are decimal strings (never floats), matching the repo-wide convention for
-- exact decimal values stored at rest on the TS side.
CREATE TABLE IF NOT EXISTS crypto_holdings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  crypto_asset_id TEXT NOT NULL CHECK (length(crypto_asset_id) BETWEEN 1 AND 20),
  quantity TEXT NOT NULL DEFAULT '0',
  cost_basis TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (account_id, crypto_asset_id)
);

ALTER TABLE accounts ADD COLUMN global_institution_id TEXT;
ALTER TABLE accounts ADD COLUMN user_institution_id INTEGER REFERENCES user_institutions(id)
  CHECK (global_institution_id IS NULL OR user_institution_id IS NULL);
ALTER TABLE accounts ADD COLUMN account_category_id INTEGER REFERENCES account_categories(id);
ALTER TABLE accounts ADD COLUMN category_auto_assigned INTEGER NOT NULL DEFAULT 1 CHECK (category_auto_assigned IN (0, 1));
ALTER TABLE accounts ADD COLUMN crypto_kind TEXT
  CHECK (crypto_kind IS NULL OR (crypto_kind IN ('exchange','self_custody','other') AND account_type = 'investment'));

UPDATE history_changes SET
  before_image = CASE WHEN before_image IS NOT NULL THEN
    json_set(before_image,'$.global_institution_id',NULL,'$.user_institution_id',NULL,'$.account_category_id',NULL,'$.category_auto_assigned',1,'$.crypto_kind',NULL) END,
  after_image = CASE WHEN after_image IS NOT NULL THEN
    json_set(after_image,'$.global_institution_id',NULL,'$.user_institution_id',NULL,'$.account_category_id',NULL,'$.category_auto_assigned',1,'$.crypto_kind',NULL) END
WHERE table_name = 'accounts';

DROP TRIGGER history_accounts_update;
DROP TRIGGER history_accounts_delete;
CREATE TRIGGER history_accounts_update BEFORE UPDATE ON accounts
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'accounts', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'name', OLD.name, 'account_type', OLD.account_type, 'currency', OLD.currency, 'institution', OLD.institution, 'last4', OLD.last4, 'account_key', OLD.account_key, 'opening_balance_cents', OLD.opening_balance_cents, 'opening_balance_on', OLD.opening_balance_on, 'opening_balance_source', OLD.opening_balance_source, 'credit_limit_cents', OLD.credit_limit_cents, 'statement_day', OLD.statement_day, 'due_day', OLD.due_day, 'include_in_net_worth', OLD.include_in_net_worth, 'note', OLD.note, 'sort_order', OLD.sort_order, 'archived_at', OLD.archived_at, 'created_at', OLD.created_at, 'balance_snapshot', OLD.balance_snapshot, 'account_subtype', OLD.account_subtype, 'global_institution_id', OLD.global_institution_id, 'user_institution_id', OLD.user_institution_id, 'account_category_id', OLD.account_category_id, 'category_auto_assigned', OLD.category_auto_assigned, 'crypto_kind', OLD.crypto_kind)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'accounts' AND row_key = json_array(OLD.id));
END;
CREATE TRIGGER history_accounts_delete BEFORE DELETE ON accounts
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'accounts', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'name', OLD.name, 'account_type', OLD.account_type, 'currency', OLD.currency, 'institution', OLD.institution, 'last4', OLD.last4, 'account_key', OLD.account_key, 'opening_balance_cents', OLD.opening_balance_cents, 'opening_balance_on', OLD.opening_balance_on, 'opening_balance_source', OLD.opening_balance_source, 'credit_limit_cents', OLD.credit_limit_cents, 'statement_day', OLD.statement_day, 'due_day', OLD.due_day, 'include_in_net_worth', OLD.include_in_net_worth, 'note', OLD.note, 'sort_order', OLD.sort_order, 'archived_at', OLD.archived_at, 'created_at', OLD.created_at, 'balance_snapshot', OLD.balance_snapshot, 'account_subtype', OLD.account_subtype, 'global_institution_id', OLD.global_institution_id, 'user_institution_id', OLD.user_institution_id, 'account_category_id', OLD.account_category_id, 'category_auto_assigned', OLD.category_auto_assigned, 'crypto_kind', OLD.crypto_kind)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'accounts' AND row_key = json_array(OLD.id));
END;
