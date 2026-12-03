# Ask Billie: the global floating assistant

Status: a standard feature of every client (Web, Mac Dev and Stable apps, Windows app) since 2026-12-01. Whether it
can answer depends on the environment's AI service ([availability](#availability-and-root-cause-2026-12-01)).

The floating "Ask Billie" button sits at the bottom right of every signed-in page on the Web App and in the apps.
It opens a floating chat for product walkthroughs, general questions, bookkeeping, receivables, cash flow and tax preparation. It adds no AI infrastructure.
Every call goes through the existing BAIE runtime (`Ai::Gateway` → `Ai::Router` S3 tier → managed
Gemini adapter, `Ai::Policy`, `Ai::Limits`, `Ai::Entitlements`, `Ai::UsageMeter` reservations). Credentials
stay on the server.

## Pieces

| Piece | File |
| --- | --- |
| Feature flag, orchestration, tax jurisdiction | `app/services/finance/ask_billie_global.rb` |
| Page allow-list, record resolution, suggestions | `app/services/finance/ask_billie_page_context.rb` |
| Tool-using agent (financial-data mode) | `Finance::AskBillie` → `Ai::Agent` + `Ai::Tools` (existing) |
| Receivables tool | `Ai::FinancialReads` `billie_receivables_risk` (wraps `Finance::Receivables::Analysis`) |
| History | `Finance::AssistantMessage` (`finance_assistant_messages`) |
| JSON endpoints | `Finance::AssistantController`: `GET /app/assistant`, `POST/DELETE /app/assistant/messages` |
| Streaming endpoint | `Finance::AssistantStreamsController`: `POST /app/assistant/stream` (SSE, `ActionController::Live`) |
| Financial-data permission | `Finance::AskBilliePermission` (`users.ask_billie_financial_access`, migration 20261201110000), `PATCH /app/assistant/permission`, `PATCH /api/client/v1/ai/ask_billie_permission` |
| Ask Billie consent in policy | `Ai::Current.purpose = :ask_billie` (`Finance::AskBillieGlobal.scope`), `Ai::Policy.ask_billie_consented?`, `Ai::Tools` refusal |
| Widget | `app/views/shared/_ask_billie_widget.html.erb`, `public/ask-billie-widget.{js,css}`, rendered by `layouts/billie` |
| App widget | `clients/universal/src/components/AskBilliePanel.tsx` (`AskBillieFloating`, mounted by `App.tsx`), strings in `src/i18n/askBillie.ts` |
| Strings | `config/locales/ask_billie_global.*.yml` (en, es, ja, ko, zh-CN, zh-TW) |

The billie layout loads static scripts from `public/` and has no Turbo or importmap pipeline, so the widget is a
static script like `public/billie.js` instead of living under `app/javascript`.

## Where it appears

The authenticated BillieWeather workspace renders the widget once in its layout. It is not rendered for Explore Demo visitors, who never spend BillieWeather
AI. The endpoints answer 403 for them. When the flag is off, nothing renders.

## Financial-data permission

One account-level permission decides whether Ask Billie may read the person's records. It is stored on the user row,
so it is the same on the website and every app signed in to that account in the same environment (Production and
Development are separate databases). Nothing is kept only in a browser or on a device.

| State | Stored | What Ask Billie does |
| --- | --- | --- |
| Not configured | `NULL` | Shows the one-time prompt when it is first opened. Cannot answer until the person chooses (unless they already gave the global BillieWeather AI consent; then it answers in general mode, and still shows the prompt). |
| Allowed | `allowed` | Runs `Finance::AskBillie` (read-only Financial Tools) and the server-resolved page context. |
| Denied | `denied` | General questions and product guidance only. No tool, record, tax profile or page record is read or sent. |

- **The prompt.** The panel asks once: "Allow financial data" or "Continue without financial data". It names the
  processor (`BillieWeather AI (Google Gemini)`). Either answer is stored, and it is never asked again. Someone who
  already chose in Settings never sees it. There is no per-conversation checkbox any more; the panel shows a compact,
  non-interactive status ("Financial data: allowed / not used").
- **Consent for the request itself.** Either decision is also the person's consent to send their Ask Billie questions to
  BillieWeather AI. `Ai::Policy` accepts it only for calls made inside `Finance::AskBillieGlobal.scope`
  (`Ai::Current.purpose == :ask_billie`), and never when the person turned BillieWeather AI off in Privacy &
  Permissions. Other AI features still need the global consent (`users.managed_ai_consented_at`).
- **Settings.** Settings › Privacy & Permissions › Ask Billie (`#settings-ask-billie`) on the website and in the apps
  shows the current state and changes it.
- **Server enforcement.** The mode of every answer comes from `AskBillieGlobal#financial_access?` (the permission and a
  tool-capable route), never from the client: a `financial_context` parameter is ignored. `Ai::Tools.new` raises
  `consent_required` inside the Ask Billie scope without the permission, so no caller can build financial tools by
  mistake. The apps' `POST /api/client/v1/ai/ask` answers in general mode (`AskBillieGlobal#answer_general`, no tools)
  without the permission, and refuses with `403 permission_required` when there is neither a decision nor the global consent.
- **Revocation.** It applies to the next question: the column is read on every request. General answers never include
  earlier turns that used financial data (`finance_assistant_messages.financial_context`); the apps drop such turns
  from the history they send. Revocation does not erase what was already processed; the panel's Clear history and
  "Delete my financial data" do. Settings says so.

## Availability and root cause (2026-12-01)

`GET /app/assistant` and `GET /api/client/v1/ai` (`ask_billie`) return `available` and a `reason`, shown as an
actionable message with the Send button disabled:

| Reason | Meaning |
| --- | --- |
| `service_unavailable` | No live S3 tier in this environment (`Ai::CredentialRegistry.live_enabled?` false or no `Ai::LayerConfig.target("S3")`). |
| `ai_disabled` | The person turned BillieWeather AI off in Privacy & Permissions. |
| `permission_required` | No decision and no global consent: the prompt is shown. |
| `limit_reached` | Monthly or per-minute limits. |
| `unavailable` | Anything else. |

Verified root causes of the earlier inconsistency:

1. **Local/Development Web** showed the panel with "Ask Billie is not available for your account right now". Since
   2bcc340 `Ai::Preference#managed_ai_allowed?` requires `users.managed_ai_consented_at`, which no existing account had,
   so `Ai::Router.first_allowed` returned nil for everyone. Independently, the managed Development server on :3000 has
   no S3 credential: `~/.billieweather-dev/baie` does not exist and `ops/dev-update.sh` loads only Google secrets, although
   `billie-dev-baie-s3-gemini-api-key` exists in Secret Manager. The panel's single message hid both causes.
2. **Production Web** rendered no launcher: `BILLIE_FEATURE_ASK_BILLIE_GLOBAL` was not set on `billie-prod-rails`, and
   even with it, 2bcc340 hard-coded real-data AI off in Production and no BAIE layer is mounted there.
3. **Apps** had no launcher at all: Ask Billie existed only as a card on the Assistant page, with its own
   per-conversation consent checkbox and the tool-using agent as the only mode.

## Production AI switch

Real-data AI in Production is controlled by `BILLIE_PRODUCTION_AI_LIVE=1`, set by `activate_prod.py settings
--enable-production-ai` → `production_ai_live` → `deploy_prod.py`. The owner opened it on 2026-12-01. There is no
layer prerequisite: without a mounted S3 tier, a model price or positive limits, Ask Billie reports
`service_unavailable` or `limit_reached` instead of answering, and the existing limits and cost caps still apply.

## Page context

The browser sends only `page` (the Rails controller name it was rendered for) and `record_id` (the numeric
`:id` from the URL). `Finance::AskBilliePageContext` keeps a page only if it is on its allow-list, and
otherwise uses `other`. It reloads records only through the signed-in person's associations
(`finance_transactions.live`, `finance_bank_accounts`, `finance_budgets`, `finance_recurring_rules`, and, for
receivables, the person's own `Finance::Receivables::Analysis`). Someone else's id resolves to "no record".
The projection is minimal: no account numbers, notes or document contents. Free text that looks like an
account number or a credential (`Finance::ProviderPrivacy`) is dropped.

Suggestions depend on the page. Receivables suggestions appear only while Receivables Risk Analysis is enabled.

## Receivables (Workstream A interface)

`billie_receivables_risk` is listed in the `financial_query` capability. It is offered to the model only
when `defined?(Finance::Receivables::Analysis) && Finance::Receivables.enabled?`. It returns a minimized
projection of `Analysis#to_h`: open invoices sorted by risk (at most 15), customers, aging, totals, and the 30/60/90-day
points of the risk-adjusted forecast. It drops model features and hold reasons and redacts sensitive-looking strings.
The tool declares its scope as `book`, `customer`, or `invoice`. Aging, portfolio totals, missing valuations and the portfolio forecast are returned for book scope only. A customer filter restricts the customer list and open invoices. An invoice filter returns the matching invoice classification, including paid invoices, and omits customer aggregates. An unmatched invoice/customer pair has `matched: false`.

It always carries `probability_label` (`uncalibrated_estimate` unless the model says `calibrated: true`) and an instruction
never to present the estimates as calibrated. The tool records notices (`receivables_uncalibrated`,
`receivables_insufficient_data`). The answer returns them, and the panel shows them as fixed text under the
answer, independent of what the model wrote.

## Tax guidance

With financial data enabled, the jurisdiction is the profile's `tax_country`, then the usage region if it is a real country, otherwise
unknown. For tax questions (keyword match in all six languages, or the Tax preparation page), the model is told
which jurisdiction to assume and to name it. It is also told never to invent rates, thresholds or deadlines and
never to conclude that a specific entry is deductible. The server adds a localized disclaimer that names the
jurisdiction, or says that it is unknown, to the answer as a separate field. In general mode Billie asks for the jurisdiction and filing period.

## Read-only conversations

The floating assistant always passes `read_only: true` to `Finance::AskBillie`. Account settings for other AI surfaces cannot grant write tools here. Users make ledger changes in the relevant workspace.

## Streaming

`POST /app/assistant/stream` writes SSE events: `start`, then `delta` events with `{text}`, then `done` with the full
answer, proposals, sources, notices, disclaimer and stored message ids. On failure it writes an `error` event instead
of `done`.

- **General mode: token streaming.** The managed Gemini provider is `Ai::Adapters::OpenaiChat` with
  `streaming: true`, so `Ai::Gateway.complete` gets a block and every provider delta is forwarded as it arrives.
- **Financial-data mode: no token streaming.** The streaming adapters do not stream tool calls, and `Ai::Agent` only
  knows whether its last round is the final answer after that round finishes. The answer therefore arrives
  as one `delta` just before `done`, and the panel shows a typing indicator until then.
- **JSON fallback.** A browser without `ReadableStream` uses `POST /app/assistant/messages` and gets a single
  response.

The financial tool dispatcher rechecks the account decision on each call. Provider admission checks it again before a financial round can send previously collected tool evidence. A revocation from another client therefore applies during a multi-round answer. General questions continue under the separate question-processing permission.

The Rails notification `ai.gateway_timing` records monotonic `duration_ms`, `streamed`, `completed` and `first_text_delta_ms` per gateway request. First text is absent for nonstreamed requests and requests that fail before emitting text. Multi-round assistant and device rendering times require separate measurements.

## History, deletion and logging

A Web assistant turn can store a versioned monthly comparison alongside its narrative. The financial summary tool withholds the comparison when any required valuation is missing. The saved artifact contains the currency, month, income and expense strings for at most twelve rows. The authenticated history endpoint reconstructs the table only when current financial access permits it. Legacy, unsupported and malformed artifacts yield the narrative alone. Clearing the conversation removes the stored artifacts with the message rows.

Turns are stored in `finance_assistant_messages` (user_id FK with `ON DELETE CASCADE`, role check, 8,000-character
limit). The browser never sends earlier turns. The server rebuilds the last 11 turns plus the new question. The
panel's "Clear history" button calls `DELETE /app/assistant/messages`. "Delete my financial data"
(`Finance::DataDeletion::MODELS`) and account deletion (`User has_many … dependent: :delete_all`) remove the rows.
Prompt and answer text are never logged. `question` is filtered from request logs
(`config/initializers/filter_parameter_logging.rb`).

## Limits

- `rate_limit` allows 10 questions per minute per person, shared by the JSON and stream endpoints, then 429.
- `Ai::Limits` monthly token and spend limits, plan entitlements (requests per minute and monthly allowances) and
  `Ai::UsageMeter` reservations apply to every provider call. Limit errors map to 429, policy errors to 403, and
  configuration or availability errors to 503.
- Questions longer than 2,000 characters, or containing account numbers or credentials, are refused before any
  provider call.

## Feature flag

`Finance::AskBillieGlobal.enabled?` is true everywhere. `BILLIE_FEATURE_ASK_BILLIE_GLOBAL=0` is the operator's kill
switch: no launcher, and every `/app/assistant*` endpoint answers 404 before authentication. The launcher is not
rendered for Explore Demo visitors.

## Floating window

The 56 px sun button opens a white, 380 × 520 px popup above it. The popup stays within the viewport on small screens and clears the mobile navigation. The launcher and the minimize control collapse the window. Session storage remembers the view and draft in the same signed-in tab. The server restores the account's conversation across page loads.

## Native apps

The universal client (macOS Dev and Stable, Windows) mounts the same floating assistant (`AskBillieFloating` in
`clients/universal/src/components/AskBilliePanel.tsx`): yellow 56 px launcher, 380 × 520 px panel, expand, minimize,
Escape, suggestions, typing indicator, notices, tax disclaimer and the same reason messages. Surfaces use theme tokens
(light and dark); the yellow reads `--bw-color-primary*` with the website's colours as fallback. It talks only to the
reviewed `/api/client/v1/ai`, `/ai/ask` and `/ai/ask_billie_permission` paths (`test/privacy.test.ts`) and never to a
personal AI Connection; the Mac Dev app's device route stays on the Assistant page. The apps keep their conversation in
memory (cleared on account change) and send at most the last turns; the website's history is on the server.

## App history after revocation (signed general turns)

The apps keep their own short Ask Billie history and send it back with each question. In general mode the server
keeps an earlier assistant turn only when it carries the `turn_token` the server signed for that exact general answer
(HMAC of user id and answer text, `Finance::AskBillieGlobal#general_turn_token`). Answers produced with financial
data never get a token, so after the permission is denied or revoked they are dropped server-side even if an app,
including an older build, sends them back. The person's own questions are kept.
