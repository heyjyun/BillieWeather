# AI Insight 2.0 — Comprehensive Product Refinement, UI/UX Redesign

Owner: `claude-e754da8a` (session label; account2, billieweather-1d). Owner-assigned 2026-12-04.
Distinct from, and builds on top of, Phase 1/Phase 2 (see
[docs/progress/AI_INSIGHT_2_PHASE2.md](AI_INSIGHT_2_PHASE2.md), both already committed to `main`).

This file is the durable source of truth for this workstream's status. If `claude-e754da8a` is gone,
resume from here and the actual repo state, not from a specific session's messages.

## Scope (owner brief, 2026-12-04)

Comprehensive redesign of AI Insight: remove "AI One-Click Classification" and "Ask in Natural
Language" cards (relocate classification to Transactions toolbar + Categories + Settings), restrict
the developer AI ledger panel to Development.app + admin + explicit toggle, make Ask Billie open by
default with personalized placeholder suggestions, full visual/IA redesign, replace emoji feedback
icons with original SVGs, financial-data consistency audit, cross-platform (Web/Dev.app/Stable.app)
parity, localization, regression tests, release handoff. Full brief preserved in this session's
transcript; not duplicated here.

## Audit finding #1 (important — changes the starting premise)

A full-repo grep (case-insensitive, `.tsx/.ts/.erb/.yml`, excluding `node_modules`) for "one-click
classif", "website ledger", "natural language", "Open Command Bar" returned **zero hits** anywhere in
current `main`. The current AI Insight implementation is:

- Desktop: `clients/universal/src/pages/Insights.tsx` — "Financial Intelligence Center" (For You /
  History / Learning tabs, `InsightCard` components, `LearningPanel`). No classification card, no NL
  instruction card.
- Web: `clients/universal/web/insights.tsx` mounted into `app/views/finance/insights/show.html.erb`'s
  `#insight-cards` div. Same card components, Rails-rendered copy.
- `show.html.erb` also renders `_chat.html.erb`, an embedded Ask Billie chat panel gated through
  `Ai::Router.first_allowed(current_user, Ai::Tasks::AGENT, tools: true)` (falls back to `Ai::Tasks::CHAT`
  without tools) — set in `app/controllers/finance/insights_controller.rb:62-67`. This is the closest
  existing thing to the brief's "developer ledger panel" / "Ask in Natural Language" card, but it isn't
  gated by admin+Dev.app+toggle today, and it isn't literally titled either of those things.

Launched a read-only audit fork (`a73daf134609ff020`) to confirm: whether these exact cards ever
existed and were removed, whether they only ever existed in the owner's conceptual description, what
`Ai::Tasks::AGENT`'s tool-access actually requires (admin? Dev.app only by convention?), current state
of Transactions toolbar / Categories / Settings → AI Connections, and any reusable
admin/dev-environment-detection mechanism. **Do not re-derive this — read its findings once reported
and update this doc**, rather than re-running the same greps.

## Coordination / claims status (as of 2026-12-04 ~04:55 CST)

Registered in `ops/agent-census.py` / `tasks.tsv`. Checked `claims.tsv`: the entire BAIE/Ask-Billie
backend stack (`app/services/ai/{router,gateway,managed,agent,tools,command_tools,instruction_registry}.rb`,
`app/services/finance/{billie_response,ask_billie,ask_billie_global,cloud_learning}.rb`,
`clients/universal/src/components/AskBilliePanel.tsx`, `clients/universal/src/insights/FeedbackControls.tsx`,
`clients/universal/src/services/aiConversation.ts`, `public/{billie-response.mjs,ask-billie-widget.*}`) is
claimed by `claude-4f5bc6f7` and its sub-labels (`-history`, `-learning`, `-tools`, `-router`, `-feedback`,
`-entity`, `-memory`, `-nlp`, `-security`), claimed 2026-12-03 ~14:00-14:30 CST. **Verified stale**: none
of these files have been touched (mtime) in >14 hours, and `claude-4f5bc6f7` is not in the reachable
peer-agent list (`ListAgents`) — this is orphaned, uncommitted work from a now-dead session, not a live
collision. There are substantial uncommitted working-tree changes in exactly these files (96 files
changed per `git diff --stat`, spanning AI/BillieCommand/OCR/Reports/Budget) that must be preserved —
**do not revert, stash, or discard them.**

Per AGENTS.md, committing through `ops/main-commit.sh` to a claimed path is refused regardless of
staleness; `admin-release` requires an explicit owner instruction naming the specific claim, which I do
not have. Plan: do the full scope of work that does **not** require editing those specific claimed
files first (card removal/relocation, Transactions/Categories/Settings, dev-ledger-panel authorization
at the parts of the stack I can reach, visual redesign, data-consistency audit, cross-platform audit).
For the pieces that genuinely require editing a claimed file (Ask Billie default-open behavior inside
`AskBilliePanel.tsx`, feedback icon swap inside `FeedbackControls.tsx`, any router-level change for
personalized-suggestion generation), record as a blocker here and in the Owner Decision Queue rather
than bypass the claim.

## Owner Decision Queue

(none yet — populated as blockers requiring owner authorization are found)

## Status

- [x] Registered workstream, read AGENTS.md/CLAUDE.md, read Phase 2 status doc, surveyed claims.tsv.
- [x] Launched read-only audit fork for current-vs-brief UI reality check.
- [ ] Awaiting audit fork results before further implementation decisions.
