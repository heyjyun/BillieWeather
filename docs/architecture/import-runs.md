# Large imports: batched writes and durable import runs

Status: implemented 2026-12-01 (Demo Data Studio library and simulated imports). Code:
`app/services/finance/import_batch.rb`, `app/services/finance/bulk_insert.rb`, `Finance::Ledger#bulk`,
`Finance::ReceivableInvoice.import_histories!`, `app/services/demo_studio/library_importer.rb`,
`app/services/demo_studio/import_run.rb`.

## Root cause (measured)

Production runs Rails on Cloud Run (1 vCPU) against Neon. Every SQL round trip costs about **21 ms** there.
The Rails request logs from 2026-12-01 show this: D1 took 6,861 queries and 163.3 s of ActiveRecord time, D6 took
7,296 queries and 168.3 s, D5 took 12,658 queries and 265.2 s, and single-query requests took 21–42 ms. Locally
each query takes about 0.3 ms, so local runs hid the problem. The library import issued 7k–19k queries per
profile:

| Source | Why it repeated |
| --- | --- |
| `StatementImporter#finish_after_import` | recategorize **all** Uncategorized rows and BalanceSync after **each** of 100–300 monthly statements (quadratic CPU, ~17 queries per statement) |
| per-statement context | row lock, profile, checksum lookup, Categorizer + CategoryTree reload, S0 usage row, receipt check, duplicate-detector read |
| `Finance::Ledger#create` per ledger row | lock, account lookup, merchant lookup, Category validity/kind queries, INSERT, audit INSERT, profile touch (~11 per row; D2: 1,301 rows → 14,032 queries) |
| receivables | `record_payment!`: lock, reload, payment INSERT, status update (~9 per invoice; D4: 881 invoices → 7,892 queries) |
| consistency check | one COUNT per statement |

At 21 ms each, D2 (19,077 queries) needed about 400 s and could never finish inside the 300 s request timeout.

## Phase 1: the same writes with few round trips

- `Finance::ImportBatch` (one complete import for one person): takes the lock once and shares one Categorizer
  and one CategoryTree. It reads stored rows once per account and extends them with every inserted row, so
  duplicate verdicts stay identical. It also checks checksums and receipts once and records S0 usage once.
  Recategorize and BalanceSync run once, in `finish!`. Both depend only on the final rules, categories and
  statements, so running them once leaves the same state as running them after every statement. Tests and
  local benchmarks compared every transaction row field by field.
- `Finance::Ledger#bulk`: every entry goes through the same `create` checks and model `validate!`. A refused
  entry raises `Ledger::Invalid` at its own call. Valid entries, transfer links and audit events are written
  with `Finance::BulkInsert` (uuids assigned in Ruby, ids matched back by uuid).
- `ReceivableInvoice.import_histories!`: replays payments, write-offs, credit notes and holds with the rules of
  `record_payment!`, `write_off!` and `update!` on unsaved records, validates every invoice and payment, then
  makes two INSERTs.
- `Finance::Category.with_lookup_cache`: inside the block, `valid_for?` and `kind_of` read the person's
  categories once. Any category write clears the cache.
- The bulk transaction insert of statement rows is unchanged.

Ordinary uploads (`BatchStatementImport`, at most 10 files) keep their per-file transaction, including the
follow-up that rolls a file back on failure (a tested product rule). They are bounded and stay synchronous.

## Phase 2: durable import runs (no worker, no new infrastructure)

What Production can run: `config.active_job.queue_adapter = :inline`, no Solid Queue, GoodJob or Sidekiq
worker, no Redis. Cloud Run `billie-prod-rails` has CPU throttling on, which gives CPU only while a request is
being handled, plus minScale 0, concurrency 10 and a 300 s timeout. A thread left running after the response
would get almost no CPU, and the instance can be stopped at any time.

So the run is a durable state machine in PostgreSQL, stored in `demo_studio_workspaces.summary["import"]`
(no migration). Its work executes **inside requests**:

- `ImportRun.enqueue!` queues the run idempotently. It refuses a workspace that already holds data; Reset
  provisions a new synthetic user.
- `work!` takes a lease (row lock plus `lease_until`), so only one worker runs a workspace at a time. It then
  runs steps for up to 100 s. Each step is one transaction that also saves its checkpoint, so a step is
  either written and recorded or not at all.
- Library steps: `prepare` (profile, accounts) → `statements` (60 per step) → `ledger` (500 rows per step) →
  `records` (receivables, recurring bills, budgets, fixed assets) → `finalize` (follow-up once, consistency
  check, `ready`) → `evaluate`. The workspace is `ready` only after `finalize` commits.
- Create and Reset do up to 20 s of work inline, which is enough for a simulated workspace or a short window.
  The workspace page (`public/demo-studio-import.js`) then calls `POST /demo-studio/workspaces/:id/work` until
  the run finishes. `GET /demo-studio/workspaces/:id/import` returns the status as JSON for any client.
- A failed step rolls back and is retried, up to 3 attempts. After that the run is `failed` and keeps its
  error, and Continue (`retry_import`) resumes from the checkpoint. Cancel stops the run between steps, and
  Reset removes partial data. The operator's authorization is checked at every step.
- A workspace that the old synchronous import left `pending` or `generating` with no run is reported as
  failed and interrupted, never as complete. Its request was cut off and its single transaction rolled back.
- `bin/rails demo_studio:imports:work` continues queued runs from a shell.

Cost: none added. The work is billed as ordinary request time. If imports must ever continue with no browser
open, the options are a Cloud Run Job running `demo_studio:imports:work` (billed only while it runs), or "CPU
always allocated" on the service. The second is instance-based billing for the whole instance lifetime,
roughly $0.08 per instance-hour at 1 vCPU and 2 GiB, about $57 a month for an always-on instance. Neither is
needed for the Studio.
