# Admin feature inventory

Every admin surface is gated by `User#developer?` (app/models/user.rb): a persisted, non-demo, non-agent account whose
`finance_owner_uid` is listed in the env var `BILLIE_ADMIN_OWNER_IDS` (comma-separated). Everyone else gets 404
(`Admin::BaseController#require_admin`, `DemoStudio::Access.authorized?`, and `authenticate :user, ->(u) { u.developer? }`
for the mounted tools). With the env var empty or missing, nobody is an administrator and every page below answers
404; that was the 2026-12-04 Production regression.

The regression test `test/integration/admin_feature_inventory_test.rb` ("Inventory test") fails when a page below
disappears, stops being gated, or when a new `admin/` or `demo_studio/` controller gets a route without being added
here and to the test's `INVENTORIED_CONTROLLERS`. Update both together.

## Support Admin (`/supportadmin`, base `Admin::BaseController`, layout `billie`)

| Surface | GET path | Controller | Flag | Linked from | Other tests |
| --- | --- | --- | --- | --- | --- |
| Home / overview | `/supportadmin` | `admin/home` | none | Support Admin sidebar (Overview) | admin_routes_access_test |
| Community (members, honors, support access) | `/supportadmin/community`, `/supportadmin/community/users/:id` | `admin/community`, `admin/community_users`, `admin/community_honors`, `admin/community_support_accesses` | none | Sidebar, home card | community tests |
| Account Data Sync | `/supportadmin/account-sync`, `/supportadmin/account-sync/runs/:id` | `admin/account_sync` | none (needs a verified release DB, otherwise 422) | Home card | admin_account_sync_test |
| AI catalog | `/supportadmin/ai` | `admin/ai_catalog` | none | Home card | ai_admin_usage_test |
| Payment methods | `/supportadmin/payment-methods` | `admin/payment_methods` | none | Sidebar, home card | payment_methods_admin_test |
| Login History (index, search, recent, CSV export) | `/supportadmin/login-history`, `/search`, `/users/:user_id/recent`, `/export` | `admin/login_history` | none (config/routes/login_history.rb) | none (type the URL) | admin_login_history_test |
| AI Insight Metrics | `/supportadmin/insight-metrics` | `admin/insight_metrics` | none (config/routes/ai_insight_metrics.rb) | none (type the URL) | insight_metrics_admin_test |
| Command Intelligence | `/supportadmin/command-intelligence`, `/rules/:id` | `admin/command_intelligence` | none (config/routes/billie_command.rb) | Sidebar | command_intelligence_admin_test |
| Billie Credits review, policies, reconciliation (JSON), analytics (JSON) | `/supportadmin/credits`, `/policies`, `/reconciliation`, `/analytics` | `admin/billie_credits` | `BillieCredits::Feature.enabled?` (always on in development/test; production needs `BILLIE_FEATURE_BILLIE_CREDITS=1`; routes absent otherwise) | none (type the URL) | billie_credits_test |
| Feedback triage (uncommitted at time of writing, owned by another session) | `/supportadmin/feedback` | `admin/feedback_triage` | Feedback flag (config/routes/feedback.rb) | none yet | Inventory test (only if route and `feedback_reports` table exist) |

Support Admin sidebar entries (app/views/layouts/billie.html.erb, `admin_area`): Overview, Community, Payment methods,
Command Intelligence, Membership (public page), Back to app. Home cards (app/views/admin/home/index.html.erb):
Community, Account Data Sync, AI catalog, Payment methods, Membership. Login History, Insight Metrics and Credits have
no in-app link.

## Demo Data Studio (`/demo-studio`, base `DemoStudio::BaseController`)

| Surface | GET path | Controller | Gate | Linked from |
| --- | --- | --- | --- | --- |
| Workspaces index | `/demo-studio` | `demo_studio/workspaces` | `DemoStudio::Access.authorized?` (same as `developer?`, synthetic workspace users excluded) | Finance sidebar entry `#demo-studio-nav` (`demo_studio/_nav_entry`, via `FinanceHelper#demo_studio_sidebar_entry` in finance/shared/_module_nav) |
| Workspace detail, ground truth, import status | `/demo-studio/workspaces/:id`, `/ground_truth`, `/import` | `demo_studio/workspaces` | same | Workspace list |
| Verification, session return, context switch | `/demo-studio/verification` (GET link), POST-only others | `demo_studio/verifications`, `demo_studio/sessions`, `demo_studio/contexts` | same | Studio pages; workspace switcher in layouts/billie.html.erb (operator only) |

Tests: demo_studio_access_test (all verbs 404 for non-admins, sidebar placement), Inventory test (index 200/404,
sidebar entry, empty-env 404). Design: docs/architecture/demo-data-studio.md.

## Mounted tools

| Surface | Path | Gate | Linked from | Tests |
| --- | --- | --- | --- | --- |
| Avo | `Avo.configuration.root_path` (`/admin/avo`) | `authenticate :user, developer?` (config/routes/avo.rb) | User menu "Admin" item (app/views/account/shared/menu/_user_items.html.erb, rendered only in the account shell, not the finance `/app` layout) | admin_routes_access_test, Inventory test |
| Sidekiq web | `/developers/sidekiq` | same (config/routes/sidekiq.rb) | none | admin_routes_access_test, Inventory test |

## Known behavior worth remembering

- Signed-out visitors are redirected to sign-in by Devise (302/401) on Support Admin; signed-in non-admins get 404.
- `/supportadmin/account-sync` returns 422 (not 200) for an admin when no release target is configured; the Inventory
  test accepts 200 or 422 for that page only.
