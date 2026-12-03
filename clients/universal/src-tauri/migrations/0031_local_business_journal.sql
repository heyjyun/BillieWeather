-- A private file is one financial book. Its accounting currency is fixed when the
-- owner enables professional accounting. Existing personal files remain inert.
CREATE TABLE local_business_book (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  functional_currency TEXT NOT NULL CHECK (functional_currency GLOB '[A-Z][A-Z][A-Z]'),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
CREATE TABLE local_journal_entries (
  id INTEGER PRIMARY KEY,
  source_key TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  entry_kind TEXT NOT NULL CHECK (entry_kind IN ('posting','reversal')),
  recognition_date TEXT NOT NULL,
  memo TEXT NOT NULL,
  facts TEXT NOT NULL,
  lines TEXT NOT NULL CHECK (json_valid(lines) AND json_type(lines)='array' AND json_array_length(lines)>=2),
  UNIQUE(source_key,version,entry_kind)
);
CREATE TRIGGER local_journal_no_update BEFORE UPDATE ON local_journal_entries BEGIN
  SELECT RAISE(ABORT, 'journal_entries_are_immutable');
END;
CREATE TRIGGER local_journal_no_delete BEFORE DELETE ON local_journal_entries
WHEN NOT EXISTS (SELECT 1 FROM settings WHERE key='audit_purge' AND value='1') BEGIN
  SELECT RAISE(ABORT, 'journal_entries_are_immutable');
END;
CREATE TRIGGER local_journal_balanced BEFORE INSERT ON local_journal_entries BEGIN
  SELECT RAISE(ABORT,'invalid_journal_lines') WHERE EXISTS (
    SELECT 1 FROM json_each(NEW.lines) WHERE
      json_type(value,'$.account') IS NOT 'text' OR json_type(value,'$.native') IS NOT 'text'
      OR json_type(value,'$.currency') IS NOT 'text' OR json_type(value,'$.functional') IS NOT 'integer'
      OR ABS(json_extract(value,'$.functional'))>9007199254740991);
  SELECT RAISE(ABORT,'unbalanced_journal') WHERE
    (SELECT sum(json_extract(value,'$.functional')) FROM json_each(NEW.lines))<>0;
END;
CREATE TRIGGER local_business_accounts_insert AFTER INSERT ON accounts BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_accounts_update AFTER UPDATE ON accounts BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_accounts_delete AFTER DELETE ON accounts BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_transactions_insert AFTER INSERT ON transactions BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_transactions_update AFTER UPDATE ON transactions BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_transactions_delete AFTER DELETE ON transactions BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_transaction_links_insert AFTER INSERT ON transaction_links BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_transaction_links_update AFTER UPDATE ON transaction_links BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_transaction_links_delete AFTER DELETE ON transaction_links BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_categories_insert AFTER INSERT ON categories BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_categories_update AFTER UPDATE ON categories BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_categories_delete AFTER DELETE ON categories BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_settlements_insert AFTER INSERT ON settlements BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_settlements_update AFTER UPDATE ON settlements BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_settlements_delete AFTER DELETE ON settlements BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_settlement_allocations_insert AFTER INSERT ON settlement_allocations BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_settlement_allocations_update AFTER UPDATE ON settlement_allocations BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_settlement_allocations_delete AFTER DELETE ON settlement_allocations BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_fx_transaction_evidence_insert AFTER INSERT ON fx_transaction_evidence BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_fx_transaction_evidence_update AFTER UPDATE ON fx_transaction_evidence BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_fx_transaction_evidence_delete AFTER DELETE ON fx_transaction_evidence BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_fx_snapshots_insert AFTER INSERT ON fx_snapshots BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_fx_snapshots_update AFTER UPDATE ON fx_snapshots BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_fx_snapshots_delete AFTER DELETE ON fx_snapshots BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_local_journal_entries_insert AFTER INSERT ON local_journal_entries BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_local_journal_entries_update AFTER UPDATE ON local_journal_entries BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER local_business_local_journal_entries_delete AFTER DELETE ON local_journal_entries BEGIN UPDATE local_business_book SET revision=revision+1 WHERE id=1; END;
