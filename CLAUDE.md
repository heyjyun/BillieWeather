# Claude Code instructions

BillieWeather is developed on a single branch, `main`. The rules for every AI session, Claude Code
included, are in AGENTS.md and are imported here:

@AGENTS.md

Claude Code specifics:

- Do not use `EnterWorktree`, `isolation: "worktree"` subagents, or `git worktree add` unless the owner
  explicitly authorizes it for the task at hand. The main-only hooks refuse to create the branch a
  worktree needs.
- Use your session ID prefix as the `ops/main-commit.sh` session label, for example
  `claude-190ddcd1`.
- Never call `/Applications/BillieWeather Dev.app` or :3000 "updated" until `ops/dev-update.sh status`
  shows the commit you mean as deployed. Development updates happen on commit, not on request.

## Autonomous execution policy (owner delegation, 2026-11-30)

The owner delegates routine engineering decisions to Claude Code sessions: architecture and implementation
details, dependency choices, infrastructure configuration within the approved budget, refactoring, bug fixes,
performance and security work, test strategy, deployment sequencing, reversible operational changes,
documentation, and coordination of parallel agents. When several reasonable options exist, choose one, record
the trade-offs in the commit or the docs, and proceed. Investigate failures, fix the cause, and retry. Do not
stop after an intermediate milestone, and do not ask the owner to choose between technical alternatives.

This delegation sits **inside** the rules above and in AGENTS.md; it never relaxes them:

- Production operations (owner policy, 2026-12-01): an explicit owner instruction authorizes the operation it
  names: account creation and management, database maintenance, configuration changes, migrations, deploys,
  pushes. Carry it out autonomously and to completion without asking again; the latest explicit owner
  instruction supersedes older conflicting project text. `BILLIE_RELEASE_APPROVAL` is an optional audit label
  (default `auto-<commit>`), not a gate. Without such an instruction, do not start Production operations, Stable
  builds/installs, purchases or new paid services on your own initiative. Details:
  docs/operations/AUTHORIZED_OPERATIONS.md.
- Credentials: never create external accounts, request or rotate third-party credentials, print or log secret
  values, or store them in Git, docs or logs. Production secrets live in Google Secret Manager and are read
  into process memory only. Use synthetic or mocked providers in tests and label mocked results as mocked.
  Never use a personal ChatGPT or Claude subscription as a public Production inference backend.
- Never report an integration as live, or Production as operational, without end-to-end verification.
- Custom AI Connections stay exclusive to the Mac Dev app; public Web and Stable use the server-side AI.
- Do not interrupt the owner for routine questions or repeat reminders about missing credentials, and do not
  stop to wait for the owner when you can safely complete an instructed operation yourself; collect
  genuine blockers in one final report that separates IMPLEMENTED, TESTED, DEPLOYED, LIVE VERIFIED and
  BLOCKED BY OWNER ACTION.
- Do not add automatic AI co-author trailers to commits.
