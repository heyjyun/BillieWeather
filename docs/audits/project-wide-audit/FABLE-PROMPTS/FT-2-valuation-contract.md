# FT-2: One valuation contract for Rails and the device (prompt for a fresh Claude Code session, recommended model: Fable)

Copy everything below the line into a new Claude Code conversation started in the repository.

---

You are a senior engineer on BillieWeather, a personal-finance app: a Rails/PostgreSQL website plus a Tauri desktop app
(React + SQLite, `clients/universal`) that share a TypeScript domain package (`packages/finance-core`). Repository:
`/Users/helloworld/Documents/Develop/BillieWeather`. Multi-currency valuation ("what is this account, or the person's net worth,
worth in the base currency on date D") is computed by several readers with different rules. Write one valuation contract and
make the readers agree with it, in phases. Fix the confirmed net-worth misstatement first.

## 1. Required reading

1. `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` (rules override this prompt if they conflict).
2. `docs/audits/project-wide-audit/FABLE-TASK-BACKLOG.md` section FT-2.
3. Findings: `docs/audits/project-wide-audit/raw/A04a.json` (A04a-01), `raw/A04b.json` (A04b-01, -02, -06), `raw/A01-A02.json`
   (A01A02-01, -02), `raw/V1-verification.json` (C1 CONFIRMED, C6 PARTIAL). Probe:
   `docs/audits/project-wide-audit/FABLE-PROMPTS/evidence/V1-C1-portfolio-vs-native-probe_test.rb`.
4. Design docs: `docs/architecture/multi-currency-ledger.md` (especially §2, §4 "Amount resolution" and the purpose-specific bases table, §5
   settlements, §9 known limitations), `docs/architecture/global-currency-fx.md`.
5. Task 01 campaign (another campaign; its files are **read-only** for you): `docs/campaigns/task-01/CURRENCY-PRECISION.md`
   (F1-F16, canonical rounding rules §4, staged plan §5, D5), `ARCHITECTURE.md` (§4a rate-sheet stamps), `MATERIALIZATION-CONTRACT.md`,
   `CROSS-CAMPAIGN-COORDINATION.md` §4 (interface contracts you must keep), `PENDING-OWNER-DECISIONS.md`, `RESUME-CHECKPOINT.md`.
6. Rails code: `app/services/finance/fx/{portfolio,valuation,store,history,registry,preferences,ledger_values}.rb`,
   `app/services/finance/amounts/{native_balances,resolver,display,sql}.rb`, `app/services/finance/{overview_data,account_table_data,
   account_facts,ledger_report,money_units}.rb`, `app/services/finance/reports/fact_provider.rb`,
   `app/services/finance/fixed_assets/{portfolio,converter}.rb`, `app/services/finance/market_data/{portfolio,valuation}.rb`,
   `app/services/finance/receivables/currency.rb`, `app/services/finance/accounting/poster.rb` (~386), `app/models/finance/{book,profile,
   transaction,bank_account}.rb`, `app/controllers/client_api/v1/fx_controller.rb`, and every base-currency read
   (`grep -rn 'currency || "USD"\|base_currency' app/services app/controllers`).
7. Device code: `clients/universal/src/services/{fxCache.ts,fxLedger.ts,ledger.ts (netWorth ~2192)}`, `src/hooks/useFx.ts`,
   `packages/finance-core/src/ledger/domain.ts`, `packages/finance-core/src/universal/currency.ts`.
8. Tests: `test/services/finance/multi_currency/lifecycle_test.rb` (~262-271 subledger scenario),
   `test/services/finance/currency_precision_characterization_test.rb`, `money_units_test.rb`, the fx/amounts tests.

## 2. Rules (non-negotiable)

- Main only: no branches, worktrees, stash, reset, clean or checkout. Never revert, reformat or stage changes you did not make.
- Session label `claude-<first 8 chars of your session id>`. `ops/main-commit.sh claims`, then `ops/main-commit.sh claim <label>
  <path>...` before editing. Never touch a path another session claims (stale claims count). Never `admin-release`.
- Commit only via `ops/main-commit.sh commit <label> -m "<msg>" <paths>` (no `git add -A`/`.`/`commit -a`; other index-changing git
  commands go under `ops/main-commit.sh lock <label> -- git ...`). No AI co-author trailers. Release your claims at the end.
- Before each commit: read `docs/campaigns/local-first-production/STATE.md` and `state.json` and run `python3 -I ops/agent-census.py`.
  If the migration cutover window C0-C9 is open, or a freeze was requested, do not commit yet. Batch commits: each `main` commit triggers
  a Development rebuild on a shared machine.
- **Task 01 files are read-only** while claimed by `claude-eeacfe1b` (check `ops/main-commit.sh claims`):
  `app/services/finance/{materialization*,account_facts,data_deletion,flows,snapshot,spending_breakdown,insight_chat}.rb`,
  `app/services/finance/fx/ledger_values.rb`, `lib/billie_finance_signal.rb`, `db/schema.rb`, the two `db/migrate/20261208*` files.
  Design around them (wrap, do not edit). If the contract truly requires changing them, write the exact proposed diff in your design doc
  and list it as BLOCKED.
- Keep the Task 01 interface contracts: `Finance::Fx::Portfolio.new(user:, on:).value(to:, snapshot:, show_change:)` signature and
  default behaviour shape, `Fx::LedgerValues.new(currency:, assumption_on:, snapshot:)`, `Amounts::NativeBalances`, `AccountFacts`. The
  materialization engine's strict shadow mode must stay green on every suite you touch.
- No Rails migration (schema is claimed). New SQLite migrations only if unavoidable (append-only; installed apps verify checksums;
  never edit an existing one). `packages/finance-core/src/universal/schema.ts` changes must be additive.
- Do **not** activate 3-decimal currencies (owner decision D5 is pending). Rounding changes for 0- and 2-decimal currencies
  follow CURRENCY-PRECISION §4.2 and must be deliberate, with characterization tests updated and the reason stated.
- Never touch Production or shared runtime: :5433, Neon, Cloud Run, Cloudflare, Secret Manager, `/Library/BillieWeather`,
  `ops/local-production/**`, `ops/cloudflare/**`, `ops/cloud-run/**`, `ops/release*.sh`, the Development services :3000/:8100/:5434, the Dev or Stable apps,
  owner SQLite files. Do not run `ops/dev-update.sh run` or `ops/install-dev.sh`.
- Tests: synthetic only. Rails: `RAILS_ENV=test nice -n 15 bin/rails test <files>` against the local test database (port 5432)
  (use `mise exec --` if the shell needs it). Engine shadow:
  `BILLIE_FINANCE_MATERIALIZATION=shadow BILLIE_FINANCE_MATERIALIZATION_STRICT=1` (see task-01 RESUME-CHECKPOINT for setup;
  a scratch PostgreSQL may be needed). Client: `cd clients/universal && nice -n 15 npx vitest run <files>`, `npx tsc --noEmit`;
  finance-core vitest in `packages/finance-core`. No paid APIs, no network.
- FIE V2 branches (`fie-v2*`) are read-only (`git show fie-v2:<path>`). Their extractor depends on `Portfolio#value` defaults.

## 3. The problem, with evidence

1. **Net worth ≠ sum of account rows (A04a-01, verifier C1 CONFIRMED).** `Fx::Portfolio#value` (`fx/portfolio.rb:31-43`) takes each
   account's primary-currency balance from `OverviewData#balances` and adds, for every other currency, the latest
   `finance_currency_balances` (Pocket) row's raw `amount`. `Amounts::NativeBalances#by_account` (`native_balances.rb:30-60`), used by
   the Accounts page rows and their consolidated values, uses `pocket + posted rows after the observation` and, without a pocket, the
   sum of posted foreign rows. So postings after a pocket observation never move net worth, and foreign postings on an account without a
   pocket are dropped. Probe: Portfolio 200.00 USD `complete=true` vs 210 USD consistent with NativeBalances. The auditor's probe:
   13600 vs 13080 CNY. The design doc (multi-currency-ledger.md ~235) says such rows "appear converted in net worth". The existing
   lifecycle test builds holdings from NativeBalances itself and never calls Portfolio.
2. **Stale sheets (A04b-02, C6 PARTIAL).** `LedgerValues`/`History` refuse sheets more than 7 days old (missing). `Portfolio`/`Valuation`,
   `FixedAssets::Converter`, `MarketData::Valuation`, `Report#in_reporting_currency` and the device `valueLocalPosition` accept any age
   and report `complete: true` with only a per-row `stale_reference`. `Reports::FactProvider#balance_points` drops even that. The current-rate
   policy for net worth is documented (multi-currency-ledger §4). The defect is that staleness never reaches totals or series.
3. **Device FX archive (A04b-01).** `fx_controller.rb:11` sends the newest 32 sheets. `fxCache.ts:25,33` stores them unpinned and prunes to 32,
   and nothing pins. `fxLedger.ts:79-81` then marks entries more than about 6 weeks old as missing, so native reports diverge from the web.
4. **Two base currencies (A01A02-01).** `Fx::Preferences#read` uses the default `Book.base_currency` (which `book.rb:23` seeds from
   `Profile.currency` once). About 10 services read `Profile.currency || "USD"` directly. Nothing keeps them in sync.
5. **Seven conversion wrappers (A01A02-02)** with different missing-rate (raise, nil, swallow) and rounding behaviour.
6. **Rounding (A04b-06, CURRENCY-PRECISION F6).** Net-worth additions `round(2)` half-up, USD market values unrounded, and
   `ledger_report.rb:87` changes the number format.

Open questions you must answer in the design (with code evidence or a probe): how unsettled or partially settled foreign manual
entries, `settled_into` rows and settlement amounts in the account currency enter holdings without double counting between the primary
and foreign subledgers; whether Book and Profile currency diverge in any write path; which readers the Task 01 engine serves
from facts (values must stay identical).

## 4. Deliverables

**Phase 0: contract document** `docs/architecture/valuation-contract.md` (commit first):
- Definitions: holdings(account, currency, D); a single base-currency resolver; rate policies (`current_market` for net worth and available
  funds, `historical_ledger` for flows: name each reader and its policy); missing (nil plus counts, never 0); staleness (row and total
  level, how it propagates into series and API payloads); rounding boundaries (per CURRENCY-PRECISION §4.2); a device mirror.
- A reader-by-reader table (Rails and device): current behaviour, contract behaviour, user-visible change, test that pins it.
- A no-double-count argument for primary vs foreign subledgers across the settlement lifecycle (pending, unsettled, partially settled,
  settled, `settled_into`), with worked examples.
- Task 01 interaction: which engine facts depend on which reader; proof that the engine stays value-identical, or the exact Task 01
  change required (listed as BLOCKED).
- A phased plan and rejected alternatives.

**Phase 1:** make `Fx::Portfolio` take non-primary holdings from `Amounts::NativeBalances` (sharing `AccountFacts`), keeping its
signature. Tests: the C1 probe scenario, the lifecycle_test subledger scenario through `Portfolio#value`, a cash-wallet foreign posting,
and net worth = sum of AccountTableData consolidated values.

**Phase 2:** total-level staleness (Valuation → Portfolio → LedgerReport → FactProvider → client payloads), and the device archive fix (pin
the sheets local entries and month-ends need, or stop pruning archive batches, plus an additive `dates=` request parameter if needed).

**Phase 3:** `Finance::BaseCurrency.for(user)` (one source of truth, the other kept in sync or retired as a read source) and the
`Fx::Convert` facade with an explicit policy. Migrate the wrappers one family per commit behind characterization tests, and fix A04b-06 with
`MoneyUnits`.

**Phase 4:** device parity: a shared fixture in `packages/finance-core/fixtures` replayed by a Rails test and a Vitest (net worth, stale,
missing, rounding for USD, JPY and a 3-decimal display case without activating D5).

You may stop after any phase if a blocker appears; leave the rest as a precise plan in the contract doc.

## 5. Acceptance criteria

- C1 scenario: Portfolio net worth = 210 USD. Net worth equals the sum of consolidated account rows for every multi-currency test scenario.
- A 400-day-old sheet produces the same total-level stale or incomplete status in Portfolio, LedgerReport/FactProvider series and the device.
- The device values a 90-day-old EUR entry (Vitest).
- One base-currency resolver; `grep` finds no `|| "USD"` base-currency fallback in `app/services/finance` outside it.
- Strict shadow-mode runs of every touched Rails suite pass. `currency_precision_characterization_test.rb` changes are deliberate and
  explained. tsc and Vitest pass.
- No Task 01 file edited while claimed. No migration. D5 not activated.

## 6. Report

Sections: IMPLEMENTED (commits), TESTED (exact commands and results, including shadow runs), DEPLOYED (Development only, via
`ops/dev-update.sh status`; Production runs a pinned release and is not affected), LIVE VERIFIED (none expected), BLOCKED BY OWNER
ACTION (Task 01 edits needed, owner policy choices such as current net worth on a stale sheet, D5). List user-visible figure changes
explicitly.
