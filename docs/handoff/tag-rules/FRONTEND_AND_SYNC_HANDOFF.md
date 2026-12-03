# Standing tag rules — frontend + Desktop-sync handoff

Backend is done and tested (see `docs/architecture/tag-rules.md` for the design). This is what a
follow-up pass needs to finish wiring up the parts this session could not touch, because the relevant
files were claimed by other sessions for this task's entire run:

- `app/controllers/finance/categories_controller.rb`, `config/routes/categories.rb`,
  `clients/universal/src/categories/{backend.ts,CategoriesPage.tsx,model.ts,categoriesMessages.ts}`,
  `clients/universal/web/categoriesBackend.ts`, and the `ManageCategoriesDialog.tsx` file itself — all
  claimed by `claude-cat-live`.
- `clients/universal/src-tauri/migrations` (whole directory), `client_api/v1/finance_controller.rb`,
  `clients/universal/src/services/store.ts`, `pages/Categories.tsx` — claimed by `claude-cat-sync`.

## Backend API (already live, already tested)

`Finance::TagRulesController` under `/app/finance/tag_rules` (`config/routes/tag_rules.rb` +
`config/initializers/tag_rules_routes.rb` — additive files, loaded after `config/routes.rb`, so they
did not require claiming the main routes file):

- `GET /app/finance/tag_rules`
  → `{"tag_rules": [{"id", "tag_id", "tag_name", "merchant_key", "category", "bank_account_id",
    "bank_account_name", "project_id", "project_name", "active"}, ...]}`
- `POST /app/finance/tag_rules` body `{"tag_rule": {"tag_id": 1, "merchant_key": "starbucks"}}`
  (any subset of `merchant_key`/`category`/`bank_account_id`/`project_id`, at least one required)
  → `201` with the created rule's JSON plus `{"applied": N, "rule_batch_id": "<uuid>"}` from its
  immediate retroactive sweep of already-booked matching transactions. `422` with `{"errors": [...]}` on
  a validation failure (duplicate condition, unknown category, tag/account/project not owned by the
  signed-in person, no condition field present).
- `PATCH /app/finance/tag_rules/:id` body `{"tag_rule": {...any subset, including "active": false}}`
  → same success shape; re-sweeps only when the result is `active`. `404` for another person's rule.
- `DELETE /app/finance/tag_rules/:id` → `{"id": N}`. Does not touch transactions already tagged by that
  rule — only stops future application. `404` for another person's rule.

All four actions call `audit!` (the existing `BaseController` convention), so a rule's own
create/update/delete is itself an audited, reversible-the-normal-way action, on top of the
`Finance::TagRuleApplier`-driven batches each create/update triggers for the transactions it sweeps.

## What the Categories page UI needs to add

In `ManageCategoriesDialog.tsx` (or wherever its "Tags" section lives once `claude-cat-live` lands its
own work), add a "Standing rules" list per tag (or a standalone rules list, whichever reads better next
to the existing MerchantRule management UI, which is the closest existing precedent for this list/edit/
delete pattern):

1. List existing rules: tag name, which condition fields are set and their values (merchant/category/
   account/project name — resolve ids to names the same way `backend.ts`/`model.ts` already do for
   merchant rules), and an active toggle.
2. Create: a small form — pick a tag, then any combination of merchant (free text, normalize client-side
   the same light way or just send it raw and let the server's `Categorizer.merchant_key` normalize it),
   category (existing category picker), account, project. Disable submit until at least one condition
   field is set, mirroring the server's own validation.
3. Edit: same form, pre-filled, `PATCH`.
4. Delete: confirm, `DELETE`. Mention in the confirmation copy that already-tagged transactions keep
   their tag — only future automatic application stops (matches the backend's actual behavior, see
   above).
5. Surface `applied`/`rule_batch_id` from a successful create/update/toggle-on response as a toast/undo
   affordance consistent with however `claude-cat-live`'s other bulk actions on this page report "N
   transactions updated" + an undo button — `rule_batch_id` is a normal `Finance::Ledger#undo_batch` id,
   so the existing bulk-undo UI plumbing (if any already exists on this page) should work unmodified.

## Desktop sync (for `claude-cat-sync` or whoever has `src-tauri/migrations` free next)

No SQLite table or `store.ts` sync code exists yet for tag rules — this session left it out entirely
rather than fight over those two claimed paths. To add it:

1. New SQLite migration in `clients/universal/src-tauri/migrations` mirroring
   `db/migrate/20261203150000_create_finance_tag_rules.rb`'s shape closely enough for sync: a
   `tag_rules` table with `remote_id` (nullable until synced), `tag_remote_id`/`tag_local_id`,
   `merchant_key`, `category`, `bank_account_*`, `project_*`, `active`, timestamps — follow whatever
   naming convention `merchant_rules`' own SQLite table already uses (same local/remote-id-pairing
   pattern `MerchantRule` sync already solved); `tag_rule_suppressions` likely does not need to sync at
   all (it is a narrow, server-only "don't re-add this one tag to this one transaction" marker — the
   Desktop client only needs to know the tag isn't on that transaction, which syncs already via normal
   transaction-tag sync; the suppression row itself has no UI and no reason to exist offline).
2. Add tag rules to whatever pull/push cycle `clients/universal/src/services/store.ts` already runs for
   `merchant_rules` — same shape of work, not attempted here per this task's explicit instruction not to
   edit that file.
3. `client_api/v1/finance_controller.rb` (claimed by `claude-cat-sync`) is presumably where the
   Desktop-facing sync endpoint for merchant rules already lives; add tag rules alongside it using
   `Finance::TagRulesController`'s same query shape (`current_user.finance_tag_rules`) rather than
   duplicating logic — the applier (`Finance::TagRuleApplier`) and model stay server-side; Desktop only
   ever needs to read/write rule rows and see their effect on transaction tags, not run the sweep itself.

## Nothing above is required for the backend to work correctly today

`Finance::TagRulesController`'s JSON API is fully functional and tested right now, independent of any
frontend. `BillieCommand`'s `tag.apply ... always: yes` natural-language path is also fully functional
today without any UI change, since it manages rules entirely through the command/undo pipeline. The
items above are purely about giving a person a page to directly list/create/edit/delete rules outside
of asking Billie Command to do it, and about Desktop parity.
