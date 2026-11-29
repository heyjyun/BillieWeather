# Desktop app "Connected AI Accounts" section: not yet integrated

Saved from the Claude session on 2026-11-29. Written and tested (Vitest), but not landed on `main`.

| File here | Destination |
| --- | --- |
| `aiStatus.ts` | `clients/universal/src/services/aiStatus.ts` (read-only `GET /api/client/v1/ai`, bearer token only) |
| `aiSection.tsx` | `clients/universal/src/settings/aiSection.tsx` (read-only section, no key input; links to the website) |
| `aiStatus.test.tsx` | `clients/universal/test/aiStatus.test.tsx` (3 tests, passed before it was removed from the tree) |
| `tracked.patch` | Changes to `src/settings/registry.tsx` (new `ai` area and the `ai-accounts` section) and `src/i18n/settingsHub.ts` (`areas.ai` and an `ai` block in all six languages) |

Why it is not landed: `clients/universal/test/privacy.test.ts` ("only the reviewed services know the
server API paths") fails until `src/services/aiStatus.ts` is added to `NETWORK_FILES`. That file was
claimed by session `claude-d154b8cf`, and I did not edit it.

To land it:

1. Claim the files: `ops/main-commit.sh claim <you> clients/universal/src/services/aiStatus.ts clients/universal/src/settings/aiSection.tsx clients/universal/src/settings/registry.tsx clients/universal/src/i18n/settingsHub.ts clients/universal/test/aiStatus.test.tsx clients/universal/test/privacy.test.ts clients/universal/test/featureLibrary.test.tsx clients/universal/test/workflow.test.tsx`. Claim `privacy.test.ts` only after its current owner releases it.
2. Copy the three files to their destinations and run `git apply docs/handoff/ai-runtime-client/tracked.patch`.
3. Add `join(ROOT, "src/services/aiStatus.ts")` to `NETWORK_FILES` in `test/privacy.test.ts`. Ideally also pin that the file only does a GET with no body.
4. Update `test/featureLibrary.test.tsx`, whose expected `AREAS` list now includes `"ai"` after `"features"`.
5. Update `test/workflow.test.tsx` near line 181. It accounts for every request, and Settings now also makes `GET ${API_ORIGIN}/api/client/v1/ai`, so add that to the accepted read-only requests and check it is a GET with no body.
6. Run `cd clients/universal && npx tsc --noEmit && npx vitest run && npx vite build`.
