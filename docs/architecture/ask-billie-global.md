# Ask Billie: the global floating assistant

Status: Available in Development. Production activation is part of the [coordinated release](#feature-flag).

The floating "Ask Billie" button sits at the bottom right of every signed-in finance page on the Web App.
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
| Widget | `app/views/shared/_ask_billie_widget.html.erb`, `public/ask-billie-widget.{js,css}`, rendered by `layouts/billie` |
| Strings | `config/locales/ask_billie_global.*.yml` (en, es, ja, ko, zh-CN, zh-TW) |

The billie layout loads static scripts from `public/` and has no Turbo or importmap pipeline, so the widget is a
static script like `public/billie.js` instead of living under `app/javascript`.

## Where it appears

The authenticated BillieWeather workspace renders the widget once in its layout. It is not rendered for Explore Demo visitors, who never spend BillieWeather
AI. The endpoints answer 403 for them. When the flag is off, nothing renders.

## Modes and consent

The panel has a "Use my financial data" switch, off by default and remembered per browser tab. The
switch's value is sent with every question as `financial_context`, and the server checks it again.

- **Off (general).** The request is `Ai::Request` task `chat` with the current page label and the website guide. Only prior general turns are eligible for context. Financial records and tools stay out of this request.
- **On (financial data).** `Finance::AskBillie` runs `Ai::Agent` with read-only Financial Tools. Every number
  comes from a deterministic read tool. A server-resolved page context is added as an untrusted first turn. A
  visible "Using your financial data" indicator is shown in the panel and on each turn that used data.

In both modes `Ai::Policy` still requires the BillieWeather AI permission (Settings › Privacy). When it is off,
the panel disables the switch, links to AI settings, and the server refuses with 403.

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

## History, deletion and logging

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

`Finance::AskBillieGlobal.enabled?` is true in Rails `development` and `test`. In every other environment it is
true only when `BILLIE_FEATURE_ASK_BILLIE_GLOBAL=1`. While it is off, the layout renders no widget and every
`/app/assistant*` endpoint answers 404 before authentication. Leave the Production flag unset during the release hold.
The owner approved enabling Ask Billie in the coordinated release. Use `--enable-ask-billie-global` on the Production
Rails candidate after the release commander confirms the [launch gates](../releases/PRODUCTION_LAUNCH_READINESS.md).
Before public exposure, publish the corrected privacy policy and verify the history migration, runtime grants,
S3 routing, model price and budgets, and the signed-in synthetic JSON/SSE and history checks.

## Floating window

The 56 px sun button opens a white, 380 × 520 px popup above it. The popup stays within the viewport on small screens and clears the mobile navigation. The launcher and the minimize control collapse the window. Session storage remembers the view and draft in the same signed-in tab. The server restores the account's conversation across page loads.

## Native apps

The universal client (macOS and Windows) keeps its own Ask Billie panel (`clients/universal/src/components/AskBilliePanel.tsx`)
on the reviewed `/api/client/v1/ai` and `/api/client/v1/ai/ask` paths (token auth; `test/privacy.test.ts` checks that no new
network path appears). It has no floating launcher. That server path already runs `Finance::AskBillie` with `read_only: true`
and the same Financial Tools, so the receivables tool and its labels are available there too. While this feature's flag is on,
the server also:

- returns `suggestions` (the localized Billie Insights page suggestions) from `GET /api/client/v1/ai`, which the panel shows
  as buttons that fill the question box;
- adds the tax and receivables guidance (`Finance::AskBillieGlobal#app_guidance`) to the agent's instructions;
- returns `notice_texts` (localized notices such as "uncalibrated estimates") and, for tax questions, `disclaimer`, which the
  panel shows under the answer.

With the flag off, both endpoints answer exactly as before.
