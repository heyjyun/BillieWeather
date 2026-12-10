-- PROPOSED (WS08 patch 01, part 2; Neon standby only, as the schema owner). DO NOT APPLY YET: it is an owner decision
-- (WS08.md, "Owner decisions") and needs an application change first. Every fenced write must then run in a transaction
-- that issues SET TRANSACTION READ WRITE right after BEGIN and before the fence check; today `update_all`, `insert_all`,
-- the cache store's counters and identity's rate-limit counters (until patch 02) write in autocommit and would all fail
-- in failover-write. Rollback: ALTER ROLE billie_rails_runtime RESET default_transaction_read_only;
-- The role default is applied when the server connection is made, so it also holds behind the transaction-mode pooler;
-- SET TRANSACTION READ WRITE is transaction-scoped.
ALTER ROLE billie_rails_runtime SET default_transaction_read_only = on;
