# Recovery: Fable deep architecture campaign

Automatic recovery after a usage limit or crash is **not** configured. No supervisor or launchd job exists for
this campaign. A new authorized Claude Code session (model Fable 5.2) resumes by hand:

1. `cd /Users/jyunzhou/Documents/Developing/BillieWeather` and read `AGENT-BRIEF.md`, then `CAMPAIGN-STATUS.md`,
   `AGENT-REGISTRY.json` and every `workstreams/WSNN.md` (each has Status and "Remaining risks and next steps").
2. `git status --short`, `git log --oneline 468f69e1..HEAD`, `ops/main-commit.sh claims`.
   - Claims under `claude-b2962c5e*` belong to this campaign. If no agent of the dead session is alive (a new
     session cannot reach the old session's agents), its uncommitted edits are orphaned work in progress: inspect
     the diff per claimed path, finish and test it, or leave it and record it. Do not discard it blindly.
   - Claims and uncommitted changes under any other label are not this campaign's: leave them alone.
3. For each workstream whose status is not DONE, start one Fable agent with the workstream's scope (section 5-16
   of the owner's campaign prompt, summarized in `TASK-REGISTRY.json`) and tell it to resume from its WS file.
4. Test databases use `TEST_ENV_NUMBER=fdNN` (`untitled_application_test_BillieWeatherfdNN`) and
   `bw_identity_fdNN_test`. Drop leftovers when the campaign ends:
   `psql -l | grep -E 'fd[0-9v]+'`.
5. Scratch data lived in the old session's scratchpad and can be gone. Nothing durable is kept there.

Restart prompt for a new session:

> Resume the Fable deep architecture campaign in /Users/jyunzhou/Documents/Developing/BillieWeather. Read
> docs/campaigns/fable-deep-architecture/RECOVERY.md and follow it. Use Fable (medium effort) for every agent.
> Do not repeat workstreams marked DONE. Finish with FINAL-REPORT.zh.md.
