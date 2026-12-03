#!/usr/bin/env node
// Runs the Tauri CLI with the BillieWeather servers baked in:
//   BILLIE_API_URL=https://your-app.onrender.com BILLIE_IDENTITY_URL=https://your-identity.onrender.com npm run desktop:build
// `dev` defaults to the local Rails server (http://localhost:3000) and the local identity service
// (services/identity-api, http://localhost:8100). A Stable `build` (com.billieweather.client) refuses
// them with no override: Stable 0.9.0 build 179 (2026-11-28) was built outside ops/release-build.sh with
// the former BILLIE_ALLOW_LOCAL_SERVERS=1 escape hatch and signed real users into Development. Stable is
// built only by ops/release-build.sh (BILLIE_RELEASE_BUILD=1) against public https servers; a local app is
// always BILLIE_VARIANT=dev.
// It allows exactly those two origins in the app's Content Security Policy and passes them to the
// frontend as VITE_BILLIE_API_URL and VITE_BILLIE_IDENTITY_URL. Nothing else may reach the network.
// `dev` and BILLIE_VARIANT=dev builds run as com.billieweather.client.dev with their own data folder; the app refuses to start as a
// debug build of the shipped app (src-tauri/src/variant.rs).
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function apiOrigin(value, fallback = "http://localhost:3000", name = "BILLIE_API_URL") {
  const url = new URL(value || fallback);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error(`${name} must be https (or http://localhost for development): ${value}`);
  }
  return url.origin;
}

export function identityOrigin(value) {
  return apiOrigin(value, "http://localhost:8100", "BILLIE_IDENTITY_URL");
}

const isLocal = (origin) => /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

/** Which app a build is: "stable" (the shipped identifier) or "dev" (BillieWeather Dev.app). */
export function buildVariant(value, command) {
  if (command === "dev") return "dev";
  const variant = (value || "stable").trim();
  if (variant !== "stable" && variant !== "dev") throw new Error(`BILLIE_VARIANT must be "stable" or "dev": ${value}`);
  return variant;
}

/**
 * The Dev app talks only to the development servers on this computer (and through them to the Neon
 * Development project). Pointing it at a hosted server would sign test accounts into production.
 */
export function assertVariantOrigins(variant, origins) {
  if (variant !== "dev") return;
  const remote = Object.entries(origins).filter(([, origin]) => !isLocal(origin));
  if (!remote.length) return;
  throw new Error(
    `Refusing to build BillieWeather Dev against a non-local server:\n` +
    remote.map(([name, origin]) => `  ${name} → ${origin}`).join("\n") +
    `\nThe Dev app uses http://localhost:3000 and http://localhost:8100 only (Neon development).`,
  );
}

/** Throws when a release build would bake in a localhost server. `allowLocal` is only ever the Dev variant. */
export function assertReleaseOrigins(command, origins, allowLocal = false) {
  if (command !== "build" || allowLocal) return;
  const local = Object.entries(origins).filter(([, origin]) => isLocal(origin));
  if (!local.length) return;
  throw new Error(
    `Refusing to build a desktop app that depends on development servers on this computer:\n` +
    local.map(([name, origin]) => `  ${name} → ${origin}`).join("\n") +
    `\nSet BILLIE_API_URL and BILLIE_IDENTITY_URL to the deployed https servers, or build the Dev app ` +
    `(BILLIE_VARIANT=dev) for local servers.`,
  );
}

/** Hosts a Stable app must never talk to: this computer, private networks, the tailnet, mDNS, Neon Development. */
export function developmentHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (["localhost", "0.0.0.0", "::", "::1"].includes(host) || host.endsWith(".localhost")) return true;
  if (/\.(local|internal|lan|home|test|example|invalid|ts\.net)$/.test(host)) return true;
  if (/^[0-9.]+$/.test(host) || host.includes(":")) return true; // IP literals: no certificate-backed identity
  return /(^|[.-])(dev|development|staging|qa|test)([.-]|$)|odd-firefly|ep-old-surf/.test(host);
}

/**
 * A Stable build (the shipped identifier) is a release: only ops/release-build.sh makes one, and only
 * against public https origins. There is deliberately no override.
 */
export function assertStableBuild(variant, command, origins, env = {}) {
  if (variant !== "stable" || command !== "build") return;
  const problems = [];
  if (env.BILLIE_RELEASE_BUILD !== "1") problems.push("Stable builds come only from ops/release-build.sh (BILLIE_RELEASE_BUILD=1)");
  // On-device OCR reaches Stable only with a separate owner authorization (OCR program brief); the Dev app's
  // ops/dev-ocr.env is never read for a Stable build.
  if (env.BILLIE_OCR_ENABLED === "1" && env.BILLIE_OCR_STABLE_AUTHORIZED !== "1") problems.push("on-device OCR is not authorized for Stable (BILLIE_OCR_ENABLED=1 without BILLIE_OCR_STABLE_AUTHORIZED=1)");
  if (env.BILLIE_ALLOW_LOCAL_SERVERS) problems.push("BILLIE_ALLOW_LOCAL_SERVERS was removed; build the Dev app (BILLIE_VARIANT=dev) for local servers");
  for (const [name, origin] of Object.entries(origins)) {
    const url = new URL(origin);
    if (url.protocol !== "https:") problems.push(`${name} → ${origin} is not https`);
    else if (developmentHost(url.hostname)) problems.push(`${name} → ${origin} is a development or private host`);
  }
  if (problems.length) throw new Error(`Refusing to build BillieWeather Stable:\n  ${problems.join("\n  ")}`);
}

export function cspWithOrigin(csp, ...origins) {
  const unique = [...new Set(origins)];
  return csp.replace(/connect-src ([^;]+)/, (_match, sources) => `connect-src ${[sources.trim(), ...unique].join(" ")}`);
}

/** The build number of a commit (CFBundleVersion): counts up with every commit, the same for everyone. */
export function buildNumber(count) {
  if (!/^[1-9][0-9]{0,8}$/.test(String(count))) throw new Error("No build number: not a git checkout with history");
  return String(count);
}
export const commitCount = (cwd) => buildNumber(spawnSync("git", ["rev-list", "--count", "HEAD"], { cwd, encoding: "utf8" }).stdout?.trim());
function sourceRevision(cwd) {
  const commit = spawnSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" });
  const status = spawnSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" });
  if (commit.status !== 0 || status.status !== 0) return "unrecorded";
  return commit.stdout.trim() + (status.stdout.trim() ? "-dirty" : "");
}
/** Release builds carry the commit's build number; `dev` keeps the version. */
export const bundleVersion = (number) => ({ macOS: { bundleVersion: number } });

/**
 * `dev`, and a `build` with BILLIE_VARIANT=dev (the installed "BillieWeather Dev.app"), never share the
 * shipped app's identity, and with it the real ledgers, keychain entry, WebView storage and sign-in.
 */
export function developmentIdentity(command, variant) {
  if (command !== "dev" && variant !== "dev") return {};
  return { identifier: "com.billieweather.client.dev", productName: "BillieWeather Dev", plugins: { "deep-link": { desktop: { schemes: ["billieweather-dev"] }, mobile: [{ scheme: ["billieweather-dev"], appLink: false }] } } };
}

/**
 * Developer-only AI Connections (docs/architecture/ai-architecture-v2.md §4): the Dev app gets Cargo feature
 * `developer-ai` and VITE_BILLIE_DEVELOPER_AI=1; Stable never does, and an inherited flag is overwritten.
 */
export function developerAi(variant) {
  return variant === "dev"
    ? { args: ["--features", "developer-ai"], env: { VITE_BILLIE_DEVELOPER_AI: "1" } }
    : { args: [], env: { VITE_BILLIE_DEVELOPER_AI: "" } };
}

/** A Stable run must not switch the feature on by hand (`--features developer-ai`, `-f developer-ai`). */
export function assertNoDeveloperAi(variant, args) {
  if (variant === "dev") return;
  const named = args.some((arg, i) => /developer-ai/.test(arg) && (i > 0 && ["--features", "-f"].includes(args[i - 1]) || /^(--features=|-f)/.test(arg)));
  if (named || args.includes("--all-features")) throw new Error("Refusing to build BillieWeather Stable with the developer-ai feature (Dev app only).");
}

/**
 * A build needs the PP-OCR ONNX models only when OCR is on and the engine list names onnx ("all" included).
 * The default list (src/services/ocrFeature.ts DEFAULT_OCR_ENGINES) leaves onnx out, so an unset list needs none.
 */
export function ocrModelsNeeded(env = {}) {
  if (env.BILLIE_OCR_ENABLED !== "1") return false;
  const engines = (env.BILLIE_OCR_ENGINES ?? "").split(",").map((part) => part.trim().toLowerCase());
  return engines.includes("onnx") || engines.includes("all");
}

/** Fetches and verifies the models against models.lock.json; a build that needs them fails without them. */
export function ensureOcrModels(env, run = spawnSync) {
  if (!ocrModelsNeeded(env)) return;
  const script = join(root, "src/services/ocr/onnx/models/fetch-models.mjs");
  const result = run(process.execPath, [script], { cwd: root, stdio: "inherit", env });
  if (result.status !== 0) throw new Error("Refusing to build with the onnx OCR engine: its models are missing or fail verification (fetch-models.mjs).");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const origin = apiOrigin(process.env.BILLIE_API_URL);
  const identity = identityOrigin(process.env.BILLIE_IDENTITY_URL);
  let variant;
  try {
    variant = buildVariant(process.env.BILLIE_VARIANT, process.argv[2]);
    const origins = { BILLIE_API_URL: origin, BILLIE_IDENTITY_URL: identity };
    assertVariantOrigins(variant, origins);
    assertReleaseOrigins(process.argv[2], origins, variant === "dev");
    assertStableBuild(variant, process.argv[2], origins, process.env);
    assertNoDeveloperAi(variant, process.argv.slice(3));
    if (["build", "dev"].includes(process.argv[2])) ensureOcrModels(process.env);
  } catch (error) {
    console.error(`\n${error.message}\n`);
    process.exit(1);
  }
  console.log(`BillieWeather${variant === "dev" ? " Dev" : ""} servers for this ${process.argv[2] ?? "run"}: API ${origin}, identity ${identity}`);
  const base = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
  const revision = process.env.BILLIE_SOURCE_REVISION ?? sourceRevision(root);
  const overridePath = join(root, "src-tauri/tauri.api.conf.json");
  // Stable enables only the default capability; dev-local.json (opening http://localhost:3000 pages) is Dev-only.
  // The release binary embeds its configuration; null removes devUrl (JSON merge patch), so a Stable bundle holds
  // no localhost address at all.
  const capabilities = variant === "stable" ? { capabilities: ["default"] } : {};
  const stableBuild = variant === "stable" && process.argv[2] === "build" ? { build: { devUrl: null } } : {};
  writeFileSync(overridePath, JSON.stringify({ ...developmentIdentity(process.argv[2], variant), ...stableBuild, ...(process.argv[2] === "build" ? { bundle: bundleVersion(commitCount(root)) } : {}), app: { ...(developmentIdentity(process.argv[2], variant).identifier ? { windows: base.app.windows.map((window) => ({ ...window, title: "BillieWeather Dev" })) } : {}), security: { ...capabilities, csp: cspWithOrigin(base.app.security.csp, origin, identity) } } }, null, 2) + "\n");
  const developer = developerAi(variant);
  // The CLI's own entry point under this Node: `npx` is npx.cmd on Windows, which spawnSync cannot start without a shell.
  const tauriCli = join(root, "node_modules/@tauri-apps/cli/tauri.js");
  const result = spawnSync(process.execPath, [tauriCli, ...process.argv.slice(2), ...developer.args, "--config", overridePath], {
    cwd: root,
    stdio: "inherit",
    // OCR stays off unless BILLIE_OCR_ENABLED=1. Workflow and engine lists (comma lists, "all" or "none";
    // see docs/architecture/ocr/OCR_ARCHITECTURE.md §4) are passed only when set, so the defaults apply otherwise.
    env: { ...process.env, ...developer.env, VITE_BILLIE_OCR_ENABLED: process.env.BILLIE_OCR_ENABLED ?? "0",
      ...(process.env.BILLIE_OCR_WORKFLOWS ? { VITE_BILLIE_OCR_WORKFLOWS: process.env.BILLIE_OCR_WORKFLOWS } : {}),
      ...(process.env.BILLIE_OCR_ENGINES ? { VITE_BILLIE_OCR_ENGINES: process.env.BILLIE_OCR_ENGINES } : {}),
      BILLIE_SOURCE_REVISION: revision, BILLIE_BUILD_NUMBER: process.argv[2] === "build" ? String(commitCount(root)) : "", VITE_BILLIE_API_URL: origin, VITE_BILLIE_IDENTITY_URL: identity },
  });
  process.exit(result.status ?? 1);
}
