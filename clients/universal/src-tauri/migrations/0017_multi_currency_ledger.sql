-- Unified multi-currency ledger (docs/architecture/multi-currency-ledger.md). Additive mirror of the
-- PostgreSQL migration 20261202150000: defaults make every existing row posted / not_required, so balances
-- and totals read exactly what they read before. Decimal values are TEXT (as in 0015), never cents.
ALTER TABLE transactions ADD COLUMN original_amount TEXT CHECK (original_amount IS NULL OR length(original_amount) BETWEEN 1 AND 40);
ALTER TABLE transactions ADD COLUMN original_currency TEXT CHECK (original_currency IS NULL OR length(original_currency) = 3);
ALTER TABLE transactions ADD COLUMN bank_posting_status TEXT NOT NULL DEFAULT 'posted' CHECK (bank_posting_status IN ('pending','posted','cancelled','reversed'));
ALTER TABLE transactions ADD COLUMN settlement_status TEXT NOT NULL DEFAULT 'not_required' CHECK (settlement_status IN ('not_required','unsettled','partially_settled','settled'));
ALTER TABLE transactions ADD COLUMN reconciliation_status TEXT NOT NULL DEFAULT 'unreconciled' CHECK (reconciliation_status IN ('unreconciled','suggested','reconciled'));
ALTER TABLE transactions ADD COLUMN settled_amount TEXT CHECK (settled_amount IS NULL OR length(settled_amount) BETWEEN 1 AND 40);
ALTER TABLE transactions ADD COLUMN settled_currency TEXT CHECK (settled_currency IS NULL OR length(settled_currency) = 3);
ALTER TABLE transactions ADD COLUMN settled_on TEXT CHECK (settled_on IS NULL OR length(settled_on) = 10);
-- Deferred: a backup restores rows in rowid order, and the entry a statement row settled into may come later.
ALTER TABLE transactions ADD COLUMN settled_into_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE transactions ADD COLUMN payment_instrument_id INTEGER;
ALTER TABLE transactions ADD COLUMN reverses_transaction_id INTEGER;
CREATE INDEX transactions_settled_into ON transactions(settled_into_id) WHERE settled_into_id IS NOT NULL;
CREATE INDEX transactions_not_posted ON transactions(bank_posting_status) WHERE bank_posting_status <> 'posted';

CREATE TABLE payment_instruments (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  remote_id INTEGER,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  instrument_type TEXT NOT NULL DEFAULT 'physical_card' CHECK (instrument_type IN ('physical_card','virtual_card','digital_wallet','other')),
  label TEXT CHECK (label IS NULL OR length(label) <= 60),
  last4 TEXT CHECK (last4 IS NULL OR (length(last4) = 4 AND last4 NOT GLOB '*[^0-9]*')),
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE account_currency_ledgers (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  currency_code TEXT NOT NULL CHECK (length(currency_code) = 3),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  origin TEXT NOT NULL CHECK (origin IN ('primary','posting','observation','user')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (account_id, currency_code)
);

CREATE TABLE settlements (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  remote_id INTEGER,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  account_currency_ledger_id INTEGER REFERENCES account_currency_ledgers(id) ON DELETE SET NULL,
  settled_amount TEXT NOT NULL CHECK (length(settled_amount) BETWEEN 1 AND 40),
  settled_currency TEXT NOT NULL CHECK (length(settled_currency) = 3),
  settlement_date TEXT NOT NULL CHECK (length(settlement_date) = 10),
  effective_fx_rate TEXT CHECK (effective_fx_rate IS NULL OR length(effective_fx_rate) BETWEEN 1 AND 40),
  rate_from_currency TEXT CHECK (rate_from_currency IS NULL OR length(rate_from_currency) = 3),
  rate_source TEXT NOT NULL DEFAULT 'none' CHECK (rate_source IN ('disclosed','derived','none')),
  fee_amount TEXT CHECK (fee_amount IS NULL OR length(fee_amount) BETWEEN 1 AND 40),
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','reversed')),
  reverses_settlement_id INTEGER,
  bank_reference TEXT CHECK (bank_reference IS NULL OR length(bank_reference) <= 120),
  source_transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
  decided_by TEXT NOT NULL DEFAULT 'user' CHECK (decided_by IN ('user','rule','auto','import')),
  fingerprint TEXT NOT NULL UNIQUE CHECK (length(fingerprint) = 64),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((rate_source = 'none') = (effective_fx_rate IS NULL)),
  CHECK (effective_fx_rate IS NULL OR rate_from_currency IS NOT NULL)
);

CREATE TABLE settlement_allocations (
  id INTEGER PRIMARY KEY,
  settlement_id INTEGER NOT NULL REFERENCES settlements(id) ON DELETE CASCADE,
  transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  settled_amount TEXT NOT NULL CHECK (length(settled_amount) BETWEEN 1 AND 40),
  original_amount TEXT CHECK (original_amount IS NULL OR length(original_amount) BETWEEN 1 AND 40),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (settlement_id, transaction_id)
);
CREATE INDEX settlement_allocations_transaction ON settlement_allocations(transaction_id);

CREATE TABLE account_display_preferences (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  currency_display_mode TEXT NOT NULL DEFAULT 'single' CHECK (currency_display_mode IN ('single','multi')),
  updated_at TEXT NOT NULL
);

-- Undo images gain the new columns with their defaults (like migration 0013), and the triggers record them.
UPDATE history_changes SET
  before_image = CASE WHEN before_image IS NOT NULL THEN json_set(before_image,'$.original_amount',NULL,'$.original_currency',NULL,'$.bank_posting_status','posted','$.settlement_status','not_required','$.reconciliation_status','unreconciled','$.settled_amount',NULL,'$.settled_currency',NULL,'$.settled_on',NULL,'$.settled_into_id',NULL,'$.payment_instrument_id',NULL,'$.reverses_transaction_id',NULL) END,
  after_image = CASE WHEN after_image IS NOT NULL THEN json_set(after_image,'$.original_amount',NULL,'$.original_currency',NULL,'$.bank_posting_status','posted','$.settlement_status','not_required','$.reconciliation_status','unreconciled','$.settled_amount',NULL,'$.settled_currency',NULL,'$.settled_on',NULL,'$.settled_into_id',NULL,'$.payment_instrument_id',NULL,'$.reverses_transaction_id',NULL) END
WHERE table_name = 'transactions';
DROP TRIGGER history_transactions_update;
DROP TRIGGER history_transactions_delete;
CREATE TRIGGER history_transactions_update BEFORE UPDATE ON transactions
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'transactions', json_array(OLD.id), json_object('id', OLD.id, 'statement_id', OLD.statement_id, 'booked_on', OLD.booked_on, 'description', OLD.description, 'amount_cents', OLD.amount_cents, 'category', OLD.category, 'tax_review', OLD.tax_review, 'excluded', OLD.excluded, 'remote_id', OLD.remote_id, 'locally_modified', OLD.locally_modified, 'posted_on', OLD.posted_on, 'normalized_merchant', OLD.normalized_merchant, 'currency', OLD.currency, 'direction', OLD.direction, 'balance_cents', OLD.balance_cents, 'bank_reference', OLD.bank_reference, 'account_key', OLD.account_key, 'category_source', OLD.category_source, 'pending', OLD.pending, 'kind_hints', OLD.kind_hints, 'source_ref', OLD.source_ref, 'parse_confidence', OLD.parse_confidence, 'validation_status', OLD.validation_status, 'source_raw', OLD.source_raw, 'uuid', OLD.uuid, 'kind', OLD.kind, 'account_id', OLD.account_id, 'original_description', OLD.original_description, 'entry_origin', OLD.entry_origin, 'merchant_id', OLD.merchant_id, 'project_id', OLD.project_id, 'note', OLD.note, 'occurred_at_time', OLD.occurred_at_time, 'deleted_at', OLD.deleted_at, 'user_locked_fields', OLD.user_locked_fields, 'category_confidence', OLD.category_confidence, 'category_model', OLD.category_model, 'recurring_rule_id', OLD.recurring_rule_id, 'recurring_on', OLD.recurring_on, 'original_amount', OLD.original_amount, 'original_currency', OLD.original_currency, 'bank_posting_status', OLD.bank_posting_status, 'settlement_status', OLD.settlement_status, 'reconciliation_status', OLD.reconciliation_status, 'settled_amount', OLD.settled_amount, 'settled_currency', OLD.settled_currency, 'settled_on', OLD.settled_on, 'settled_into_id', OLD.settled_into_id, 'payment_instrument_id', OLD.payment_instrument_id, 'reverses_transaction_id', OLD.reverses_transaction_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'transactions' AND row_key = json_array(OLD.id));
END;
CREATE TRIGGER history_transactions_delete BEFORE DELETE ON transactions
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'transactions', json_array(OLD.id), json_object('id', OLD.id, 'statement_id', OLD.statement_id, 'booked_on', OLD.booked_on, 'description', OLD.description, 'amount_cents', OLD.amount_cents, 'category', OLD.category, 'tax_review', OLD.tax_review, 'excluded', OLD.excluded, 'remote_id', OLD.remote_id, 'locally_modified', OLD.locally_modified, 'posted_on', OLD.posted_on, 'normalized_merchant', OLD.normalized_merchant, 'currency', OLD.currency, 'direction', OLD.direction, 'balance_cents', OLD.balance_cents, 'bank_reference', OLD.bank_reference, 'account_key', OLD.account_key, 'category_source', OLD.category_source, 'pending', OLD.pending, 'kind_hints', OLD.kind_hints, 'source_ref', OLD.source_ref, 'parse_confidence', OLD.parse_confidence, 'validation_status', OLD.validation_status, 'source_raw', OLD.source_raw, 'uuid', OLD.uuid, 'kind', OLD.kind, 'account_id', OLD.account_id, 'original_description', OLD.original_description, 'entry_origin', OLD.entry_origin, 'merchant_id', OLD.merchant_id, 'project_id', OLD.project_id, 'note', OLD.note, 'occurred_at_time', OLD.occurred_at_time, 'deleted_at', OLD.deleted_at, 'user_locked_fields', OLD.user_locked_fields, 'category_confidence', OLD.category_confidence, 'category_model', OLD.category_model, 'recurring_rule_id', OLD.recurring_rule_id, 'recurring_on', OLD.recurring_on, 'original_amount', OLD.original_amount, 'original_currency', OLD.original_currency, 'bank_posting_status', OLD.bank_posting_status, 'settlement_status', OLD.settlement_status, 'reconciliation_status', OLD.reconciliation_status, 'settled_amount', OLD.settled_amount, 'settled_currency', OLD.settled_currency, 'settled_on', OLD.settled_on, 'settled_into_id', OLD.settled_into_id, 'payment_instrument_id', OLD.payment_instrument_id, 'reverses_transaction_id', OLD.reverses_transaction_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'transactions' AND row_key = json_array(OLD.id));
END;

-- Have the next enabled download bring the lifecycle and settlement fields for previously copied rows.
DELETE FROM settings WHERE key='web_sync_version';
