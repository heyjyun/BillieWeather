# AI runtime progress

## 2026-11-29 intake

The Git root is the nested `billieweather/` directory. Intake was clean at
`79d0581adc2975d452beecaaed6044f4311a6361` on `main`, seven commits ahead of the local
`origin/main` ref. There were no staged, modified or untracked source files. Claude's server
changes are committed as `9ec5bfc`; the desktop candidate is preserved by `bf1c1cb` under
`docs/handoff/ai-runtime-client/`. The reported scratchpad and Rails result both remain readable.
The desktop tracked patch passes `git apply --check` against the intake tree.

| Area | Intake classification and evidence |
| --- | --- |
| Rails gateway, adapters, Web settings, agent endpoint, billing scaffold | Committed. Claude's test result is recorded in the handoff; independent baseline started. Credentials and provider behavior in that result were mocked. |
| Universal Client | Candidate committed as handoff materials. Integration into runtime source is pending. `clients/universal/test/privacy.test.ts` is still claimed by `claude-d154b8cf`. Multiple Claude processes were present; process presence alone does not map a PID to a claim. |
| Releases and operations | Earlier working-tree release changes are now committed. The claims held by `claude-d154b8cf` cover several release scripts, native app metadata and registration paths. |
| Development | `bf1c1cb` deployed, Dev.app build 221 embeds that commit, Rails :3000 and Identity :8100 returned 200 from the managed environment. The previous handoff reports the AI migration applied to Neon Development. |
| Production | Installed Stable 0.9.0 build 179. Hosted state and release evidence are being checked read-only. |
| Remaining code work | Ask Billie proposal review, endpoint and capability restrictions, quota admission, local and runtime integration, billing simulation, and broader financial tools are tracked below. |

The audit paths are claimed by `codex-ai-runtime`. Claims are checked again before each code change.
Claude's recorded Rails baseline is 1012 tests, 35435 assertions, zero failures/errors, two skips.
