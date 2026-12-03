# BillieWeather takeover and release record

**Production application update blocked; Production database update completed.** The serving application remains `00fe49049f9e311e2c2fea85988eaa81dc1156d1`. The subsequent migration gate for source `f9f34143fc1516980c2ac52f44d26f1b37c0d5b7` passed. No application rollout receipt for the newer integration exists at this checkpoint. The independent verification below separates the observed database, client build and application states.

## December 3 integration checkpoint

| Area | Evidence and scope |
|---|---|
| Database | The owner subsequently authorized data-preserving retirement in both environments. The original destructive version `20261203140000` remains deferred. Its replacement `20261203200000` checks for populated secrets and preserves nonsecret metadata. Development passed encrypted backup, PostgreSQL 18 restoration and an up/down comparison, and retained four metadata rows. Production independently passed encrypted backup, PostgreSQL 18 restore and migration rehearsal. A8 applied the two rehearsed migrations. Read-only verification found 14 users, zero retired columns, zero archived metadata rows, real receipts for `20261203200000` and `20261203201000`, and no receipt for the deferred original. [Database and recovery record](OTP_PRODUCTION_MIGRATION_REVIEW.md) |
| Serving and rollback | `billie-prod-rails-00018-bgx` and `billie-prod-identity-00012-wzw` remain the serving application revisions. Both health endpoints returned 200, with an expected anonymous 401 at the protected account endpoint. The earlier Rails revision 00017 reads the retired columns and now requires a coordinated database restore or a compatible forward fix. The earlier release table below describes the December 2 rollout. |
| Windows and CI | The hosted run for `f9f34143` passed its shared Linux tests and Windows desktop build. A4 verified the Windows MSI/NSIS archive. The macOS job failed at the OCR worker. The current Linux OCR E2BIG failure is a separate tracked blocker. The Windows build establishes a receipt for that commit only; subsequent changes have their own build requirements. [Universal client run](https://github.com/heyjyun/BillieWeather/actions/runs/47050723312) |
| OCR ownership | The original OCR lead received the coordination message, released only the clean dependency lockfile and confirmed a scheduled 05:51 Chicago restart. That is a scheduled restart, not confirmation of a completed repair. The `ws` update to 8.23.1 is in `d327183c`; A0 reported zero findings from npm audit. Engine paths, unfinished OCR work and its repair remain with the original owner. |
| Accounts and reporting | `0d914b8e` integrated the licensed FDIC directory. `93d68f1d` added atomic reviewed multi-currency accounts, cards and holdings; `e14e041b` made asset/financing replay dependency-aware. `ccc66521` includes dated fixed-asset market values in reported net worth, and `aafc5127` withholds the total when a holding lacks a valuation. Shared Accounts provenance remains open for reconciliation. |
| Financing and shared devices | `18bb485e` binds replay receipts to the owner-confirmed allocation. `ba951a14` queues explicitly reviewed Website allocations for offline delivery, and `cc3c411d` covers revoked-session access to institutions and loan allocation. These commits are on main and have no newer serving-application receipt. |
| Earlier audit findings | `f870ed2e` adds Business history reconciliation, invoice write-offs and retry for missing rates; `63750bbd` covers partial/grouped settlements on local and authenticated server books. `77316522`, `a87c7b06` and `270e0b28` address ambiguous institution names, the native history fixture and the privacy/transport guards. `97a7194d` records BAIE layer bindings and per-environment secret version metadata. These supersede the corresponding historical findings below. No owner product acceptance is claimed. |

## December 2 application rollout and migration evidence

| Target | Release evidence |
|---|---|
| Committed source | `00fe4904` refreshed the Production Web bundles from the integrated client sources. The release was built from that revision, excluding unfinished working-tree edits, including OCR. |
| Synthetic Neon Development | The pinned target and server marker matched. Among 28 users, four values were non-NULL in consumed_timestep and four in otp_required_for_login. All five other counts were zero. The deferral preserved the data. No cleanup migration receipt exists. |
| Development services | Build 787 was installed and serving. Its repeatable-read backfill recorded 35 primary subledgers, one posting subledger and 548 original amounts. All 36 balances were unchanged. Verification found zero cache or journal mismatches and zero eligible Business books. |
| Neon Production | The target and read-only marker were verified. Among 14 users, all seven non-NULL counts were zero. Release migration applied 20 pending Rails migrations. Rehearsal created 23 tables, reaching 217, and existing counts were preserved. Both environments have zero receipts for the deferred cleanup. |
| Migration compatibility | `6a71118a` preserved the original OTP removal unchanged under `db/deferred/`. Compatibility migration `20261203160000` preserves existing column values and can recreate missing nullable columns. Earlier Rails authentication logic can continue reading those columns. |
| Database recovery | Fresh encrypted backup `production-20261203T050617Z.dump.gpg` passed the PostgreSQL 18 restore and migration rehearsal. Neon restore reference `release-restore-20261203-050647` is branch `br-super-tooth-bdokup0u`. An application traffic rollback would leave the database migrations in place. |

### Production traffic and health

| Service | New revision | Traffic and observed health |
|---|---|---|
| Rails | `billie-prod-rails-00018-bgx` | 100%. `/up` returned 200 and the unauthenticated client account endpoint returned the expected 401. The five configured feature checks passed, including the expected access controls on receivables, forecast and module-preference routes. |
| Identity | `billie-prod-identity-00012-wzw` | 100%. `/health` returned 200. The separate Identity check confirmed registration, mandatory email verification, Postmark configuration and application CORS. |

During the first rollout attempt, the local Python verifier rejected the certificate chain and traffic was rolled back. A8 retried with the system trust roots, and the checks passed. Receipts for the frozen SHA are `production-images.json`, `production-rollout.json`, `identity.log` and the release gate logs under `~/BillieWeather-Releases/audit/00fe49049f9e311e2c2fea85988eaa81dc1156d1/`.

### Production artifacts

| Service | Fresh image | Cloud Build ID | Previous serving revision and immutable rollback digest |
|---|---|---|---|
| Rails | `us-east5-docker.pkg.dev/billieweather/billie-images/rails@sha256:c8e48ca4249de43c1db08c9b651cb7614286926fec19ded29ac48200d416d697` | `ef7dac9f-0317-4ad3-9ac3-3f96f6425db0` | `billie-prod-rails-00017-klt`, `sha256:0254c2e018cc6bb2dd38975a9c6028486354b9b481566d103b55ee183336db88` |
| Identity | `us-east5-docker.pkg.dev/billieweather/billie-images/identity@sha256:6beb2bf39f263489ccf7c1082c58a2d653e2f7976b5220ea1aaa51ea883527ee` | `e05f7085-af16-4497-ae06-2dc2547f96d9` | `billie-prod-identity-00011-5zq`, `sha256:276dba79a69a4128add401f848b9df7c9dad8aae6525c7cf9ff046ad66d92227` |

Rails and Identity serve https://api.billieweather.com and https://id.billieweather.com respectively. The preceding Rails image was tagged with source `d96338147d8812a397fbe4fa07b623f986f432bf`. Multiple source tags pointed to the preceding Identity image. The verified-registration release check validates the intended page and its pinned Identity origin (`60e54830`). The pre-rollout evidence and the owner’s deferral are recorded in [the migration review](OTP_PRODUCTION_MIGRATION_REVIEW.md).

## Ownership and dependencies

| Logical role | Executor and responsibility | Scope at the checkpoint |
|---|---|---|
| A0 | Primary Codex agent | Main integration, ownership transfers, financial decisions and final verification. |
| A1 | Ownership research agent and independent report writer | Original inventory, claim reconciliation and this report only. |
| A2 | Primary acting as schema coordinator, claim label `codex-schema-integration` | Sole writer for Rails schema, migration queue and desktop SQLite migrations. Integrated tag rules, budget tables, recurring membership, loan servicing, posting fingerprints and budget method inputs. |
| A3 | Primary coordinating #1 with A2 | Tag persistence is integrated. Owner acceptance of classification behavior and configuration review are distinct from schema integration. |
| A4 | Accounts integration owner under A0 | Recovered the exact #4 Web/service files from the transcript and integrated 71 files in `0ee8b286`. Desktop Accounts files held by OCR stayed excluded. |
| A5 | A0 plus the recurring implementation agent and device settlement workstream | #5 recurring membership, #8 Rails and desktop loan allocation, and #19 accounting share posting semantics. A5 coordinates writes by path; the local settlement implementation has landed and its writer has released the paths. |
| A6 | Codex budget agent | Recovered Web/native persistence, commands, templates, history, forecasts and method calculations through `7f013ef5`. A2 integrates schema changes. |
| A7 | Closure research agent and A0 | Three residual code commits verified on main. #55 general-question prompt fixed in `6d063c8e`. No historical account or job operation repeated. |
| A8 | A0 as sole Production release executor | The release-gate correction has landed and its path claim is released. A8 verified the Production target, froze the source, built the images, obtained and rehearsed the backup, and applied the release migrations. |

At the claim-table checkpoint, `codex-account-sync` held eight paths including `config/routes.rb` and the admin sync feature. The previous budget label still held 11 paths, primarily engine/contracts, historical tests and docs. The original migration label held the already-committed official-account-sync migration. The old AI label `claude-2a59a3` held 16 paths; the Google acceptance label held one. These outstanding claims require individual review before reuse. The previous `claude-acctredesign`, `claude-c3d3766f` and financing labels had no entries. OCR and its child labels held 36 claims covering engine/orchestration, QA, models, desktop Accounts UI/backends, finance-core exports, Vite/package/Tauri files and benchmarks. The fresh release images were built from the frozen committed source.

## Recovered implementation checkpoints

| Inventory and session | Transfer and implementation evidence | Remaining work or acceptance |
|---|---|---|
| #2 `b408e04f-c383-4c2b-b614-fc65121031fd` | Original coordinator committed nine migrations. A2 recovered the schema and queue. Tag, budget, recurring, loan and accounting migrations are now committed. Historical full-suite results were 2,467 tests, zero failures and seven errors attributed to Settings partial and sidebar baseline issues. | Both environment migrations progressed with the destructive cleanup deferred. Production backup and rehearsal passed. |
| #5 `c3d3766f-10b8-4e91-8066-5cd213285790` | Interrupted after its typecheck attempt. A5.1 recovered Rails/desktop matchers, ledger and history. `6317b9cc` reserves and audits every payment in a recurring match. `43dbf85d` reconciles evidence replay across clients. | Owner acceptance after deployment should cover multi-payment matches, unlink/retry and protection against duplicate posting. |
| #8 `1b37c565-4571-4846-8b04-6276e3a16377` | A0 stopped the original session after checkpoint and its non-durable scheduled resume ended. `019c4883` integrates explicit allocation, deferred repayment and servicing/rate history; reported focused checks passed 57 tests/727 assertions, 8/34 and 1/10. `ef7359b5` records desktop repayment and statement evidence atomically. | Owner acceptance of principal, interest, remaining balances and bank-statement reconciliation after deployment. |
| #1 `5202367b-9710-4e68-a50c-d92e11c0112b` | `e45940df`, `0a1ea6ac` and `63198ffa` previously landed desktop sync, assistant/review persistence and standing rules. A2 integrated the tag migration in `ae07b6fd`. | Record final System 1 configuration-metadata evidence separately from owner behavioral acceptance. |
| #4 `758c44ea-5350-403e-9ec8-c432a09f680c` | A4 integrated institution/account classifications, market prices, crypto valuation and portfolio reporting in `0ee8b286`. A0 reported 101 tests and 260 assertions passing. | Owner acceptance of supported Web/service workflows after deployment. Desktop OCR-owned Accounts paths stayed with their owner. |
| #6 `ca67ea63-cbee-4dc6-9166-af86809e26a3` | A6 recovered core actions and lifecycle (`fa726377`), atomic device plans and editor (`41a104f2`, `3a6e3996`, `d3ee597a`), reversible commands (`58c525d1`), personal templates (`21730f14`) and percentage/forecast/goal math (`7f013ef5`). Additional commits cover SQLite persistence and history. | The release migration review and rehearsal are complete. Owner acceptance covers saved plans, transfers, forecasts and templates on both clients. |
| #19 `6c7adf76-0240-4459-96c1-2f4061afd6d2` | The original owner released claims. `fb2fa4f0` added Business trial balance and journal drill-down, with cross-user and Personal-book checks. `6d22e49f` added audited device post-as-entered. `ffe9eeaa` added idempotent Business journal posting with corrections; A0 reported 14 tests/123 assertions. | Device settlement recording, reversal and evidence replay landed in `cbf8b599`. Implementation Complete — Owner Acceptance Pending for these paths. Development backfill and verification completed with all 36 balances unchanged. |
| #29 `3387de7f-831c-4c85-84ac-f908c9bdb357` | Retention guard `305d87e0` is a main ancestor. | Code closure. Current Production retention-job activation was not verified or changed. |
| #37 `e7e0900a-c552-42d2-8570-07db2e2344a1` | Overflow/translation fix `c091b1c8` is a main ancestor. | Implementation Complete — Owner Acceptance Pending. |
| #55 `024ca0cd-93f3-4345-a279-673b77b8d819` | #31 reported general-question refusal when financial tools were available and occasional provider timeouts. The general-question prompt fix `6d063c8e` passed 6 tests/31 assertions. | Historical timeout reports have no new provider-level verification in this release. No commercial inference calls were made for acceptance. |
| #60 `a2b841c8-8129-4c4c-859e-e8bfdc225cb0` | Production Account Tools commit `17326a23` is a main ancestor. | Engineering closure. No account operation repeated. |

The attempted Claude coordination messages did not deliver due to usage limits. Before stopping #1, #2, #4, #6 and #8, A0 verified UUIDs, PID start times, working directories, saved transcripts and absence of critical child operations. All five exited. The unrelated scheduler lock and excluded OCR session remained untouched. A2 and A5 used the repository’s recorded claim-transfer process. The implementation agents closed their assigned recurring, financing, budget, Ask Billie and local-settlement changes after integration. Source commits and outstanding release dependencies are recorded above. No GUI, real-account login or paid AI acceptance was performed.

## Original numbered inventory

A1 recovered the preceding BillieWeather-scoped Codex inventory, thread `01a2306d-b55f-70c0-a7d0-4aa1154c38d4`, covering November 30 through December 2 at 22:03 Chicago time. The original window reported 63 BillieWeather transcripts, one unrelated engineering-governance record and one metadata-only BillieWeather session. The table preserves that inventory’s numbering; rows without new git or runtime evidence are historical dispositions. Detailed work and current blockers for the mandatory and residual sessions appear above. Additional work requires live evidence of a remaining implementation gap.

| # | Claude session ID | Work and disposition |
|---:|---|---|
| 1 | `5202367b-9710-4e68-a50c-d92e11c0112b` | Categories and classification. A3 and A2. |
| 2 | `b408e04f-c383-4c2b-b614-fc65121031fd` | Database integration. A2. |
| 3 | `249e9e99-a918-493a-9112-cc55d614baf2` | Unrelated engineering governance. Excluded. |
| 4 | `758c44ea-5350-403e-9ec8-c432a09f680c` | Accounts and market data. A4. |
| 5 | `c3d3766f-10b8-4e91-8066-5cd213285790` | Recurring and Bills. A5.1. |
| 6 | `ca67ea63-cbee-4dc6-9166-af86809e26a3` | Budget Engine. A6. |
| 7 | `5b8fe2bf-6b0e-4f71-ae5c-c6da48b69dc5` | Email verification/2FA cleanup. Migration handed to #2. |
| 8 | `1b37c565-4571-4846-8b04-6276e3a16377` | Fixed Assets and Financing. A5. |
| 9 | `fc3986bc-b620-4fbe-bff5-354e01d480e3` | OCR and its child agents. Explicitly excluded. |
| 10 | `e7c99098-83a8-4b1e-9d86-eb6cd5f7d7bb` | Billie Command NL2Answer/NL2Action. Completed earlier. |
| 11 | `ffae7923-8899-46a9-9773-d1112df5ead0` | Tax Department. Completed earlier; loan interest belongs to #8. |
| 12 | `3e1fec5c-7cc3-4654-b910-43072c38a941` | Cross-platform voice input. Completed earlier. |
| 13 | `b800f211-35ad-45dd-9970-500b1887498b` | Quota-reset investigation. Closed. |
| 14 | `ecf9fe6e-7c3e-4425-9660-00c80d2329c2` | Earlier Accounts UI. Owner acceptance pending; newer implementation in #4. |
| 15 | `eb4548ba-2b7e-4cbe-8753-0e47e84c56a5` | Duplicate accounts redesign resume. Superseded by #4. |
| 16 | `b1b4e327-f735-4d2f-9317-125ab1882616` | Duplicate categories redesign resume. Superseded by #1. |
| 17 | `db51e768-d5e2-4c5f-b8ed-b399b67c4f12` | Resizable and collapsible sidebar. Previous implementation complete. |
| 18 | `0cf642e1-c38a-4a7a-8059-b48ff5138db2` | Recurring entries explanation. No development task. |
| 19 | `6c7adf76-0240-4459-96c1-2f4061afd6d2` | Unified multi-currency. A5. |
| 20 | `8ddbd211-add8-476c-864a-646e4d399730` | Sidebar and feature library redesign. Prior implementation complete. |
| 21 | `144c67f5-55d8-4d81-9d6d-8e129cb04ab8` | Unspecified RUN/CMP. No recoverable scope. |
| 22 | `9e38ce7e-59d0-4162-8091-bc5ad29f69a2` | Synthetic dataset load. Historical completion; no reimport. |
| 23 | `2b6a9dee-4423-4a38-9b23-cd62356f643b` | Greeting. No project task. |
| 24 | `622cdab2-6a9f-4b93-8a47-ca57c4a30fef` | Demo Studio. Implementation Complete — Owner Acceptance Pending. |
| 25 | `5c11c41a-e855-4065-be50-36cc3c3b3c85` | Tax preparation navigation. Question answered. |
| 26 | `60041651-2877-49a7-9b2f-2d47d09b2956` | Receivables risk forecast. Implementation Complete — Owner Acceptance Pending. |
| 27 | `594f9375-351e-4743-97a1-8a9f4eac4997` | Administrator login history. Prior implementation complete. |
| 28 | `0814c87e-96ee-4d56-be90-86608b61ffa2` | Administrator access policy. Prior implementation complete. |
| 29 | `3387de7f-831c-4c85-84ac-f908c9bdb357` | Billie Command retention guard. Code integrated; see A7. |
| 30 | `8feaffd3-34a7-4d61-82e2-e2b383f176a2` | Historical release coordinator inquiry. No implementation. |
| 31 | `bd036518-f4e9-49a7-a268-187a1a070e29` | Ask Billie follow-up acceptance. Two known issues, mapped to A7/#55. |
| 32 | `5a83a0f5-404f-49af-9018-5f64ca779d03` | Earlier 2FA cleanup attempt. Superseded by #7 and #2. |
| 33 | `263af50a-ed67-463b-86ea-0abbe8b34b6d` | Demo data coverage fix. Prior implementation complete. |
| 34 | `5cb0db92-deee-41c2-bdcc-6fb69710c013` | Historical API usage audit. Closed. |
| 35 | `9c28c228-1b67-4f90-97b1-d31d3c7646a7` | Older fixed assets release. New financing implementation in #8. |
| 36 | `e95c5605-d62a-4a81-8c14-bbf3644abf96` | Historical administrator audit. Closed. |
| 37 | `e7e0900a-c552-42d2-8570-07db2e2344a1` | Settings overflow and translation. Code integrated; see A7. |
| 38 | `1331b982-6b4f-4a48-87c0-5dbf1cf531d4` | FX synchronization and account deletion fixes. Previous release complete. |
| 39 | `30cdc32e-cdb4-4b1d-aee9-7a3d03b77790` | Optional country/region. Implementation Complete — Owner Acceptance Pending. |
| 40 | `8690257a-5490-4220-aac0-70e8c87c7e53` | Ask Billie historical release verification. Closed. |
| 41 | `507d3c00-7f29-4dd8-8866-61fe535ecc45` | Demo documents and Drive upload. Out-of-scope document work. |
| 42 | `d2efb3f8-d51f-4b2c-a5fe-c78e81846399` | Demo importer. Superseded by #22 and #24. |
| 43 | `42d2955a-b9e7-48dd-9373-ef07d0456910` | Brand system. Mobile Explore Demo banner fix 8f613a7c is an ancestor of deployed 00fe4904. Engineering closure. |
| 44 | `cf1ac0ec-bf65-4734-925c-8f549fe21415` | Synthetic dataset research. Superseded by #22. |
| 45 | `430d78c1-5923-42f9-89d9-bb5714795660` | Older OCR issue review. Excluded with #9. |
| 46 | `84bff0f1-53a2-47a4-b59f-300506543c2c` | Privacy policy and terms. Previous publication complete. |
| 47 | `fc2d003b-7cef-4b11-a452-e9f340152a24` | Local Development app launch. No implementation. |
| 48 | `ad005dd7-70da-48c4-8162-cde63bb283cf` | Public website Explore Demo removal. Prior implementation complete. |
| 49 | `b9a93405-79ce-4dbc-a157-725731feae5a` | Email verification signup. Previous implementation and release complete. |
| 50 | `3d6c541a-a70a-4fbf-9c74-286e36620c2c` | Older login and signup gate follow-up. Previous implementation complete. |
| 51 | `ba53ffd9-2008-4e8e-b42e-8993621f2781` | Brand design system. Superseded by #43. |
| 52 | `373ffa52-b5e1-4ece-9880-482d887f0435` | Earlier login release handoff. Historical. |
| 53 | `de08927d-4453-4e19-9832-afd33fd523cf` | Earlier Production release. Historical. |
| 54 | `54e360e8-a193-4364-a7fd-d4c071c04ff7` | Ask Billie closure report. Superseded by #31. |
| 55 | `024ca0cd-93f3-4345-a279-673b77b8d819` | Ask Billie Production activation. A7 reviewing residuals and old claims. |
| 56 | `4215af84-a381-4cc8-84a1-1092d19c9539` | Ask Billie unification. Superseded by #54 and #31. |
| 57 | `85f95628-1705-433f-b133-edbbd890bba4` | Old login verification field work. Superseded by #50 and #52. |
| 58 | `fed6ac44-3d26-4d9c-8a1c-960e54b82cc0` | Google OAuth readiness. Owner login acceptance pending; no new engineering identified. |
| 59 | `462de9bb-f1ac-4586-b610-639e499b386b` | Hosted AI settings explanation. No implementation. |
| 60 | `a2b841c8-8129-4c4c-859e-e8bfdc225cb0` | Production Account Tools. Implementation commit integrated; no account operations. |
| 61 | `7ad3f7ff-d730-4900-a585-4fbf16c24180` | Google Sign-In handoff. Historical and owner acceptance only. |
| 62 | `3923152c-7b8b-4b22-a3d7-51481a07150d` | Earlier release coordination. Historical. |
| 63 | `efa64cb0-71d7-4e3d-b918-46dddb5a9a00` | Receivables Risk and Global AI. Prior engineering complete. |
| 64 | `64e00561-e887-468e-ba8a-fac67bd51b29` | Earlier Production release command. Historical. |
| 65 | `4f5bc6f7-82c6-4e27-8e9e-7f65a1dd3b30` | Metadata-only session. No transcript or attributable assignment; ownership transfer unsupported. |

## Owner acceptance queue

Use Production revision `00fe4904` for these owner checks. Operational health and feature-route checks passed; authenticated product acceptance remains with the owner.

1. **Recurring and financing.** Confirm a split payment once, retry and unlink it, then compare principal, interest, remaining liability and the matching bank row across clients.
2. **Business accounting.** Inspect the trial balance and drill into a posted transaction, its correction and the running balance. Check Personal-book visibility separately. Record and reverse a device bank settlement and inspect the editing history.
3. **Accounts and categories.** Inspect institution selection, crypto valuation, net worth, synchronized merchant/project/tag identities and standing tag rules. BAIE behavior can be accepted manually once its release configuration is recorded.
4. **Budget.** Create and reuse a template, change allocations, inspect goal contributions and compare the business forecast on Web and device.
5. **Ask Billie and Settings.** Check that general questions remain available with financial tools enabled, then verify top-bar wrapping and the affected translations.

Earlier Demo Studio (#24), receivables risk (#26), optional region (#39) and Google sign-in (#58/#61) remain separate owner acceptance items. No product acceptance has been claimed by the engineering agents. The owner retains manual acceptance.

## Historical independent audit of the December 2 application source

This audit covers the 65 original dispositions, current file claims, the committed application and the Universal client CI record for `00fe4904`. The Production receipt above still applies to that revision. These findings describe the state of 00fe4904. The December 3 checkpoint above records subsequent fixes and remaining release gates.

| Scope | Evidence and follow-up |
|---|---|
| Business invoice write-off | The existing invoice UI calls `Finance::ReceivableInvoice#write_off!`, which clears outstanding receivables. The invoice journal fingerprint omits write-off facts, and `Poster#post_invoice` only accrues the gross invoice. A written-off invoice can therefore continue contributing to Business accounts receivable. Add a dated, owner-scoped bad-debt entry and cover partial payment before write-off and idempotent replay. |
| Automatic journal corrections | `AutomaticPosting#sync` reverses the old posting before it attempts the replacement. A missing FX rate returns a status that is only logged; the reversal can commit, and the job only retries deadlocks. Define and verify atomic correction, visible deferred work and safe retry when the rate becomes available. |
| First-time Business activation | `Finance::ProfilesController#update` switches the default book to Business and redirects. Existing ledger sources do not receive a source-write callback on that change. The release’s zero eligible Development Business books did not exercise this path. Decide the opening/history policy and test activation with existing sources. |
| Local settlement parity | Original #19 §7.5 explicitly requires an allocation model for partial and multiple settlements. The Web recorder supports multiple allocations; device recording and undo currently impose stricter one-to-one checks. Demonstrate which split/installment cases work locally before describing full cross-platform parity. |
| Book scope and future Business work | The original #19 data model requested financial book IDs on accounts and transactions; current sources remain principally user-scoped and use the default book. Its prompt calls for a future Business functionality list and expressly limits the new Business interface. Periodic FX revaluation and credit notes appear in the historical residual list without an explicit requirement for their implementation in that original prompt. Track separately from fixing existing write-offs. |
| Windows verification | The existing Universal workflow uses a hosted `windows-latest` runner, native Rust tests and unsigned NSIS/MSI artifacts. The release run stopped at its shared Linux test job: 2,278 passed, five failed and 26 skipped. The Windows desktop matrix was skipped. The documented Mac mini and MacBook pair provides no Windows runtime. A Windows artifact or runtime result from this source has yet to be verified. [Release CI run](https://github.com/heyjyun/BillieWeather/actions/runs/47040109235) |
| Five shared CI failures | The Quick Add test’s supposed unknown institution, “My Credit Union,” appears twice in the global catalog; automatic matching currently takes the first ID. The native history fixture differs from the current generated triggers. Two privacy assertions report the new market-data transport as outside the reviewed network boundary. A third scans all Web download source and finds local SQL DELETE statements; the actual HTTP download uses GET. Preserve the first-party, download-only finance contract while fixing the specific code, fixture or boundary checks. None of the five failing test paths is OCR-claimed. |
| Remaining dependencies | FDIC bulk ingestion was explicitly deferred pending data-use provenance, while NCUA ingestion landed. #31’s earlier provider-timeout report lacks a new reproduction. The eight official-account-sync claims and its unfinished admin feature lie outside the numbered Claude implementation workstreams. #43’s mobile fix is confirmed in the released source. |
| OCR and claims | Comparing every one of the 223 changed paths from the takeover starting commit `a7875ccb` through `00fe4904` against all 36 current OCR claim prefixes found zero overlap. Pending OCR working-tree files remain in place. Other observed claims include 16 under the old #55 label, 11 under #6, one each under #2 and #58, and 13 under the Codex schema coordinator. A claim alone establishes neither active execution nor permission to discard work. |

No live customer data, Production configuration, OCR file or unrelated project was changed during this follow-up audit.
