CREATE TABLE fx_transaction_evidence (
  transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
  currency TEXT CHECK(currency IS NULL OR length(currency)=3),
  settlement TEXT CHECK(settlement IS NULL OR json_valid(settlement)),
  confirmed TEXT CHECK(confirmed IS NULL OR json_valid(confirmed))
);
-- Have the next enabled download bring evidence for previously copied statements.
DELETE FROM settings WHERE key='web_sync_version';
