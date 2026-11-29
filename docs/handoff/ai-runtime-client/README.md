# Desktop Connected AI Accounts handoff

Saved from the Claude session on 2026-11-29. The original networked candidate is preserved in commit `60c268a`. Files in this directory are historical. The integrated source and verification are described below.

| File here | Destination |
| --- | --- |
| `aiStatus.ts` | `clients/universal/src/services/aiStatus.ts` (read-only `GET /api/client/v1/ai`, bearer token only) |
| `aiSection.tsx` | `clients/universal/src/settings/aiSection.tsx` (read-only section, no key input; links to the website) |
| `aiStatus.test.tsx` | `clients/universal/test/aiStatus.test.tsx` (read-only transport, status rendering, account switch and offline recovery) |
| `tracked.patch` | Changes to `src/settings/registry.tsx` (new `ai` area and the `ai-accounts` section) and `src/i18n/settingsHub.ts` (`areas.ai` and an `ai` block in all six languages) |

## Integrated source

The earlier ownership of the privacy test delayed integration. When its owner released it, the client implementation landed in `clients/universal/src/services/aiStatus.ts`, `src/settings/aiSection.tsx`, and `test/aiStatus.test.tsx` under the Universal Client. The source files in this handoff directory preserve Claude’s original delivery at `60c268a`.

The live section uses the configured BillieWeather origin and the signed-in account’s token. It sends a read-only GET, rejects redirects, omits cookies and referrers, validates the JSON fields it renders and clears stale results when the session changes. It reports server setup, provider availability, connection state, quota activity and local-only mode. Connection management opens the website; the client stores no provider credential.

The exact service is covered by the reviewed-network inventory, the signed-in workflow, six focused status tests, and a browser smoke in empty and populated SQLite. The current app checks its own network, language and navigation contracts. The historical patch should not be applied to the current source.
