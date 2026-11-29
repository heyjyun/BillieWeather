# AI runtime progress

## 2026-11-29 intake

The Git root is the nested `billieweather/` directory. Intake was clean at
`79d0581adc2975d452beecaaed6044f4311a6361` on `main`, seven commits ahead of the local
`origin/main` ref. There were no staged, modified or untracked source files. Claude's server
changes are committed as `9ec5bfc`; the desktop candidate is preserved by `bf1c1cb` under
`docs/handoff/ai-runtime-client/`. The reported scratchpad and Rails result both remain readable.
The desktop tracked patch passes `git apply --check` against the intake tree.

| Area | Intake classification and evidence |
| --- | --- |
| Rails gateway, adapters, Web settings, agent endpoint, billing scaffold | Committed. Claude's test result is recorded in the handoff; independent baseline started. Credentials and provider behavior in that result were mocked. |
| Universal Client | Candidate committed as handoff materials. Integration into runtime source is pending. `clients/universal/test/privacy.test.ts` is still claimed by `claude-d154b8cf`. Multiple Claude processes were present; process presence alone does not map a PID to a claim. |
| Releases and operations | Earlier working-tree release changes are now committed. The claims held by `claude-d154b8cf` cover several release scripts, native app metadata and registration paths. |
| Development | `bf1c1cb` deployed, Dev.app build 221 embeds that commit, Rails :3000 and Identity :8100 returned 200 from the managed environment. The previous handoff reports the AI migration applied to Neon Development. |
| Production | Installed Stable 0.9.0 build 179. Hosted state and release evidence are being checked read-only. |
| Remaining code work | Ask Billie proposal review, endpoint and capability restrictions, quota admission, local and runtime integration, billing simulation, and broader financial tools are tracked below. |

The audit paths are claimed by `codex-ai-runtime`. Claims are checked again before each code change.
Claude's recorded Rails baseline is 1012 tests, 35435 assertions, zero failures/errors, two skips.

## Checkpoint when the session model changed

The previous composer selection briefly showed GPT-6.1 Sol Ultra. The resumed execution record confirms GPT-6.2 Astra with Ultra reasoning. The AI work remains on
`main` in the nested repository. The intake documentation commit is `1ca6944` after a concurrent
metadata-only history rewrite. The implementation commit is `4efd1b4`. No push was requested.

`4efd1b4` wires Web Ask Billie to consented financial tools and review/apply/undo, hardens endpoint
and capability admission, preserves explicit provider routing on disconnect, reserves usage before
outbound requests, adds deterministic domain reads, and adds a test-only subscription simulator.
Focused Rails ran 45 tests with 287 assertions. Headless Chrome ran one Ask Billie scenario with
nine assertions. Both had zero failures, errors or skips. The additive migration ran in disposable
PostgreSQL 18. An isolated OpenClaw 2026.11.12 gateway returned 200 for health and authenticated
agent discovery and 401 without its test token. It made no model calls.

Changes awaiting verification and commit cover the localized Universal Settings link, validation
of provider models and endpoints, and preserving manual classifications in AI proposals. The owner
`codex-ai-runtime` holds those claims. `claude-d154b8cf` still holds the Universal privacy test and
native shell paths. Preserve the recovered desktop files in the handoff directory. The interim
Settings entry opens the configured website without a new network request.

The corrected full Rails run is writing `/tmp/billie-ai-full.log`. The final focused Rails run is
writing `/tmp/billie-ai-release-targeted.log`, and the final Universal rerun is intended to write
`/tmp/billie-ai-client-link-final.log`. The asset-free intake Rails run's failures are not a product
baseline. Universal TypeScript and Vite build passed before the Settings link. The first full
Vitest run had five failures, 1316 passes and 13 skips. Four of the five failed cases passed in
the isolated retry. Keep the live provider, deployment and browser acceptance results distinct.

Latest confirmed Development deployment at checkpoint was `1ca6944`, Dev.app build 227.
The managed update to `4efd1b4` is in progress. Render reported Production live at `e4380af1`,
with `/up` returning 200 and the AI API absent (404). Stable is 0.9.0 build 179. The 01:47
Production backup manifest contains neither AI migration and its rehearsal covers the older
`34d15e6` only. Production Identity targets remain unpinned in the release configuration.

## Astra audit and implementation · November 29, 2026

| Phase | Current result and evidence |
| --- | --- |
| 0–1 Recovery and architecture | Source recovered as `20034c9` and `60c268a`. The verified runtime, reservations, tenant scope and financial command executor from `4efd1b4` remain in use. Independent review identified an HTTP test pollution bug, unbounded response bodies, silent acceptance of incomplete streams, an end-point override on inherited rows, optional local key forwarding, and a billing cancellation path that could restore past-due entitlements. The fixes have regression coverage. |
| 2 Connected AI Accounts | `52b762f` and `8354d5c` cover Web discovery and Universal Settings. Universal TypeScript/Vite succeeded; Vitest with Chrome installed ran all 1,334 tests across 105 files with zero failures or skips. After the privacy-test owner released the path, the reviewed status reader, Settings section and six localized status displays were integrated. The source inventory admits one exact file, purpose and endpoint. Six status tests cover account switch, sign-out, redirect policy, malformed data and offline recovery. |
| 3 Adapters | Real local llama.cpp and isolated OpenClaw gateway inference passed, including Rails routing and metering. OpenClaw discovered the workspace skill. A required client-tool call returned HTTP 502 with the cached translation model. A pinned public Qwen3-0.6B model ran locally with the exported `billie-import` skill. OpenClaw returned a structured `billie_inbox` call, which Rails validated and executed for a synthetic tenant (1 draft, 0 receipts). The gateway continuation returned the correct total of 1 and reported 2,507 input / 9 output tokens. Unrestricted selection skipped the function. The complete Ask Billie agent prompt still returned an unavailable-provider error with function pinning on this model. The lower-level authenticated skill round trip passed on repeat. With an official digest-verified Qwen3-1.7B model on local llama.cpp, the full Rails agent called the financial tool once, reported 1 draft and 0 receipts, and recorded two non-billable usage events (2,616/18 and 2,686/28 input/output tokens) without a mutation. The temporary official Qwen3-0.6B-Q8_0 GGUF was verified against SHA-256 `9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031` before use. No cloud accounts were contacted. See the [provider matrix](../architecture/ai-runtime.md). |
| 4–5 Skills and Ask Billie | Explicit skills restrict both tool discovery and invocation. Read-only mode applies to existing previews at execution. The Web UI renders provider, usage, monthly financial rows, sources and reviewable changes. Real Chrome exercised deterministic table, confirmation, persisted change and undo with a synthetic provider. Native read-only chat is integrated with the signed-in website ledger; the managed Web conversation handles website mutation review. Ask Billie requests clarification when no tool returned usable evidence. The tax skill uses an explicit filing period, the person’s tax profile and flagged ledger count. |
| 6 Inbox and memory | Add & Sync links current-user receipt decisions and unexpired statement drafts to existing review workflows. Merchant rule edits validate tenant, category and version, preserve historical transactions and can be revoked. Existing local OCR, import deduplication and category trees remain authoritative. |
| 7 Commercial | Production credential storage now requires explicit encryption keys. Simulated billing covers failure, reordering and replay. Past-due subscriptions cannot reacquire paid benefits by toggling renewal. Paid checkout, processor verification and real invoices remain external dependencies. |
| 8 Cross-module | Financial tools reuse budget, recurring, forecast, reconciliation and transaction services. Daily, weekly or monthly calendar reviews are opt-in and computed from ledger records without model calls. Insights catches up the latest period; a batch task supports a deployment scheduler. No scheduler or notification service was installed. |
| 9 Security | Focused release-candidate run including restored HTTP constructor, credential gates, agent permissions, memory, Settings and Chrome finished with 79 tests / 661 assertions / zero failures, errors or skips. The independent Chrome proposal flow passed 12 assertions. Native Rust library tests passed 44/44. Independent browser runs passed with both empty and populated SQLite, including local screenshot OCR, review, persisted dismissal and the configured website link. The four AI migrations applied in sequence from the predecessor schema in disposable PostgreSQL 18. |
| 10 Development | Build 232 deployed `128be0d` with its embedded revision verified, Web and Identity health 200, client AI status 401 without a token, and Web Settings and Insights redirecting to sign-in. Development migration status confirms all four AI versions through `20261129130000` are up. The managed updater builds subsequent commits in order or coalesces them to the latest main. Live authentication against third-party paid accounts and native GUI testing with the owner’s library are outside these results. |
| 11 Production | Another session released `34a5f6d` during the audit. Render and read-only HTTP confirm the earlier backend. This session made no Production change. The concurrent release report supersedes the intake snapshot. AI upgrade still requires its own backup, rehearsal, approval, Identity/Postmark and Stable targeting gates. |

All changes are made through the scoped main-only workflow. The owner released `clients/universal/test/privacy.test.ts` before the desktop integration. Codex claimed it through the normal workflow. No claims belonging to another session were modified.

Implementation commit `128be0d` includes the financial reviews, merchant rule edits, skill export, credential storage and entitlement fixes. At `128be0d` the full suite ran 1,029 tests / 35,728 assertions / zero failures or errors / two inherited skips. `dec4cf3` adds the grounded-answer and tax-period regressions. Its focused runtime, Settings and browser run passed 51 tests / 357 assertions with zero failures, errors or skips. Claude’s recorded baseline was 1,012 / 35,435 / zero failures or errors / the same two skips. At `dec4cf3` the full Rails suite passed 1,031 tests / 35,752 assertions / zero failures or errors / two inherited skips. `9e1ced7` then wired function selection into all three provider protocols for a selected parameterless read. Its focused run passed 52 tests / 368 assertions with zero failures, errors or skips. Its full Rails run passed 1,032 tests / 35,763 assertions with zero failures or errors and the same two inherited skips (membership ability and the scaffold redirect). The integrated Universal status, privacy, feature-library and signed-in workflow suite passed 46/46. A concurrent high-load focused run had timed out on the complete signed-in workflow; the untouched ten-second test passed in the rerun. Both populated and empty browser smokes verified live status rendering and the external Settings link. The project’s Mac policy reserves native GUI acceptance for a manual Dev.app session on the Mac mini. Browser and Rust results are reported separately.

After `c21e825` integrated the desktop status reader, the Universal Assistant gained a consented conversation about the website ledger, using the same financial tools and usage data as Web Ask Billie. No local ledger rows are uploaded. Tests cover provider-route changes, explicit consent, tenant isolation, read-only tool discovery, sources, monthly rows, token display and account changes. Empty and populated Chrome acceptance exercised both status and chat; the empty flow also exercised local screenshot OCR.

## Release-candidate verification

| Revision and scope | Observed result |
| --- | --- |
| `d21075b`, native chat and account integration | Focused Rails ran 53 tests with 381 assertions. Universal passed all 1,344 tests in 107 files with Chrome enabled. TypeScript and Vite built successfully. Two separate browser scenarios exercised populated and empty databases. |
| `8636268`, signed-out and revoked sessions | The full suite identified the new POST missing from the shared route inventory. Added the route to the revoked-token loop. The shared suite passed 26 tests and 209 assertions, including the 401 after sign-out. |
| `8636268`, combined AI and committed FX work | Full Rails ran 1,042 tests and 35,830 assertions with zero failures, zero errors and the two inherited skips. The client sources match `45641c0`, where the complete Universal run passed all 1,360 tests in 109 files, including scanned-PDF OCR. The offline Rust library suite passed all 44 tests. |
| Real provider acceptance | Synthetic sign-in, route disclosure and consent, then a read-only question through the native API and local OpenClaw/Qwen3-1.7B returned HTTP 200 with 1 statement draft and 0 receipts. The response accounted for 7,905 tokens across two requests. Isolated Ollama 0.40.19 and LM Studio llmster 0.1.2-1 also passed Rails model discovery, inference and usage with cloud inference disabled. Their requests reported 16/9 and 9/3 input/output tokens respectively. [Per-provider results](../architecture/ai-runtime.md) |

The full Rails and Universal runs used immutable source snapshots. Rails used disposable PostgreSQL databases. These runs excluded concurrent, uncommitted FX work. The complete Universal run used project-local dependencies so Vite resolved the PDF worker from the tested checkout. Full-suite counts above include their focused cases. The latest passing Rails run retains the membership-ability and temporary-redirect scaffold skips from Claude's baseline.

The managed updater installed signed Dev.app 0.9.0 build 238 with embedded commit `8636268`. Web and Identity returned 200 on loopback. Both client AI endpoints returned 401 without a bearer token, and the Web Settings and Insights pages redirected anonymous users to sign in. All four AI migrations through `20261129130000` are up in the Development Neon project `odd-firefly-71205607`. Render's live revision remained `34a5f6d`. A repeat Production HTTP check timed out twice before returning 200 for health and 404 for the AI endpoint. Installed Stable remained 0.9.0 build 179 with Development origins. This verification performed read-only checks against Production and Stable.

At `53cc023`, after the concurrent integration of dated FX reads, the full Rails suite ran 1,048 tests and 36,289 assertions with zero failures, zero errors and the same two skips. Chrome passed the Web proposal, confirmation and undo scenario with 12 assertions. Native API acceptance returned the correct draft and receipt counts with 8,724 tokens across two requests. Signed Dev.app build 240 embedded the tested commit, both services returned 200, both unauthenticated AI calls returned 401 and the two protected Web pages redirected to sign-in.

The complete Universal run at the same commit passed all 1,361 tests across 109 files with Chrome enabled and the repository's original ten-second test limit. TypeScript and the production Vite bundle passed. Earlier runs under simultaneous builds had exceeded that limit in the sign-in workflow and manual bookkeeping cases. The final full run completed both without changing their assertions or timing configuration.

The committed native browser fixture at `53cc023` flagged the new read-only FX endpoint as an unexpected request. In a fresh snapshot, replacing just that fixture with the correction from its active owner made both populated and empty SQLite scenarios pass, including the AI consent and answer checks. The original assertion against unexpected requests remains in force.

The FX owner committed the browser fixture in `ceebf45`. Both browser scenarios passed on the committed sources at `65dbef1`. Its full Rails run passed 1,050 tests and 36,302 assertions with the same two inherited skips. After `a6d430c` updated currency reference dates, 87 focused tests covering the changed FX services, financial API, AI and Web proposal flow passed with 629 assertions and no skips. Signed Dev.app build 245 embedded `a00682a`, matching the running Web and Identity services.

Cold client runs exposed two lookups that could run before lazy Settings finished rendering. One sought the database manager through the normal sidebar. The other sought the Feature Library when a module was hidden. The navigation helper now waits for React to render the imported workspace after each click. Tests still use the same accessible controls, assertions and time limits. The receipt-capture file passed all ten cases independently after the cold run reported one failure entering the Feature Library.
