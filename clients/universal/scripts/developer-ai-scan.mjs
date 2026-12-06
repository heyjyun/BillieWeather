#!/usr/bin/env node
// Fail-closed check that a Stable (public) build contains no developer-only AI Connections code
// (docs/architecture/ai-architecture-v2.md §4). ops/release-build.sh runs it on the frontend dist and the
// built .app after every Stable build:
//   node scripts/developer-ai-scan.mjs <dist> <BillieWeather.app>
// Exit 0: clean. Exit 1: a marker was found (each finding is printed). Exit 2: a path is missing,
// unreadable, or contains no files (so a broken build can never pass as clean).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Strings that exist only in developer-ai builds: native command names, the OAuth client, the Dev switch, the feature. */
export const DEVELOPER_AI_MARKERS = Object.freeze([
  "chatgpt_begin_login",
  "dynamic_agent_client",
  "billie.devAiConnections",
  "local_ai_stream",
  "cloud_api_save_key", "Intelligence dashboard", "Development credentials and intelligence layers",
  "developer-ai",
  // Developer AI Ledger Access (services/ai/ledgerAccess.ts, contract.ts): denial details, event, switch key.
  "ledger_account_mismatch", "ledger_not_operator", "ledger_switch_off", "billie:ai-ledger", "billie.devAiLedger",
]);

function filesUnder(path) {
  const info = statSync(path); // throws for a missing path
  if (info.isFile()) return [path];
  if (!info.isDirectory()) return [];
  return readdirSync(path).flatMap((name) => filesUnder(join(path, name)));
}

/**
 * Scans every file under `paths` (byte search, so binaries count) and returns the findings.
 * Throws when a path is missing or holds no files.
 */
export function scanForDeveloperAi(paths, markers = DEVELOPER_AI_MARKERS) {
  if (!paths.length) throw new Error("no paths to scan");
  const needles = markers.map((marker) => [marker, Buffer.from(marker, "utf8")]);
  const findings = [];
  for (const root of paths) {
    const files = filesUnder(root);
    if (!files.length) throw new Error(`${root} contains no files`);
    for (const file of files) {
      const bytes = readFileSync(file);
      for (const [marker, needle] of needles) {
        if (bytes.indexOf(needle) !== -1) findings.push({ file, marker });
      }
    }
  }
  return findings;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let findings;
  try {
    findings = scanForDeveloperAi(process.argv.slice(2));
  } catch (error) {
    console.error(`developer-ai scan could not run: ${error.message}`);
    process.exit(2);
  }
  for (const { file, marker } of findings) console.error(`developer-only AI code in a Stable build: ${marker} in ${file}`);
  process.exit(findings.length ? 1 : 0);
}
