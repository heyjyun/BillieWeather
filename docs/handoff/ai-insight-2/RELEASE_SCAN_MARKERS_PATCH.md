# Release-gate patch for owner review: Developer AI Ledger Access markers

Status: **prepared, not applied.** `clients/universal/scripts/developer-ai-scan.mjs` is a Stable release
gate (`ops/release-build.sh:76`). Agents do not edit release gates on their own; apply this when you approve
it (one-line change, then commit through `ops/main-commit.sh`).

## Why

`9c932505` added `src/services/ai/ledgerAccess.ts` (Developer AI Ledger Access). It is reached only through
dynamic imports behind `DEVELOPER_AI`, so public builds drop it — but the scan's marker list predates it,
so a future regression that leaked it into a Stable build would pass the gate.

## Evidence (2026-12-05, working tree at `672965b7` + the ledger-scope change)

Both bundles were built into a scratch directory with `npx vite build --outDir <scratch>`, once without
`VITE_BILLIE_DEVELOPER_AI` (public) and once with `VITE_BILLIE_DEVELOPER_AI=1` (Dev):

| Marker | Public build files | Dev build files |
| --- | --- | --- |
| `ledger_account_mismatch` | 0 | 1 |
| `ledger_not_operator` | 0 | 1 |
| `ledger_switch_off` | 0 | 1 |
| `billie:ai-ledger` | 0 | 1 |
| `billie.devAiLedger` | 0 | 1 |

Today's gate on the public build: exit 0. The same gate with the five markers added: 0 findings on the
public build and all five found in the Dev build. So the patch tightens the gate without breaking a clean
Stable build.

Not proposed: `developmentOperator` / `development_operator`. They are in public builds on purpose: the
account payload type is shared, and the UI uses the flag as a visibility hint only.

## Patch

```diff
--- a/clients/universal/scripts/developer-ai-scan.mjs
+++ b/clients/universal/scripts/developer-ai-scan.mjs
@@ export const DEVELOPER_AI_MARKERS = Object.freeze([
   "cloud_api_save_key", "Intelligence dashboard", "Development credentials and intelligence layers",
   "developer-ai",
+  // Developer AI Ledger Access (services/ai/ledgerAccess.ts, contract.ts): denial details, event, switch key.
+  "ledger_account_mismatch", "ledger_not_operator", "ledger_switch_off", "billie:ai-ledger", "billie.devAiLedger",
 ]);
```

Check after applying: build the public bundle as above, then run
`node scripts/developer-ai-scan.mjs <public-dist>`. Expect exit 0; the Dev bundle should report the new markers.
