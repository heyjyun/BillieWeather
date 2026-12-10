# 15 Applier can write a value into the wrong column after a replay plus a column drop (CONFIRMED, low likelihood, silent standby corruption)

File: ops/local-production/sync/neon_sync.py:351-365 and 403-406.
pgoutput describes a relation once per decoding session. `rels` is filled while parsing the whole batch, so when the
apply loop starts it holds the LAST description of each table. Transactions at or below `applied_lsn` are skipped
together with their relation messages. If the only description of the old row format sits in a skipped transaction
(crash between the Neon commit and the slot advance) and a migration changed the table later in the same batch, old
tuples are zipped with the new column list. With a dropped middle column an UPDATE writes the dropped column's value
into the next column and the run exits 0.
Reproduced: test_sim_sync.py::test_5 (Neon row (2,'a2x','b2') vs local (2,'a2x','c2'), rc 0).
Fix: replay relation messages in stream order, including those of skipped transactions. The old-format change then
names the dropped column, PostgreSQL rejects it, the batch rolls back and the applier stops (fail closed).
Separate, not fixed here: any column drop/rename with old-format changes still pending in the slot stops the applier
until a re-copy; upgrade.py runs db:migrate without draining the slot first. Additive migrations are unaffected.

Reproduction (helper agent, preserved): `repro/agentA/` (`FD08_TREE=<tree with ops/> FD08_TMP=<scratch dir> pytest test_sim_failback.py test_sim_sync.py`, PostgreSQL 18). Results above are the helper's; not re-run in the pre-Fable triage.
