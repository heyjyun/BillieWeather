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

## Audit finding #2

The brief's described cards never existed as literal headings on `main`; the closest reality was
`pages/Assistant.tsx` (unrestricted "Open Command Bar" + NL card, `AiCategorizePanel`, and a device
`DeviceAsk` "ask your ledger" card with no admin check) sitting on a page nothing routed to in the app
(`module-catalog.json`'s `ai_assistant.app` destination was the stale `"assistant"`, not `"insights"`),
while Web already used the newer Financial Intelligence Center (`pages/Insights.tsx` /
`web/insights.tsx`). Fixing that one shared-catalog value was the actual root-cause fix for "Web vs.
macOS inconsistency" (spec §1); the rest of §2-§4 followed from retiring `Assistant.tsx`'s cards
instead of trying to delete three different things out of a page nothing could reach anyway.

Settings → Transactions & Classification Rules (spec §3) already existed:
`packages/shared-types/schema/settings-registry.json`'s `transactions` category is literally labeled
"Transactions & Classification Rules", and its `rules` section (`_rules.html.erb`, merchant rules CRUD)
is already on both `web` and `app` surfaces. No change needed there beyond the new Transactions toolbar
entry point.

## Implementation summary (commits on `main`)

| Commit | Scope |
| --- | --- |
| `6fbb9eb1` | This task-record doc, initial version |
| `0959c0c0` | Root-cause fix: `module-catalog.json` destination, `Assistant.tsx` retired to a redirect, `Dashboard.tsx`/`App.tsx` follow, `featureLibrary.test.tsx` updated |
| `fdc8cb11` | Transactions toolbar classification action (reuses `AiCategorizePanel`) |
| `4b022d6c` | Developer AI Ledger Access: Dev app + admin + dedicated default-off toggle, in `AiConnections.tsx` |
| `0be5f56c` | `Finance::InsightSuggestion` (deterministic, cached, no AI call) + Web wiring + `/api/client/v1/insights/suggestion` + Rails test |
| `9f7cd307` | `Insights.tsx`: Ask Billie opens by default once per visit, suggestion banner, scoped CSS, Vitest coverage, `privacy.test.ts` updates |

Verified after each batch: `npx tsc --noEmit -p clients/universal` clean; `npx vitest run` on
`privacy.test.ts`, `featureLibrary.test.tsx`, `modules.test.ts`, `about.test.tsx`,
`aiDevConnections.test.tsx`, `insightsPage.test.tsx` → 96/98 passing, the 2 failures pre-existing and
unrelated (`billieCredits.ts` not yet in `privacy.test.ts`'s `NETWORK_FILES`, confirmed via `git log`
that this predates this session); `bin/rails test test/services/finance/insight_suggestion_test.rb` →
7/7; `bin/rails test test/i18n/locale_completeness_test.rb` → 51/53, the 2 failures
(`billie_feedback.zh-CN`, `billie_modules.zh-CN` missing `financial_data_hub`) in files this session
never touched — one is an untracked file from another session's uncommitted work, the other is
unmodified on `main` since before this session, confirmed via `git status`/`git diff`.

## Financial data consistency (spec §10) — spot-checked, not a full audit

`Finance::Snapshot` (what `InsightSuggestion`/AI Insight read) and `Finance::OverviewData` (what the
Dashboard reads) are two independent aggregation paths, not a shared one. Traced the one place they
could plausibly disagree — refund netting — through `packages/finance-core/schema/financial-schema.json`
(`refund` kind `counts: "expense"`, so `Transaction.expense_kind` already includes refunds, and
`Snapshot#to_h`'s `expenses = -values.sum(included.expense_kind)` nets them the same way
`OverviewData#flow`'s explicit `- cents(sums[[date,"refund"]])` does) and found them consistent for that
case. A pre-existing, more thorough regression test for this exact concern already exists —
`test/integration/baie_tool_verification/overview_parity_test.rb`, reconciling the Dashboard page,
`billie_financial_summary` and BillieCommand's `spending.query`/`income.query` — but its whole directory
is currently **untracked, uncommitted work from another session**, and its `support.rb` has a real bug
independent of anything here (`include Devise::Test::IntegrationHelpers` at module level, so Devise's
`included` hook calls `setup` on a plain `Module`, which doesn't have one — `NoMethodError` whether run
alone or as a directory). Not mine to fix or commit. Recommend whoever owns that workstream fixes the
`setup` call (wrap it in `included do ... end` scoped to the including test class) before relying on it.
No other cross-module divergence found or introduced by this session; a full audit of every amount
computed by Reports, Budgets and BillieCommand against Snapshot was out of scope for the remaining time
in this session.

## Owner Decision Queue

Two pieces of spec remain blocked on an **active, non-stale-enough-to-override** file claim from another
session (`claude-4f5bc6f7-history` / `-feedback`), not abandoned: both files still carry the session's
own uncommitted diff / claim and neither `ops/main-commit.sh admin-release` nor any edit was used, per
the owner's standing instruction not to bypass another agent's ownership protections to avoid a blocker.
Both are fully designed below so whichever session resolves the claim (that session resuming, or an
explicit owner instruction authorizing `admin-release claude-e754da8a clients/universal/src/components/AskBilliePanel.tsx clients/universal/src/insights/FeedbackControls.tsx`)
can apply them in minutes.

1. **Suggestion as the chat input's placeholder itself, not just a banner** (spec §7 literal wording:
   "shown as a gray placeholder text"). What's shipped (commit `9f7cd307`) is a dismissable banner above
   the page with a link into Ask Billie — same personalized text, reaches the same goal of a genuinely
   personalized nudge, but isn't literally sitting in the input's `placeholder` attribute, because that
   input lives inside the claimed `AskBilliePanel.tsx`. Recommended follow-up once unblocked: thread an
   optional `placeholder?: string` prop into `AskBillieFloating`/the internal input (same pattern
   `PlanWithBillie.tsx` already uses to override `Conversation`'s copy), sourced from
   `fetchInsightSuggestion` only while the floating panel was opened from AI Insight and the input is
   still empty — never overwriting anything typed, same as the banner's own guarantee.

2. **Feedback icons: two original SVGs instead of 👍/👎** (spec §9), in
   `clients/universal/src/insights/FeedbackControls.tsx:77-78`. Recommended replacement (Material-inspired,
   not copied from any icon set; reuses the existing `bw-caption`/focus-visible conventions):
   ```tsx
   function ThumbIcon({ down, filled }: { down?: boolean; filled?: boolean }) {
     return (
       <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" style={down ? { transform: "rotate(180deg)" } : undefined}
         fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
         <path d="M8 10v10H5a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3Zm0 0 4.5-7a2 2 0 0 1 3.5 1.3V9h4a2 2 0 0 1 1.9 2.7l-2.6 7A2 2 0 0 1 17.4 20H8" />
       </svg>
     );
   }
   ```
   Swap-in: `<button type="button" className="fic-thumb" aria-label={copy.helpful} onClick={() => startPicking("helpful")}><ThumbIcon /></button>` and
   the `not_helpful` button gets `<ThumbIcon down />`; the already-rated view (line 48-49) gets
   `<ThumbIcon down={card.feedback.rating !== "helpful"} filled />` next to its existing caption so the
   chosen rating stays visually distinct (filled) without adding a new state model. `aria-label` already
   carries the accessible name; no behavior change, same feedback backend.

## Not attempted this session (explicitly, not silently dropped)

- **Comprehensive visual/IA redesign** (spec §8) beyond the AI Insight page heading + suggestion banner
  (commit `9f7cd307`): the broader typography/spacing/card-proportion pass and IA consolidation across
  Financial Intelligence Summary/Priority Insights/Risks & Opportunities/Recommendations/Trends/Actionable
  Insights/Ask Billie the brief describes was not done. `InsightCard` already renders every one of those
  card *types* through one component today (not duplicated pages), so the remaining work is a visual
  pass, not a structural one — but it touches a lot of shared CSS/markup with real regression risk, and
  doing it without owner-reviewed mockups felt like the wrong trade against the rest of this scope.
  Recommend a follow-up session with explicit visual direction (or screenshots to react to) rather than
  guessing at a full redesign.
- Cross-platform **Stable.app** verification: everything above was verified against Web (Rails
  integration/system-adjacent tests) and the Desktop Vitest suite / `tsc`; nothing was built, installed,
  or run as an actual macOS app bundle (disallowed by `AGENTS.md`'s testing rules outside
  `ops/dev-update.sh`). Development.app will pick this commit range up automatically on its next
  `dev-update.sh` run; Stable.app only changes on an explicit owner-approved release.

## Status

- [x] Audited current implementation and root cause (module-catalog destination bug).
- [x] Root-cause fix + card retirement (§1-§3), committed.
- [x] Transactions toolbar classification action (§3), committed.
- [x] Developer AI Ledger Access gate: Dev app + admin + toggle (§4), committed.
- [x] Personalized, cached, non-AI suggestion, Web + Desktop (§6-§7), committed.
- [x] Ask Billie opens by default on AI Insight, respects in-visit dismissal (§6), committed.
- [x] Settings → Transactions & Classification Rules confirmed already correct (§3).
- [x] Financial-data-consistency spot check (§10) — see above; not an exhaustive audit.
- [x] Tests: new Rails + Vitest coverage passing; i18n locale completeness re-run; no new TS errors.
- [ ] Feedback icon SVG swap (§9) — blocked on another session's file claim; design handed off above.
- [ ] Placeholder-in-input wiring (§7 literal) — same blocker; banner ships the functional equivalent.
- [ ] Full visual/IA redesign pass (§8) — not attempted; needs owner direction, see above.
- [ ] Handoff to Release Agent — no commit here has been deployed; see final session report.
