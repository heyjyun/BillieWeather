-- Device-local tokens for financial read models. Backups omit these settings.
-- A token changes in the same transaction as its source, including edits by triggers.
INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)));

CREATE TRIGGER transaction_view_transactions_insert AFTER INSERT ON transactions
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_transactions_update AFTER UPDATE ON transactions
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_transactions_delete AFTER DELETE ON transactions
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_fx_transaction_evidence_insert AFTER INSERT ON fx_transaction_evidence
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_fx_transaction_evidence_update AFTER UPDATE OF currency ON fx_transaction_evidence
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_fx_transaction_evidence_delete AFTER DELETE ON fx_transaction_evidence
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_statements_insert AFTER INSERT ON statements
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_statements_update AFTER UPDATE OF currency ON statements
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_statements_delete AFTER DELETE ON statements
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_accounts_insert AFTER INSERT ON accounts
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_accounts_update AFTER UPDATE OF currency ON accounts
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_accounts_delete AFTER DELETE ON accounts
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_merchants_insert AFTER INSERT ON merchants
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_merchants_update AFTER UPDATE OF name ON merchants
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_merchants_delete AFTER DELETE ON merchants
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_projects_insert AFTER INSERT ON projects
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_projects_update AFTER UPDATE OF name ON projects
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_projects_delete AFTER DELETE ON projects
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_transaction_tags_insert AFTER INSERT ON transaction_tags
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_transaction_tags_update AFTER UPDATE ON transaction_tags
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_transaction_tags_delete AFTER DELETE ON transaction_tags
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_tags_insert AFTER INSERT ON tags
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_tags_update AFTER UPDATE OF name ON tags
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;
CREATE TRIGGER transaction_view_tags_delete AFTER DELETE ON tags
BEGIN
  INSERT INTO settings (key, value) VALUES ('local_transaction_view_revision', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;

INSERT INTO settings (key, value)
SELECT 'local_journal_generation', hex(randomblob(16)) FROM local_business_book WHERE id=1;

CREATE TRIGGER local_business_checkpoint_insert AFTER INSERT ON local_business_book
BEGIN
  DELETE FROM settings WHERE key = 'local_journal_checkpoint';
  INSERT INTO settings (key, value) VALUES ('local_journal_generation', hex(randomblob(16)))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
END;

CREATE TRIGGER local_business_checkpoint_delete AFTER DELETE ON local_business_book
BEGIN
  DELETE FROM settings WHERE key IN ('local_journal_checkpoint', 'local_journal_generation');
END;

CREATE TRIGGER local_business_statements_insert AFTER INSERT ON statements
BEGIN
  UPDATE local_business_book SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER local_business_statements_update AFTER UPDATE ON statements
BEGIN
  UPDATE local_business_book SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER local_business_statements_delete AFTER DELETE ON statements
BEGIN
  UPDATE local_business_book SET revision = revision + 1 WHERE id = 1;
END;
