# Financial Overview redesign: acceptance record

2026-11-29. Developed directly on `main` with synthetic data only. One shared component serves both
Rails Web (`public/financial-overview.js`, built from `clients/universal/web/overview.tsx`) and the
Universal Client (`clients/universal/src/pages/Dashboard.tsx`), so both show the same layout and
calculations.

## What changed

Page order: title and Customize, then the contextual AI Insight recommendation (when there is something
to act on), then the filters, the metrics, and the charts.

> **Superseded on 2026-11-29 (AI Insight consolidation).** AI Insight is now always available. The
> "Hide AI Assistant Bar" menu choice, Overview → Customize → "Show the AI Assistant Bar", and the
> Settings → AI Assistant Bar section (with "Account and transaction suggestions" and "Budget, report
> and forecast suggestions") were removed. Stored `enabled` / `organization` / `planning` values are
> ignored everywhere; the server still accepts them from older installed clients and reports them as
> `true`. See "AI Insight: one engine, two surfaces" below.

- **Contextual recommendation, formerly the AI Assistant Bar** (`public/next-steps.mjs`, `public/finance-assistant.css`). It replaces the
  "Suggested next step" card and is 60 px tall on desktop (the old card was 149 px). It shows one
  recommendation, a sparkle icon, optional evidence and one explicit action: Add account, Import
  statement, Review uncategorized, Resolve duplicates, Review transactions, Reconcile balance, Set up
  budget / Review budget, Review spending, Review cash flow, Review recurring payments. The × button
  opens a menu with **Later** (snooze for 7 days) and **Dismiss** (this recommendation). The menu works with the keyboard (arrow keys, Escape). The
  recommendation engine is unchanged: it is deterministic, makes no LLM calls, and is scoped to the
  active book.
- **No visibility switch.** Dismiss, Later and completion are stored per recommendation and
  synchronized as before (`assistant_preferences` / `finance_profiles`). When there is nothing to
  recommend, the mount point leaves no empty space.
- **Filters.** Account, Currency and Date range sit in one row without visible labels; each control
  keeps an accessible name. Date range opens on **This month** unless the person saved another range
  on this device (`billie.overview.period.v1:<owner>`) or a link sets one explicitly. The dashboard's
  JSON API keeps its contract: no range still means all time.
- **Ledger.** The Ledger selector appears only when there are two or more ledgers.
- **Greeting.** A nickname that is itself a greeting ("hello", "你好") falls back to the plain form, so
  the page no longer says "Good evening, hello!" (`app/models/personalization.rb`,
  `clients/universal/src/services/greeting.ts`).

## AI Insight: one engine, two surfaces (2026-11-29)

- **One engine.** `nextSteps()` in `public/next-steps.mjs` is the only recommendation pipeline. Rails
  (`Finance::NextStepFacts` → `/finance/next_steps`) and the Universal Client (`NextStep.tsx`, local
  SQLite facts) feed it, and it renders both surfaces through `mountNext()`.
- **AI Insight page** (sidebar module `ai_assistant`, `default_sidebar_visible: true`): page
  `assistant` lists up to three recommendations with Ask, Later and Dismiss.
- **Contextual recommendations** on Overview, Accounts, Transactions, Import, Categories, Budgets,
  Recurring, Reports and Forecast: the single highest-priority item for that page, boosted by page
  context, with one explicit action and Later/Dismiss. Nothing renders, and no space is used, when there
  is nothing to act on.
- **State.** Dismissed, deferred (7 days), accepted, completed and invalidated choices are kept per
  recommendation key in `finance_profiles.assistant_state` (web) and the `settings` table
  (`assistant.state.*`, apps). Cross-book choices sync through `/api/client/v1/assistant_preferences`.
- **Privacy.** The engine is deterministic and local: no model call and no data leaves the book. Model
  providers, routing, privacy, approval, spending limits and automation stay governed by Settings →
  AI (`Ai::Preference`, `Ai::Policy`); removing the visibility switches changes none of them.
- **Compatibility.** `Finance::AssistantFeedback::LEGACY_PREFERENCES` accepts and ignores writes of
  `enabled` / `organization` / `planning`, reports them as `true` to older clients, and drops stored
  values on the profile's next write. Newer clients delete their local copies on sync. No migration.

## Root cause: "MacBook Air" listed as a Ledger

The value was the **name of a local SQLite database file**. It was not a device record and not a
logical ledger.

1. On first launch the app asks the person to name the local database. The field is pre-filled with
   the computer's name (`clients/universal/src/components/NameDatabase.tsx` → `deviceName()`), and
   the name is stored as `settings.database_name` inside that SQLite file
   (`clients/universal/src/services/store.ts` `setDatabaseName`).
2. `useFinance` keeps a registry of local database slots (`billieweather.db`, `billieweather-2.db`, …)
   and exposes `databaseIds` / `databaseName` (`clients/universal/src/hooks/useFinance.tsx`).
3. The Overview host turned every slot into a "ledger" option named after its `database_name`
   (`clients/universal/src/pages/Dashboard.tsx`), or "This device" when it had no name, and the
   toolbar always showed that selector, even with only one slot
   (`clients/universal/src/overview/Overview.tsx`).
4. On the web, the single option was the `users.cloud_database_name` storage label
   (`app/views/finance/dashboard/index.html.erb`).

On the server, financial records are scoped by `user_id`, and each user has one default
`finance_books` row (`app/models/finance/book.rb`), so the web always has exactly one logical ledger.
In the app, each local database slot really is a separate set of books on that device (switching
slots changes every record shown), and slots are created on purpose (add a database, restore a
snapshot).

**Correction (presentation only, no schema change).** The Overview shows a Ledger choice only when
there are two or more books. An ordinary single-book person never sees a storage name as a filter.
When several slots exist, they are listed by the names their owner gave them. Unnamed slots fall back
to "Ledger N", never "This device". No record, slot, name or sync mapping is renamed, merged or
deleted. Device and storage information stays where it already was in Settings: Database lists the
cloud database and the local databases each device reports, Sync & backup covers sync and backups,
and Sessions lists signed-in devices.

Migrations: none (Rails and SQLite schemas unchanged).

## Verification

| Check | Result |
| --- | --- |
| Client Vitest, full suite | passed (see commit message for counts) |
| Rails: `financial_overview_redesign_test.rb` (new), dashboard period, assistant, personalization, settings, accounts overview | passed |
| `assistantBar.test.ts` (new): one recommendation, explicit labels in 6 locales, primary action, Later/Dismiss (no Hide since the AI Insight consolidation), keyboard menu, empty layout, assistant page | passed |
| `dashboardOverview.test.tsx`: single ledger hides the selector and device name, This month default, saved range survives a remount, Customize offers no AI Assistant Bar switch (since the AI Insight consolidation) | passed |
| Headless Chromium, Vite client build (before = e31d4f2, after = this change), empty and populated, desktop light/dark, 390 px mobile | bar 149 → 60 px desktop, 170 → 77 px mobile; no Ledger selector; This month; no page errors |
| Headless Chromium, Rails test server: bar, action label, no Ledger, This month, greeting; hide from Customize → gone, slot collapsed, still hidden after reload; show again; hide from the bar's menu → Customize reflects it | passed |
| Native shell (Dev.app / Stable app) GUI | not driven, so the user's desktop is not taken over; the same React bundle is verified headlessly |

Screenshots (synthetic account with the nickname "hello"):
`before-empty-desktop-light.png` → `after-empty-desktop-light.png`,
`before-populated-desktop-dark.png` → `after-populated-desktop-dark.png`,
`before-empty-mobile.png` → `after-empty-mobile.png`, `web-after-light.png`, `web-after-dark.png`.
