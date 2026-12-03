-- Follow-up to clients/universal/src-tauri/migrations/0036_budget_status.sql, NOT strictly additive (it replaces
-- an index), so it waits for the same review as the Rails follow-up 20261204010100. Number it as the next free
-- SQLite migration when approved. No row is read, written or removed; every existing row satisfies both rules.
-- The one-budget-per-scope rule of 0007 then applies only to live budgets (scheduled, active, paused), so a
-- draft, a completed or an archived budget can share its period and scope with a live one (Budget spec §12).
DROP INDEX IF EXISTS index_budgets_on_scope;
CREATE UNIQUE INDEX index_budgets_on_live_scope ON budgets (period, COALESCE(category, ''), COALESCE(project_id, 0))
  WHERE status IN ('scheduled', 'active', 'paused');
