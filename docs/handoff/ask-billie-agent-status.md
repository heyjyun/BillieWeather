# Ask Billie (global assistant) agent status

Session label: `claude-efa64cb0-ask`. Updated at each checkpoint. Design: docs/architecture/ask-billie-global.md.
The feature is behind `Finance::AskBillieGlobal.enabled?`: on in development/test, in Production only with
`BILLIE_FEATURE_ASK_BILLIE_GLOBAL=1`. The owner approved inclusion in the coordinated release.

**Update (2026-12-03, claude-fd7461fa-baie):** the line below ("flag stays unset during the release hold")
is stale — it described the now-superseded "Master Commander" release-hold regime
([PRODUCTION_LAUNCH_READINESS.md](../releases/PRODUCTION_LAUNCH_READINESS.md) is itself marked superseded
2026-12-01). Verified directly against the live service (`gcloud run services describe billie-prod-rails
--project billieweather --region us-east5`, read-only): `BILLIE_FEATURE_ASK_BILLIE_GLOBAL=1` is set in
Production right now, consistent with `ops/production-features.json`'s `ask_billie_global` entry. No
action needed — this is already live, not a pending flip.

## Commits on main

| SHA | What |
| --- | --- |
| b3335c0 | `finance_assistant_messages` table, model, deletion coverage (migration 20261201010000, additive) |
| 1b0800a | Widget, JSON + SSE endpoints, page context, receivables tool, translations, docs, tests |
| 01684e2 | Routes; receivables tool kept out of the distributed billie-query skill |
| 2083a0f | (owner/Codex, not this session) merged the floating overlay, read-only financial mode, product guide |
| e076e64 | Checkpoint 2: CI fixes + desktop parity server side |

## Checkpoint 2 (2026-11-30)

- CI blocker 1: Standardrb `Style/TernaryParentheses` at `app/services/finance/ask_billie_global.rb:88` fixed.
- CI blocker 2: `test/system/ask_billie_overlay_test.rb:29` (panel left edge −3px at 390×680): `100vw` includes a
  classic scrollbar on CI Chrome, so the panel width now leaves 32px instead of 12px (`public/ask-billie-widget.css`).
  Local headless Chrome uses overlay scrollbars, so the failure did not reproduce locally; the margin covers a 15px scrollbar.
- The "yield to another launcher" code is gone (2083a0f removed it; only one launcher exists). Docs match.
- Desktop parity, server: `GET /api/client/v1/ai` returns `suggestions`; `POST /api/client/v1/ai/ask` adds the tax and
  receivables guidance and returns `notice_texts` and `disclaimer` — only while the flag is on (flag off: unchanged).
  Test: `test/controllers/client_api/v1/client_api_ask_billie_global_test.rb`.

Verification (disposable cluster via `bin/billie-local`, copy of HEAD plus this session's files; providers mocked):
- `bin/billie-local test test/controllers/client_api test/controllers/ai_settings_controller_test.rb test/services/finance/ask_billie_global_test.rb test/integration/finance_ask_billie_global_test.rb test/services/finance/ask_billie_permissions_test.rb test/system/ask_billie_widget_test.rb test/system/ask_billie_overlay_test.rb test/services/ai test/integration/finance_insight_chat_test.rb test/system/ask_billie_test.rb` → 126 tests, 2150 assertions, 0 failures, 0 errors.
- After the CSS fix: `bin/billie-local test test/system/ask_billie_overlay_test.rb test/system/ask_billie_widget_test.rb` → 2 tests, 51 assertions, 0 failures.
- `bundle exec standardrb` on the changed Ruby files → clean.

## Not mine, seen while testing

- `test/integration/session_revocation_test.rb` "every client API route is covered" fails at HEAD for
  `GET /api/client/v1/finance/receivables` (receivables workstream); an uncommitted edit to that test exists in the tree.

## Checkpoint 3: desktop parity, client side

- `clients/universal/src/services/aiStatus.ts`: decodes optional `suggestions` (strings, max 8).
- `clients/universal/src/services/aiConversation.ts`: `ChatAnswer.notices` (from `notice_texts`) and `disclaimer`.
- `clients/universal/src/components/AskBilliePanel.tsx`: suggestion buttons fill the question box; notices and
  disclaimer shown under each answer. No floating launcher in the universal client (optional; not done).
- No new network path: still only `/api/client/v1/ai` and `/api/client/v1/ai/ask`.
- Verified in `clients/universal`: `npx tsc --noEmit` clean; `npx vite build` OK; `npx vitest run` → 134 files passed,
  2 skipped; 1547 tests passed, 16 skipped, 0 failed (includes `test/privacy.test.ts` and the new test in
  `test/askBillie.test.tsx`). One earlier full run showed 1 failure that did not repeat (not identified; likely flaky).

- `test/integration/user_usage_region_test.rb` "account profile editing uses the same required region list" errors with
  "The asset 'application.js' was not found" on a `git archive` export of 9dc7a28 (before this work) as well:
  `bin/billie-local test test/integration/user_usage_region_test.rb` → 11 tests, 0 failures, 1 error. It renders the Bullet
  Train account layout, and `bin/billie-local test` sets SKIP_JS_BUILD=1, so the JS bundle is missing. Not caused by
  Ask Billie; left unchanged.

## Open

- None from the follow-up list. A floating launcher in the universal client was optional and was not built.
