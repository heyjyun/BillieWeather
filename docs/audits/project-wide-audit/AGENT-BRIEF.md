# Project-wide audit: rules for every audit agent

Campaign lead (Audit Director): Claude Code session `claude-3413dc26`, started 2026-12-09 17:56 CST.
Snapshot audited: `main` at `5c532227` (later commits may land from other sessions; cite the commit you read).

## Hard rules (violating any of these is a campaign failure)

1. **Read-only by default.** Audit agents do not edit, stage, commit, stash, or revert anything in the
   repository, except writing their own result file under `docs/audits/project-wide-audit/raw/`.
   Remediation agents get separate written instructions.
2. **No branches, no worktrees** (AGENTS.md main-only rule). Never run `git checkout`, `git switch`,
   `git worktree`, `git stash`, `git reset`, `git clean`, `git add`, `git commit`.
3. **Production and migration are off-limits.** Never connect to PostgreSQL on port **5433** (the new
   local Production cluster), Neon (any branch), Cloud Run, Cloudflare, Google Secret Manager, or
   `/Library/BillieWeather`. Never run anything under `ops/local-production/`, `ops/cloudflare/`,
   `ops/release*.sh`, `ops/dev-update.sh run`, `ops/install-dev.sh`, `wrangler`, `gcloud`, `neonctl`,
   `cloudflared`. Reading their source in the repo is fine. Never run `find`, `grep`, `ls` or similar outside the repo and `~/.gem`/`$(bundle show --paths)` gem dirs; never traverse `/Library/BillieWeather` even for gem source (use `bundle show <gem>` / `gem contents <gem>` instead).
4. **Do not touch Development services** (:3000, :8100, devdb :5434) or the Dev/Stable apps. Do not
   read the owner's SQLite files or any real user data. Synthetic fixtures only.
5. **Secrets:** never print secret values. If you find one committed, report file + line + kind only.
6. **Resource discipline:** the Mac mini (12 cores, 16 GB) is running the Production migration. Prefer
   static reading (Read/Grep/git). Do not run full test suites. If a small targeted test genuinely
   proves a finding, run at most one at a time, prefixed with `nice -n 15`, against the local Rails test
   database (port 5432) or Vitest/cargo unit tests, and say so. No load tests. No `yarn install`,
   `bundle install`, or network package audits.
7. **No paid API calls**, no external network calls except reading public docs if essential.
8. **Never fabricate** evidence, line numbers, test results, or measurements. Mark anything not
   directly verified as `"confidence": "low"` / hypothesis.
9. Other campaigns own these areas (audit them read-only, do not propose to edit them in this campaign;
   tag findings with `"conflict"`):
   - Local-first Production migration (`claude-582ff47d`, active, PRIORITY): `ops/local-production/**`,
     `ops/cloudflare/**`, `ops/cloud-run/**`, `docs/campaigns/local-first-production/**`, release tooling.
   - Task 01 finance materialization (`claude-eeacfe1b`, claims in `.git/billie-coordination/claims.tsv`):
     `app/services/finance/{materialization*,account_facts,data_deletion,flows,snapshot,spending_breakdown,insight_chat}.rb`,
     `app/services/finance/fx/ledger_values.rb`, `lib/billie_finance_signal.rb`, `db/schema.rb`, its migrations.
   - FIE V2 (worktrees `../BillieWeather-fie-v2*`, branches `fie-v2*`): forecasting/BAIE eval new paths.
   - OCR (worktree `../BillieWeather-ocr-h1`, branch `ocr-h3-h10`) and NLP V2 campaigns:
     `packages/finance-core/src/{docintel,receipt,nlp}`, `clients/universal/src/services/ocr`,
     `app/services/finance/nlp`, `tools/{ocr,nlp}-bench`.
   Check `.git/billie-coordination/claims.tsv` before calling anything "unowned".

## Output

Write exactly one file: `docs/audits/project-wide-audit/raw/<WORKSTREAM-ID>.json`:

```json
{
  "workstream": "A04a",
  "agent_model": "opus|sonnet|haiku",
  "snapshot": "<git sha you read>",
  "scope_covered": ["paths / subsystems actually read"],
  "scope_not_covered": ["what you did not get to, and why"],
  "findings": [
    {
      "local_id": "A04a-01",
      "domain": "A04",
      "title": "short",
      "kind": "defect | hypothesis | improvement | false_positive_checked",
      "severity": "critical | high | medium | low | info",
      "complexity": "L1 | L2 | L3 | L4",
      "confidence": "high | medium | low",
      "files": ["path:line", "..."],
      "symbols": ["Class#method"],
      "description": "what is wrong",
      "evidence": "quoted code / reasoning / command + output actually observed",
      "reproduction": "steps or test that would show it (say if not executed)",
      "expected": "...",
      "actual": "...",
      "financial_impact": "none | describe",
      "security_impact": "none | describe",
      "proposed_remediation": "...",
      "regression_risk": "low | medium | high",
      "conflict": "none | campaign name + path",
      "fable_candidate": false,
      "fable_rationale": ""
    }
  ]
}
```

Complexity: **L1** = narrow, unambiguous, low regression risk, testable, unowned path, no owner decision.
**L2** = moderate, needs a design note. **L3** = hard reasoning/architecture (possible Fable task).
**L4** = critical/operationally sensitive (data corruption, serious security hole, financial
misstatement, production instability, migration interference) — report it, never act on it.

Quality bar: one finding per root cause (merge symptoms). Prefer 8 real, evidenced findings over 30
speculative ones. Record checks that came out clean as `false_positive_checked` so coverage is visible.
Your final message to the Director: a 10–20 line summary (counts by severity, the top 3 findings,
anything L4 first).
