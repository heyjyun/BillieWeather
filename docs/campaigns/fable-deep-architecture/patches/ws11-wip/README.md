# WS11 prepared patch: trigram search indexes (PWA-080), not applied

`20261210110100_add_trigram_search_indexes_to_finance_transactions.rb` and `schema.rb.diff` add GIN trigram indexes on
`finance_transactions` description, original_description and note (built CONCURRENTLY) so the Transactions page's
leading-wildcard ILIKE search can use an index. Verified up/down/up in a scratch database; the dumped schema matched
the diff. `ops/migration_safety.rb` classifies it for review because it enables the `pg_trgm` extension: enabling an
extension in Production is an owner decision. Not applied; to apply, copy the migration into `db/migrate/` (renumber
if needed), apply the schema diff, and run the migration safety check and tests.

Prepared by helper `claude-b2962c5e-ws11-x4` (claude-opus-5-5), 2026-12-10.
