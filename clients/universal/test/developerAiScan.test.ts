// The fail-closed Stable scan for developer-only AI code (scripts/developer-ai-scan.mjs, used by
// ops/release-build.sh). Runs on fake dist and app folders only; no build happens here.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
// @ts-expect-error plain JS build script
import { DEVELOPER_AI_MARKERS, scanForDeveloperAi } from "../scripts/developer-ai-scan.mjs";

const SCRIPT = join(__dirname, "../scripts/developer-ai-scan.mjs");
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "bw-devai-scan-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function fakeBuild(extra: Record<string, string | Buffer> = {}) {
  const dist = join(root, "dist");
  const binary = join(root, "BillieWeather.app/Contents/MacOS");
  mkdirSync(join(dist, "assets"), { recursive: true });
  mkdirSync(binary, { recursive: true });
  writeFileSync(join(dist, "index.html"), "<!doctype html><script src=assets/index.js></script>");
  writeFileSync(join(dist, "assets/index.js"), "export const ok = 'chatgpt_status';");
  writeFileSync(join(binary, "billieweather"), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1, 2, 3]));
  for (const [path, content] of Object.entries(extra)) writeFileSync(join(root, path), content);
  return [dist, join(root, "BillieWeather.app")];
}

const run = (paths: string[]) => spawnSync(process.execPath, [SCRIPT, ...paths], { encoding: "utf8" });

it("passes a clean Stable build", () => {
  const paths = fakeBuild();
  expect(scanForDeveloperAi(paths)).toEqual([]);
  expect(run(paths).status).toBe(0);
});

it("finds every marker in the frontend or inside the binary", () => {
  expect(DEVELOPER_AI_MARKERS).toEqual(["chatgpt_begin_login", "dynamic_agent_client", "billie.devAiConnections", "local_ai_stream", "cloud_api_save_key", "Intelligence dashboard", "Development credentials and intelligence layers", "developer-ai",
    "ledger_account_mismatch", "ledger_not_operator", "ledger_switch_off", "billie:ai-ledger", "billie.devAiLedger"]);
  for (const marker of DEVELOPER_AI_MARKERS) {
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root);
    const inBinary = Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(marker), Buffer.from([0])]);
    const paths = fakeBuild({ "dist/assets/chunk.js": `const k="${marker}"`, "BillieWeather.app/Contents/MacOS/billieweather": inBinary });
    const findings = scanForDeveloperAi(paths);
    expect(findings.map((f: { marker: string }) => f.marker)).toEqual([marker, marker]);
    const result = run(paths);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(marker);
  }
});

// A Stable build that leaked only the Ledger Access code (no other developer-AI string) must still fail,
// and a build that merely carries the shared account flag (developmentOperator) must still pass.
it("catches each Developer AI Ledger Access marker on its own and still passes the shared operator flag", () => {
  const ledger = ["ledger_account_mismatch", "ledger_not_operator", "ledger_switch_off", "billie:ai-ledger", "billie.devAiLedger"];
  for (const marker of ledger) {
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root);
    const paths = fakeBuild({ "dist/assets/ledger.js": `throw new Error("${marker}")` });
    expect(scanForDeveloperAi(paths).map((f: { marker: string }) => f.marker)).toEqual([marker]);
    expect(run(paths).status).toBe(1);
  }
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root);
  const clean = fakeBuild({ "dist/assets/account.js": "const a={developmentOperator:false,development_operator:false,ledger_unavailable:1}" });
  expect(scanForDeveloperAi(clean)).toEqual([]);
  expect(run(clean).status).toBe(0);
});

it("fails closed when a path is missing or empty", () => {
  const [dist] = fakeBuild();
  expect(run([dist, join(root, "missing.app")]).status).toBe(2);
  mkdirSync(join(root, "empty"));
  expect(run([join(root, "empty")]).status).toBe(2);
  expect(run([]).status).toBe(2);
});

it("is wired into the Stable release build after every build", () => {
  const script = readFileSync(join(__dirname, "../../../ops/release-build.sh"), "utf8");
  expect(script).toMatch(/node scripts\/developer-ai-scan\.mjs dist "\$APP"\) \|\| die/);
  const loop = script.slice(script.indexOf("for n in 1 2; do"), script.indexOf("done", script.indexOf("for n in 1 2; do")));
  expect(loop).toContain("developer-ai-scan.mjs");
});

// The Rails website serves these committed bundles to every visitor, so they are public builds too.
it("finds no developer-only AI code in the committed website bundles", () => {
  const publicDir = join(__dirname, "../../../public");
  const bundles = ["financial-overview.js", "accounts-table.js", "billie-command.js", "billie-settings.js", "billie.js",
    "billie-fx.js", "billie-interaction.js", "billie-theme.js"].map((name) => join(publicDir, name));
  expect(scanForDeveloperAi(bundles)).toEqual([]);
});
