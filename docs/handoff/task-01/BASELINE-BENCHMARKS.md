# Task 01 baseline benchmarks (2026-12-08)

Session `claude-1aaecdfc-bench`. Labels: **VERIFIED** = measured in a run for this document (raw JSON listed in section 8);
**ASSUMPTION** = inferred, not measured. Nothing here touched Neon, Production, the Stable app, :3000/:8100 or an app bundle.

## 1. Machine and conditions

| Item | Value |
| --- | --- |
| Machine | Apple M6, 12 cores, 16 GB, macOS (Darwin 27.2) |
| Database | scratch PostgreSQL 18 on 127.0.0.1:55433 (`fsync=off`, `synchronous_commit=off`, `shared_buffers=1GB`), Redis on :56380, test DB `..._test_BillieWeather77`; baseline checkout got its own DB `untitled_application_test77`. Both deleted afterwards |
| Ruby / Rails | Ruby 4.0.10 (mise), Rails 8.1.4.1 |
| Current main | `4a1ed146` when the session started; page runs executed on `920dce5f` (full L4 run) and `1981873f` (all later runs); the files under test did not change between them except as noted |
| Baseline | `2ca0ff16` (harness only), exported with `git archive 2ca0ff16 | tar -x`, `node_modules` symlinked, `app/assets/builds` copied from main (server timing does not depend on asset content; ASSUMPTION that bundle differences are irrelevant) |
| Load | NOT idle. Load average 4.3 to 8 (12 cores) during the small-ledger and L3 runs; 5 to 13 during L4. Other sessions ran an OCR benchmark (node), a bun process and Chrome/VS Code throughout. Each run logged `uptime` and top processes in `small.log`, `small2.log`, `l4.log`. Only one benchmark of mine ran at a time |
| Method | main and baseline runs were interleaved (main, base, main, base) so shared noise hits both. Wall = P50 of the warm requests (`PERF_RUNS` warm runs after one discarded cold request) |

Limits: local database with about 0 ms round trip, so wall time is Ruby plus query execution. `est = wall + q x 22 ms`
is an estimate for a database one network hop away, NOT a Production measurement (ASSUMPTION about the 22 ms figure,
taken from PERFORMANCE_ARCHITECTURE.md). With the machine shared, differences under about 15 % between single runs are noise.

## 2. Reproduce

    S=<scratch>; B=/opt/homebrew/opt/postgresql@18/bin
    $B/initdb -D $S/pgdata -U billie --auth=trust
    $B/pg_ctl -D $S/pgdata -o "-p 55433 -k $S -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c shared_buffers=1GB" -l $S/pg.log -w start
    redis-server --port 56380 --save '' --daemonize yes --dir $S
    mise exec node@24.15.0 -- corepack enable --install-directory $S/bin     # yarn shim, see PERFORMANCE-CLOSURE.md
    eval "$(mise env -s bash)"; export PATH=$HOME/.local/share/mise/installs/node/24.15.0/bin:$S/bin:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
    export RAILS_ENV=test DATABASE_HOST=127.0.0.1 DATABASE_PORT=55433 DATABASE_USERNAME=billie REDIS_URL=redis://127.0.0.1:56380/1 TEST_ENV_NUMBER=77; unset DATABASE_URL
    bin/rails db:create db:schema:load
    # pages (run in the checkout under test; baseline: git archive 2ca0ff16 into a scratch dir first, then db:create db:schema:load there)
    PERF_LEVEL=L1 PERF_RUNS=9 PERF_LABEL=x PERF_PAGES=transactions,account_edit,overview,reports,reconciliation bin/rails test test/performance/page_benchmark.rb
    PERF_LEVEL=L4 PERF_RUNS=5 PERF_LABEL=x PERF_PAGES=transactions,account_edit,categories,insights,tax,statements,forecast,next_steps bin/rails test test/performance/page_benchmark.rb
    # calculators and write side (script in the appendix, kept outside the repo)
    CALC_OUT=<dir> CALC_LABEL=main CALC_LEVEL=L2 bin/rails test <dir>/calc_bench.rb
    # consistency scenarios
    CONSISTENCY_LEVEL=L2 bin/rails test test/consistency/scenarios_smoke_test.rb

## 3. Small-ledger regressions (task 1 and the two added items)

Numbers are wall P50 in ms, baseline -> main. Several full runs per level, interleaved: L1 4 runs (2 x 9 warm, 2 x 25 warm),
L2 2 runs (9 warm), L3 2 runs (9 warm). Cell = median of the runs' P50; the range in brackets is min..max across runs. q = round trips (identical in every run).

| Page | q | L1 ms | L2 ms | L3 ms | est P50 L1 / L3 (ms) | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| Transactions | 21->10 (L3 20->9) | 32.0 -> 34.6 [25.9..42 vs 25.9..37] | 48.1 -> 59.8 [46..50 vs 49..70] | 113.5 -> 112.6 [97..130 vs 104..121] | 495->257 / 570->302 | **Noise at L1/L3, wall parity; not a regression.** The doc's "103 -> 121" falls inside both builds' scatter (baseline itself measured 97 and 130). Round trips halved, so est drops by about 45 %. The one L2 high (70 ms) coincided with a load spike (p95 137 ms); the paired r1 run was 49.4 vs 50.0. Allocations equal (+1 to 3 %). Expected trade-off: batching code adds Ruby work about equal to the saved local round trips |
| Account edit | 20->13 | 42.0 -> 35.5 | 69.2 -> 68.5 | 296.9 -> 204.4 | 478->317 / 735->473 | **Noise at L2 (69 vs 72 reproduces as 69.2 vs 68.5, identical).** Faster at L1 and L3; allocations down 40 % (L2) and 83 % (L3) |
| Overview (page) | 13->4 | 11.0 -> 10.4 | 13.6 -> 10.5 | 12.9 -> 13.8 | 297->99 / 300->100 | **Parity (about 10-14 ms both).** There is no CPU work to save locally; the gain is the 9 fewer round trips (est 300 -> 100 ms) |
| Reports (added) | 43->29 (L2 54->30, L3 89->30) | 45.4 -> 35.3 [39..51 vs 33..42] | 118.4 -> 77.8 | 567.7 -> 274.8 | 990->680 / 2530->934 | **No regression: main is faster at every level in every paired run.** The reported "52 -> 88 ms" at L1 was not reproduced (main 33 to 42 ms in 6 runs including 2 x 25 warm; cold first request 68 ms on both builds). Likely a single run or a cold request under load |
| Reconciliation (added) | 32->26 (L3 37->30) | 80.5 -> 67.2 [69..108 vs 63..72] | 316.8 -> 194.4 | 1698.7 -> 822.8 | 783->638 / 2673->1503 | **No regression: faster at every level.** The reported "93 -> 153 ms" at L1 was not reproduced (main 63 to 72 ms; baseline 69 to 108). The cold first request is 92 ms on main vs 79 to 129 ms baseline, so even that does not match. Allocations -35 % (L1), -61 % (L2), -75 % (L3) |

Conclusion: of the five suspect small-ledger rows, none is a real regression. Transactions L3, Account edit L2 and Overview L3 are
wall-time parity with fewer round trips (expected trade-off with a ~0 RTT local database: the batching cost is about what a
local round trip costs, and the gain appears only with network latency, estimated not measured). Reports and Reconciliation
improve everywhere. PERF_SHAPES was not needed since no page regressed. VERIFIED for round-trip counts, allocations and the
paired wall times; the est column is an ASSUMPTION about the network.

## 4. L4 (1M entries, 300 accounts) re-measurement

Generation of the L4 ledger takes 24 to 28 s here (not minutes), a page run of the 8 suspect pages 5 runs about 9 min, so L4 was feasible in isolation (VERIFIED, total 9 m 13 s including generation).
Three runs were done. Run A (5 warm, load 5 to 13, commit 920dce5f) was **contaminated** (categories 32.7 s, Insight 23 s: the load-average
peaked at 13 during the run while another session's OCR benchmark ran). Runs B and C (3 warm, load 5 to 8, 1981873f) agree with each other. Use C.
Baseline L4 was not re-run; the "before" column is the number in PERFORMANCE_ARCHITECTURE.md (not re-verified).

| Page | q | Run A ms (contaminated) | Run B ms | Run C ms (use) | C db ms | C est P95 ms | doc "after" | doc "before" |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Transactions | 9 | 345 | | 270 | 101 | 496 | 286 | 293 |
| Account edit | 13 | 977 | 835 | 645 | 365 | 972 | 684 | 1171 |
| Categories | 26 | 32730 | 9453 | 9324 | 1276 | 10024 | 7516 | 30132 |
| AI Insight | 38 | 23218 | | 9006 | 1628 | 10170 | 7442 | 38010 |
| Tax | 32 | 20089 | 11707 | 9843 | 1727 | 11382 | 8038 | 26532 |
| Statements (paginated) | 8 | 306 | | 211 | 53 | 404 | 2784 (unpaged) | 15834 |
| Forecast | 34 | 6633 | | 8656 | 1216 | 9926 | 5902 | 14489 |
| Next steps | 41 | 6603 | | 8209 | 1490 | 9663 | 6039 | 15420 |

Findings (VERIFIED): the doc's "after" figures are reproduced to within 10 to 30 % for Transactions, Account edit, Categories, Insight
and Tax; the 4x Run A outliers were contention, not a regression. Forecast and Next steps are 40 % above the doc value in C but
below it in A (6.6 s), so they are within the noise of a loaded machine (their cost is the Prophet fit, CPU bound). Categories, Insight and
Tax remain 9 to 10 s at 1M entries: db time is only 1.3 to 1.7 s, the rest (about 8 s) is Ruby (42 to 45 million allocations each),
i.e. row-by-row conversion in `Fx::LedgerValues#grouped` for the non-direct set and the per-category work, not round trips.

### Statements after pagination (commits 3d43043b, 7ea6ec69)

| Level | Round trips | Wall P50 (ms) | HTML bytes | Rows rendered |
| --- | --- | --- | --- | --- |
| L4 (run C) | 8 | 211 (A: 306) | 110,042 (was 17 MB unpaged at L4) | 25 per page by design (ASSUMPTION: not counted in the harness; bytes are the evidence) |
| earlier docs | 9 | 2784 | 17 MB | all |

HTML shrank by about 99.4 % and wall by about 13x at L4 (compared with the doc's unpaged value, not re-measured on baseline). Constant 8 round trips.

## 5. Task 01 calculator baselines (main `1981873f`, test env, script in the appendix)

One call per row (`once`) or P50 of 4 warm calls after the cold one. ms = wall, db = time in the driver, q = statements, w = write statements,
alloc = Ruby objects allocated. Load 5.6 to 7.1 (OCR benchmark and bun running). L4 was not run for these (instruction: only if it had already run).

| Calculator | Level | cold ms | P50 ms | db ms | q | alloc |
| --- | --- | --- | --- | --- | --- | --- |
| `Finance::AccountFacts` (groups + summary + observed) | L1 | 22.0 | 6.6 | 1.1 | 3 | 11,397 |
| | L2 | 44.6 | 22.1 | 5.3 | 3 | 32,939 |
| | L3 | 205.6 | 175.3 | 72.9 | 3 | 108,286 |
| `BalanceSync.summary` | L1 | 8.6 | 5.9 | 0.4 | 3 | 11,179 |
| | L2 | 32.9 | 16.9 | 0.7 | 3 | 32,110 |
| | L3 | 131.3 | 98.1 | 2.4 | 3 | 105,380 |
| `BalanceSync.reconciliation_evidence` | L1 | 12.4 | 7.4 | 0.8 | 4 | 17,350 |
| | L2 | 28.5 | 26.5 | 2.9 | 4 | 79,258 |
| | L3 | 202.4 | 205.0 | 27.3 | 4 | 564,470 |
| `Fx::LedgerValues#grouped` (live, :category) | L1 | 11.5 | 5.9 | 1.3 | 3 | 28,970 |
| | L2 | 36.5 | 37.5 | 7.3 | 3 | 183,597 |
| | L3 | 385.1 | 361.8 | 62.9 | 3 | 1,468,757 |
| `Finance::OverviewData` (8 sections) | L1 | 206.7 | 27.7 | 7.5 | 22 | 70,447 |
| | L2 | 246.0 | 78.6 | 30.1 | 22 | 179,366 |
| | L3 | 633.5 | 276.1 | 174.5 | 22 | 277,574 |
| `Fx::Portfolio#value` | L1 | 12.3 | 8.9 | 1.4 | 5 | 13,415 |
| | L2 | 32.8 | 27.0 | 6.2 | 5 | 36,984 |
| | L3 | 227.1 | 121.8 | 49.5 | 5 | 119,507 |

Observations (VERIFIED): all read paths use a constant 3 to 5 statements (22 for the whole overview) independent of the ledger size; time grows roughly
linearly with entries (L2 -> L3, 10x data = 5 to 10x time). The wall time is mostly Ruby (AccountFacts L3: 175 ms wall vs 73 ms in the database;
`grouped` L3: 362 vs 63 ms). `grouped` is the heaviest single calculator per call (1.5 M allocations at 100k entries) because the synthetic ledger has 20 % foreign-currency rows
that take the row-by-row path. The first (cold) AccountFacts call is cheaper than the cold OverviewData (autoloading).

### Write side (1,000 rows)

| Operation | L1 ms | L2 ms | L3 ms | q (w) | alloc |
| --- | --- | --- | --- | --- | --- |
| `StatementImporter` 1,000-row CSV, one account | 1,324 | 2,374 | 2,702 | 69 / 71 / 103 (16) | 5.0 / 5.5 / 9.6 M |
| create 1,000 manual entries (`Ledger#bulk`, setup) | 668 | 2,301 | 770 | 11 (3) | 0.8 M |
| `Ledger#delete` x500 one by one | 1,460 | 5,273 | 2,184 | 5,500 (1,500) = 11 per entry | 1.45 M |
| `Ledger#batch` delete x500 (the app's cap per call) | 1,214 | 3,813 | 2,767 | 5,501 (1,500) | 1.47 M |
| `Ledger#purge` x1,000 one by one (trashed rows) | 4,203 | 6,902 | 8,444 | 19,000 (8,000) = 19 per entry | 4.3 M |

Per 1,000 entries deleted and purged: about 22,000 + 19,000 statements; at the estimated 22 ms per statement that is **an estimate of 7 to 15 minutes**
of pure round-trip time on a networked database (not measured; ASSUMPTION about RTT, the local numbers are 3 to 8 s per 500-1000 entries).
Importing is cheap by comparison (69 to 103 statements per 1,000 rows). `Ledger#delete`, `#batch`, `#purge` have no bulk mode, unlike `#create` (`Ledger#bulk`).
The L1 vs L2 vs L3 differences in the write rows are mostly noise from the shared machine (L2 > L3 in some rows), the statement counts are exact. Consequence for Task 01: any
materialized figure that is recomputed per entry on delete/purge would multiply these 11 to 19 statements per entry.

### Consistency scenarios (VERIFIED, load 7 to 8)

`CONSISTENCY_LEVEL=L1`: 8 tests, 236 assertions, 0 failures; slowest `interrupted_jobs` 4.2 s, `concurrent_mutations` 3.4 s, others 0.3 to 1.0 s (about 11 s total).
`CONSISTENCY_LEVEL=L2`: 8 tests, 411 assertions, 0 failures; `interrupted_jobs` 2.7 s, `deletion` 1.4 s, `bulk_import` 1.3 s, others 0.7 to 1.1 s (about 9 s total). L3 and L4 smoke runs were not done.

## 6. What this means

1. The performance campaign's round-trip reductions are real and reproduce (Overview 13->4, Transactions 21->10, Reports 43->29, Reconciliation 32->26, Account edit 20->13).
2. No small-ledger page is slower in a way that is distinguishable from noise. Pages whose wall time is the same locally are the ones whose gain comes only with latency.
3. At 1M entries the heavy pages (Categories, Insight, Tax, Forecast, Next steps) cost 6 to 10 s each, dominated by Ruby (allocations 30 to 45 M), not by the database or by round trips.
4. The write side (delete, purge) costs 11 to 19 statements per entry; any engine that must update derived data on every mutation has to be batched.

## 7. VERIFIED vs ASSUMPTION

VERIFIED: all page, calculator, write and consistency numbers above (raw files below); round-trip counts; the contamination of run A (compare run A with B and C).
ASSUMPTION: the 22 ms/statement estimate and everything derived from it (est columns, the 7 to 15 minute figure); Production behaviour; the copied asset bundle not affecting
baseline timing; Statements rendering 25 rows; "before" L4 numbers (taken from PERFORMANCE_ARCHITECTURE.md, not re-run); that the 52->88 and 93->153 ms reports came from single noisy or cold runs.
Not done: L4 calculator baselines, L3/L4 consistency smoke, baseline L4 page run, PERF_SHAPES (not needed).

## 8. Raw results (outside the repo)

`/private/tmp/claude-502/s/566453252904/scratchpad/bench-results/` (a copy also in `.../scratchpad/bench/`): `small-{main,base}-r{1,2}-{L1,L2}.json`, `small25-{main,base}-r{3,4}-L1.json`,
`l3-{main,base}-r{1,2}-L3.json`, `l4-main-L4.json` (run A), `l4b-main-L4.json`, `l4c-main-L4.json`, `calc-main-L{1,2,3}.json`, logs `small.log`, `small2.log`, `l4.log`, `calc.log`
(each run's load average and top processes), runner `run.sh`, `env.sh`. A scratch directory may be cleaned by a reboot; the tables above are the durable record.

## Appendix: calculator and write-side script (`calc_bench.rb`, not committed to the repo)

```ruby
require "test_helper"
require "csv"
require "json"
require "/Users/helloworld/Documents/Develop/BillieWeather/test/performance/support/synthetic_ledger"
require "/Users/helloworld/Documents/Develop/BillieWeather/test/performance/support/probe"

# CALC_LEVEL=L1 CALC_LABEL=x bin/rails test /path/calc_bench.rb   (runs inside the test transaction; nothing committed)
class CalcBench < ActiveSupport::TestCase
  REPS = Integer(ENV.fetch("CALC_REPS", "5"))

  def measure(name)
    samples = (1..REPS).map do
      ActiveRecord::Base.connection.clear_query_cache
      s = BilliePerf::Probe.measure { yield; [0, 0] }
      s
    end
    warm = samples.drop(1)
    row = {cold_ms: samples.first.wall_ms.round(1), p50_ms: BilliePerf::Probe.percentile(warm.map(&:wall_ms), 50).round(1),
           db_ms: BilliePerf::Probe.percentile(warm.map(&:db_ms), 50).round(1),
           queries: warm.last.queries, writes: warm.last.writes, allocations: warm.last.allocations}
    @out[name] = row
    puts format("%-34s cold %9.1f  p50 %9.1f  db %9.1f  q %4d  w %4d  alloc %10d", name, row[:cold_ms], row[:p50_ms], row[:db_ms], row[:queries], row[:writes], row[:allocations])
  end

  def once(name)
    s = BilliePerf::Probe.measure { yield; [0, 0] }
    @out[name] = {ms: s.wall_ms.round(1), db_ms: s.db_ms.round(1), queries: s.queries, writes: s.writes, allocations: s.allocations}
    puts format("%-34s %9.1f ms  db %9.1f  q %5d  w %5d  alloc %10d", name, s.wall_ms, s.db_ms, s.queries, s.writes, s.allocations)
  end

  test "calculators" do
    level = ENV.fetch("CALC_LEVEL", "L1")
    @out = {}
    n, a = BilliePerf::SyntheticLedger.level(level)
    user = create(:user)
    t = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    BilliePerf::SyntheticLedger.new(user: user, transactions: n, accounts: a).generate!
    puts "#{level}: #{n} entries / #{a} accounts generated in #{(Process.clock_gettime(Process::CLOCK_MONOTONIC) - t).round(1)} s"
    today = user.finance_today
    profile = user.finance_profile
    accounts = user.finance_bank_accounts.ordered.to_a
    cur = profile.currency
    ActiveRecord::Base.connection.clear_query_cache

    measure("AccountFacts one pass") { f = Finance::AccountFacts.new(user: user, today: today, profile_currency: cur); f.groups; f.summary; f.observed }
    measure("BalanceSync.summary") { Finance::BalanceSync.summary(user: user) }
    measure("BalanceSync.reconciliation_evidence") { Finance::BalanceSync.reconciliation_evidence(user) }
    measure("Fx::LedgerValues#grouped (category)") do
      Finance::Fx::LedgerValues.new(currency: cur).grouped(user.finance_transactions.live.included, :category)
    end
    measure("OverviewData all 8 sections") do
      period = Finance::DashboardPeriod.new(today: today)
      data = Finance::OverviewData.new(user: user, profile: profile, accounts: accounts, account: nil, currency: cur, period: period, today: today)
      Finance::OverviewData::SECTIONS.each { |s| data.public_send(s) }
    end
    measure("Fx::Portfolio#value") { Finance::Fx::Portfolio.new(user: user, on: today).value(to: cur) }

    # write side
    account = Finance::BankAccount.create!(user: user, manual: true, name: "WRITE", custom_name: "WRITE", account_type: "checking", currency: "USD", opening_balance: 0, opening_balance_on: nil, balance_snapshot: false)
    rows = Array.new(1000) { |i| [(today - 300 + i % 200).iso8601, "BENCH MERCHANT #{i}", format("-%d.%02d", 1 + i % 90, i % 100)] }
    text = CSV.generate { |o| o << %w[Date Description Amount]; rows.each { |r| o << r } }
    upload = Rack::Test::UploadedFile.new(StringIO.new(text), "text/csv", original_filename: "bench.csv")
    once("StatementImporter 1000-row CSV") { Finance::StatementImporter.new(user: user, file: upload, currency: "USD", bank_account: account).call }
    imported = user.finance_transactions.where(bank_account_id: account.id).count
    puts "imported rows: #{imported}"
    @out["imported_rows"] = imported

    ledger = Finance::Ledger.new(user)
    manual = nil
    once("setup: create 1000 manual entries") do
      manual = ledger.bulk { Array.new(1000) { |i| ledger.create(kind: "expense", amount: format("%d.%02d", 1 + i % 50, i % 100), booked_on: (today - 100 + i % 90).iso8601, account_id: account.id, description: "PURGE #{i}") } }
      manual = user.finance_transactions.where("description LIKE 'PURGE %'").to_a
    end
    puts "manual rows: #{manual.size}"
    half = manual.first(500)
    once("Ledger#delete x500 (one by one)") { half.each { |e| ledger.delete(e) } }
    once("Ledger#batch delete x500 (cap 500)") { ledger.batch(manual.last(500).map(&:id), {action: "delete"}) }
    trashed = user.finance_transactions.where("description LIKE 'PURGE %'").where.not(deleted_at: nil).to_a
    puts "trashed rows: #{trashed.size}"
    once("Ledger#purge x#{trashed.size} (one by one)") { trashed.each { |e| ledger.purge(e) } }
    once("Ledger#bulk purge x500 (bulk block)") { ledger.bulk { trashed.first(0).each { |e| ledger.purge(e) } } }
    @out.delete("Ledger#bulk purge x500 (bulk block)")

    File.write(File.join(ENV.fetch("CALC_OUT"), "calc-#{ENV.fetch("CALC_LABEL", "run")}-#{level}.json"), JSON.pretty_generate({level: level, entries: n, accounts: a, commit: `git rev-parse --short HEAD`.strip, results: @out}))
  end
end
```
