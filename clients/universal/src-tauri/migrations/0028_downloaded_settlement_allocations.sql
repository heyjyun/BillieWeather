ALTER TABLE fx_transaction_evidence ADD COLUMN settlement_allocations TEXT
  CHECK (settlement_allocations IS NULL OR
    (json_valid(settlement_allocations) AND json_type(settlement_allocations) = 'array'));

-- The next authorized download refreshes allocations for previously copied transactions.
DELETE FROM settings WHERE key = 'web_sync_version';
