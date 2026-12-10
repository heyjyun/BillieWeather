// Local-first guarantees, checked statically so they cannot quietly regress:
// financial code never touches the network, nothing is logged, no cloud credentials,
// and the WebView CSP allows only the BillieWeather account server.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");
const SOURCES = [join(ROOT, "src"), join(ROOT, "../../packages/finance-core/src"), join(ROOT, "../../packages/reporting/src"), join(ROOT, "../../packages/shared-types/src")];
const RUST = join(ROOT, "src-tauri/src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx|rs)$/.test(name) ? [path] : [];
  });
}
const all = [...SOURCES, RUST].flatMap(files);

describe("data isolation", () => {
  it("found the source files", () => expect(all.length).toBeGreaterThan(10));

  // The reviewed exceptions below may use the network, all only with the BillieWeather server:
  // account.ts (sign-in and preferences, no financial code) and webSync.ts (read-only
  // download of the person's website data: GET only, never a request body).
  const ACCOUNT = join(ROOT, "src/services/account.ts");
  const WEB_SYNC = join(ROOT, "src/services/webSync.ts");
  // cloudData.ts: what is in the cloud (counts, size, statement list) and deleting one statement at a time.
  const CLOUD = join(ROOT, "src/services/cloudData.ts");
  // cloudManage.ts: rename the cloud database, or delete it after the typed confirmation (no statements).
  // cloudUpload.ts: the only code that sends statements, one per request, when the person starts a transfer to the cloud.
  const MANAGE = join(ROOT, "src/services/cloudManage.ts");
  const UPLOAD = join(ROOT, "src/services/cloudUpload.ts");
  // cloudTransferRead.ts: reads the person's cloud book for a transfer they started on the Data page, and asks which
  // transfer contract versions the server accepts (docs/architecture/financial-transfer-contract.md). GET only, no body.
  const TRANSFER_READ = join(ROOT, "src/services/cloudTransferRead.ts");
  // localReport.ts: one-way metadata about local databases (names, sizes, counts) for the website's cards.
  const REPORT = join(ROOT, "src/services/localReport.ts");
  // aiCategorize.ts: "Categorize with AI", after the consent panel: cleaned merchant text, direction and category names only.
  const AI = join(ROOT, "src/services/aiCategorize.ts");
  // receiptUpload.ts: "Send to BillieWeather web" for one captured receipt, only when the person presses the button.
  const RECEIPT = join(ROOT, "src/services/receiptUpload.ts");
  // registration.ts: creating an account in the app, with the separate identity service (services/identity-api).
  const REGISTRATION = join(ROOT, "src/services/registration.ts");
  const MODULE_PREFS = join(ROOT, "src/services/modulePreferenceApi.ts");
  // devServerStatus.ts: development only, the browser preview asks its own dev server (same origin) which
  // migration files exist, so a stale server is reported instead of used. GET, no body, imports nothing.
  const DEV_STATUS = join(ROOT, "src/services/devServerStatus.ts");
  const AI_STATUS = join(ROOT, "src/services/aiStatus.ts");
  const AI_CONVERSATION = join(ROOT, "src/services/aiConversation.ts");
  // about.ts: About BillieWeather asks which release and API contract the server runs. GET, no body, no data.
  const ABOUT = join(ROOT, "src/services/about.ts");
  // commandApi.ts: Billie Command interpretation (POST /api/client/v1/commands/interpret), used only for a command
  // the device cannot read itself, while signed in and online. Sends the typed text, the language and the person's
  // own account/category names as prompt context; never transactions, amounts on record or balances. Nothing runs
  // on the server: the returned plan is executed (or asked about) on the device.
  const COMMAND_API = join(ROOT, "src/services/commandApi.ts");
  // tax/api.ts: the native Tax pages (docs/architecture/tax-department.md). Only the person's own Tax API: GET the
  // snapshot; PATCH facts they typed or chose, PATCH the tax treatment they picked for transaction ids, POST/DELETE a
  // what-if; POST Billie questions with the explicit per-question AI consent flag, and the proposal items they kept.
  // Never the device ledger, statements or balances.
  const TAX_API = join(ROOT, "src/services/tax/api.ts");
  const MARKET_DATA = join(ROOT, "src/services/marketDataApi.ts");
  const SETTLEMENTS = join(ROOT, "src/services/cloudSettlements.ts");
  const RECURRING_MATCHES = join(ROOT, "src/services/cloudRecurringMatches.ts");
  const TAG_RULES = join(ROOT, "src/services/cloudTagRules.ts");
  const CLASSIFICATION = join(ROOT, "src/services/cloudAccountClassification.ts");
  const LOAN_ALLOCATIONS = join(ROOT, "src/services/cloudLoanAllocations.ts");
  // ocr/onnx/worker.ts: the on-device PP-OCR Worker reads the app's OWN bundled model files (ocr/onnx/, same
  // origin; the engine refuses any other asset origin). GET only, no credentials, no redirects, no document data.
  const OCR_ONNX_WORKER = join(ROOT, "src/services/ocr/onnx/worker.ts");
  const INSIGHTS_API = join(ROOT, "src/insights/api.ts");
  // receivables/writeApi.ts: Receivables Intelligence 2.0 write actions (docs/architecture/receivables-risk.md),
  // only the person's own api/client/v1/finance/receivable_* endpoints. Every call is one explicitly
  // confirmed, internal record-keeping action — a payment actually received, a bank-transaction match
  // decision, a payment promise or its miss, an internal collection hold or its release, or prediction
  // feedback tied to the exact snapshot id shown — never automatic, and never a communication to the
  // customer. Kept separate from webSync.ts, which stays GET-only.
  const RECEIVABLES_WRITE_API = join(ROOT, "src/components/receivables/writeApi.ts");
  // reports/sync.ts: Reports 2.0 desktop cloud sync (docs/architecture/reports-2.md §Persistence and sync;
  // api/client/v1/reports/sync). Only saved report definitions/personal templates (presentation settings,
  // never financial records); snapshots and export history stay on the device. Best-effort and
  // fire-and-forget from localBackend.ts, so a signed-out device or a network failure never blocks Reports.
  const REPORTS_SYNC = join(ROOT, "src/reports/sync.ts");
  // insightSuggestion.ts: AI Insight 2.0 §7, GET api/client/v1/insights/suggestion only. Returns one
  // already-computed, already-localized placeholder question (Finance::InsightSuggestion); the
  // request body carries nothing but the bearer token, and the response is plain text, never a raw
  // financial record.
  const INSIGHT_SUGGESTION = join(ROOT, "src/services/insightSuggestion.ts");
  // billieCredits.ts: the signed-in owner's own Billie Credits wallet (docs/architecture/billie-credits-api.md).
  // Read-only GET of api/client/v1/credits/*, bearer token only; rewards/claims are issued and reviewed
  // server-side, never written from here.
  const BILLIE_CREDITS = join(ROOT, "src/services/billieCredits.ts");
  const NETWORK_FILES = [LOAN_ALLOCATIONS, CLASSIFICATION, TAG_RULES, RECURRING_MATCHES, SETTLEMENTS, MARKET_DATA, ABOUT, ACCOUNT, WEB_SYNC, TRANSFER_READ, CLOUD, MANAGE, UPLOAD, REPORT, AI, AI_STATUS, AI_CONVERSATION, RECEIPT, REGISTRATION, MODULE_PREFS, DEV_STATUS, COMMAND_API, TAX_API, OCR_ONNX_WORKER, INSIGHTS_API, RECEIVABLES_WRITE_API, REPORTS_SYNC, INSIGHT_SUGGESTION, BILLIE_CREDITS, join(ROOT, "src/services/assistantPreferences.ts")];

  // Developer AI: BillieWeather Mac Dev App only (docs/architecture/ai-architecture-v2.md §2–§4). These
  // native modules talk to ChatGPT, local model servers and the developer's own cloud API endpoints,
  // with credentials in the macOS Keychain. Every file below the gate files is compiled only with the
  // Cargo feature `developer-ai` on macOS (asserted below), which scripts/tauri.mjs enables for the Dev
  // app only, and the commands also refuse unless the bundle is the Dev identifier. The WebView modules
  // only invoke those commands and are loaded through dynamic imports behind DEVELOPER_AI (asserted
  // below), so public bundles contain none of it. Financial and ledger code is never exempt.
  const DEVELOPER_AI_NATIVE_DIRS = ["chatgpt", "cloud_api", "local_ai"].map((dir) => join(RUST, dir) + "/");
  const DEVELOPER_AI_NATIVE_GATES = [join(RUST, "chatgpt/mod.rs"), join(RUST, "cloud_api.rs"), join(RUST, "local_ai.rs")];
  const DEVELOPER_AI_CLIENT = ["contract", "chatgpt", "local", "cloud", "registry"].map((name) => join(ROOT, `src/services/ai/${name}.ts`));
  const isDeveloperAiNative = (file: string) => !DEVELOPER_AI_NATIVE_GATES.includes(file) && DEVELOPER_AI_NATIVE_DIRS.some((dir) => file.startsWith(dir));
  // ai_privacy.rs is the developer-AI prompt filter: it names credential words (api key, password) in order
  // to refuse them. It has no network code and is declared in lib.rs behind the same cfg (asserted below).
  const AI_PRIVACY = join(RUST, "ai_privacy.rs");
  const isDeveloperAi = (file: string) => isDeveloperAiNative(file) || DEVELOPER_AI_NATIVE_GATES.includes(file) || DEVELOPER_AI_CLIENT.includes(file) || file === AI_PRIVACY || file === join(RUST, "baie_keychain.rs");

  it("the developer-AI prompt filter is compiled only with the developer-ai feature and has no network code", () => {
    const lib = readFileSync(join(RUST, "lib.rs"), "utf8").split("\n").map((line) => line.trim());
    const at = lib.indexOf("pub(crate) mod ai_privacy;");
    expect(at).toBeGreaterThan(0);
    expect(lib.slice(0, at).reverse().find((line) => line.startsWith("#[cfg"))).toBe('#[cfg(all(feature = "developer-ai", target_os = "macos"))]');
    expect(readFileSync(AI_PRIVACY, "utf8")).not.toMatch(/reqwest|TcpStream|tokio::net|std::net|fetch\(/);
  });

  it("developer AI native modules compile only with the developer-ai feature on macOS", () => {
    const gated = /^#\[cfg\(all\((test, )?feature = "developer-ai", target_os = "macos"\)\)\]$/;
    const modules = all.filter(isDeveloperAiNative);
    expect(modules.length).toBeGreaterThan(3);
    for (const file of modules) {
      const relative = file.slice(RUST.length + 1);
      const [dir, name] = relative.split("/");
      const gate = readFileSync(join(RUST, dir === "chatgpt" ? "chatgpt/mod.rs" : `${dir}.rs`), "utf8").split("\n").map((line) => line.trim());
      const at = dir === "chatgpt" ? gate.findIndex((line) => line === `mod ${name.replace(/\.rs$/, "")};`) : gate.findIndex((line) => line === `#[path = "${relative}"]`);
      expect(at, `${relative} is declared in its gate file`).toBeGreaterThan(0);
      const cfg = gate.slice(0, at).reverse().find((line) => line.startsWith("#[cfg"));
      expect(cfg, `${relative} is behind #[cfg(all(feature = "developer-ai", target_os = "macos"))]`).toMatch(gated);
      expect(gate[at - 1].startsWith("#[cfg") || gate[at - 1].startsWith("#[path") || gate[at - 2]?.startsWith("#[cfg"), relative).toBe(true);
    }
    // Without the feature the gate files compile to refusals only: no network code in them.
    for (const gate of DEVELOPER_AI_NATIVE_GATES) expect(readFileSync(gate, "utf8"), gate).not.toMatch(/reqwest|https?:\/\/(?!127\.0\.0\.1|localhost)/);
  });

  it("the native BAIE vault is gated at compilation and command registration and exposes only presence", () => {
    const lib = readFileSync(join(RUST, "lib.rs"), "utf8");
    for (const target of ["mod baie_keychain;", ...["save", "remove", "status"].map(action => `baie_keychain::baie_layer_keychain_${action},`)]) {
      expect(lib.split(target)[0].trimEnd().endsWith('#[cfg(all(feature = "developer-ai", target_os = "macos"))]')).toBe(true);
    }
    const vault = readFileSync(join(RUST, "baie_keychain.rs"), "utf8");
    expect(vault).toContain("gate(identifier)?;");
    expect(vault).toContain("developer_switch::enabled()");
    expect(vault).not.toMatch(/reqwest|https?:\/\//);
  });

  it("developer AI modules are reached only through dynamic imports behind DEVELOPER_AI", () => {
    // contract.ts (types, the build flag and command names; unused exports are dropped) and devSwitch.ts
    // (a constant false outside the Dev app) may be imported statically. AiConnections.tsx and aiDev.ts
    // are Dev-only themselves. Everything else under services/ai and components/ai is Dev-only.
    const DEV_ONLY = [join(ROOT, "src/services/ai/"), join(ROOT, "src/components/ai/"), join(ROOT, "src/pages/AiConnections.tsx"), join(ROOT, "src/i18n/aiDev.ts")];
    const devOnly = (file: string) => DEV_ONLY.some((path) => file.startsWith(path));
    const STATIC_OK = /services\/ai\/contract"|components\/ai\/devSwitch"/;
    const staticImporters = all.filter((file) => !devOnly(file)).filter((file) =>
      (readFileSync(file, "utf8").match(/^import [^;]*from "[^"]*(services\/ai\/|components\/ai\/|i18n\/aiDev|pages\/AiConnections)[^"]*";$/gm) ?? []).some((line) => !STATIC_OK.test(line)));
    expect(staticImporters).toEqual([]);
    const dynamic = all.filter((file) => !devOnly(file)).flatMap((file) =>
      (readFileSync(file, "utf8").match(/^.*import\("[^"]*(components\/ai\/|pages\/AiConnections|services\/ai\/(?!contract))[^"]*"\).*$/gm) ?? []).map((line) => [file, line] as const));
    expect(dynamic.length).toBeGreaterThan(0);
    for (const [file, line] of dynamic) expect(line, file).toMatch(/DEVELOPER_AI \? lazy\(\(\) => import\(/);
  });

  it("AI status talks only to the configured account server and can never attach financial data", () => {
    const source = readFileSync(AI_STATUS, "utf8");
    expect(source.match(/^import .*$/gm)).toEqual(['import { API_ORIGIN } from "./account";']);
    // Reading the status, and the only account settings the app may change there: the AI response language
    // (Settings Center) and Ask Billie's financial-data permission (a decision, never data). There is no AI
    // Connections switch (ai-architecture-v2.md §4). Nothing else is sent.
    expect(source.match(/fetcher\(.*$/gm)).toEqual(['fetcher(`${API_ORIGIN}/api/client/v1/ai`, {', 'fetcher(`${API_ORIGIN}/api/client/v1/ai/language`, {',
      'fetcher(`${API_ORIGIN}/api/client/v1/ai/ask_billie_permission`, {']);
    expect([...source.matchAll(/method:\s*"(\w+)"/g)].map((match) => match[1])).toEqual(["GET", "PATCH", "PATCH"]);
    expect(source.match(/body: .*$/gm)).toEqual(["body: JSON.stringify({ response_locale: locale }), ...REQUEST,", "body: JSON.stringify({ state }), ...REQUEST,"]);
    expect(source).toContain('credentials: "omit", redirect: "error", cache: "no-store"');
    expect(source).not.toMatch(/https?:\/\/|\blocalStorage\b|\bsessionStorage\b|\bFinanceStore\b/);
  });

  it("only the consented question and conversation can be sent to the website ledger", () => {
    const source = readFileSync(AI_CONVERSATION, "utf8");
    expect(source.match(/^import .*$/gm)).toEqual(['import { API_ORIGIN } from "./account";']);
    expect(source.match(/fetch\(.*$/gm)).toEqual(['fetch(`${API_ORIGIN}/api/client/v1/ai/ask`, {']);
    expect(source).toContain('method: "POST", credentials: "omit", redirect: "error"');
    // Only role and text, plus the server's own signature on a general-mode answer (turn_token), are sent.
    expect(source).toContain("consent: true, route_key: routeKey, messages: messages.slice(-12).map(({role, content, turnToken}) => (turnToken ? {role, content, turn_token: turnToken} : {role, content}))");
    expect(source).not.toMatch(/FinanceStore|localStorage|sessionStorage|useFinance|statement_id|account_id/);
    // src/recurring/localBackend.ts: the desktop Recurring & Bills page's "Ask Billie" box (shared with
    // the website's RecurringAssistant). Same gate as AskBilliePanel.tsx's Conversation: nothing is sent
    // until status.askBillie.permission === "allowed", the same one-time consent decision.
    const callers = all.filter(file => file !== AI_CONVERSATION && /\baskWebsiteLedger\b/.test(readFileSync(file, "utf8")));
    expect(callers).toEqual([join(ROOT, "src/components/AskBilliePanel.tsx"), join(ROOT, "src/recurring/localBackend.ts")]);
  });

  it("the dev-server check stays local and read-only: one same-origin GET, development only, no body, no imports", () => {
    const source = readFileSync(DEV_STATUS, "utf8");
    expect(source.match(/^import .*$/gm) ?? []).toEqual([]);
    expect(source.match(/\bfetch\s*\(/g)?.length).toBe(1);
    expect(source).toMatch(/fetch\("\/__billie\/dev-status", \{ method: "GET", cache: "no-store", credentials: "omit" \}\)/);
    expect(source).toMatch(/if \(!import\.meta\.env\.DEV\) return null;/);
    expect(source).not.toMatch(/\bbody\s*:|https?:\/\/|API_ORIGIN/);
  });

  it.each([
    ["fetch(", /\bfetch\s*\(/],
    ["XMLHttpRequest", /XMLHttpRequest/],
    ["WebSocket", /\bWebSocket\b/],
    ["sendBeacon", /sendBeacon/],
    ["EventSource", /\bEventSource\b/],
    ["tauri http plugin", /plugin-http|tauri_plugin_http|reqwest/],
  ])("no network API outside the reviewed services: %s", (_name, pattern) => {
    expect(all.filter((file) => !NETWORK_FILES.includes(file) && !isDeveloperAiNative(file) && pattern.test(readFileSync(file, "utf8")))).toEqual([]);
  });

  it("the PP-OCR Worker only reads the app's own OCR assets: one GET, no credentials, no redirects, no URL of its own", async () => {
    const worker = readFileSync(OCR_ONNX_WORKER, "utf8");
    expect(worker.match(/fetch\(/g)?.length).toBe(1);
    expect(worker).toMatch(/fetch\(url, \{ credentials: "omit", redirect: "error" \}\)/);
    expect(worker).not.toMatch(/https?:\/\/|\bbody\s*:|method\s*:/);
    for (const file of ["onnxEngine.ts", "workerCore.ts", "ortRuntime.ts", "pipeline.ts", "assetNames.ts"]) {
      expect(readFileSync(join(ROOT, "src/services/ocr/onnx", file), "utf8")).not.toMatch(/https?:\/\//);
    }
    const { ppocrV6SmallEngineV2 } = await import("../src/services/ocr/onnx/onnxEngine");
    for (const assetBase of ["https://cdn.example.com/", "//cdn.example.com/"]) expect(() => ppocrV6SmallEngineV2({ assetBase })).toThrow(/local path/);
  });

  it.each([WEB_SYNC, TRANSFER_READ])("the website download can only read: GET requests, no body, finance endpoints only (%s)", (file) => {
    const source = readFileSync(file, "utf8");
    expect([...source.matchAll(/method:\s*"(\w+)"/g)].map((match) => match[1])).toEqual(["GET"]);
    expect(source).not.toMatch(/\bbody\s*:/);
    expect(source.replace(/sql: ["`]DELETE FROM/g, "")).not.toMatch(/\b(POST|PATCH|PUT|DELETE)\b/);
    expect(source).toMatch(/const FINANCE = `\$\{API_ORIGIN\}\/api\/client\/v1\/finance`/);
    expect(source.match(/fetch\(/g)?.length).toBe(1);
  });

  it.each([
    [SETTLEMENTS, "api/client/v1/finance/settlements"],
    [RECURRING_MATCHES, "api/client/v1/finance/recurring-matches"],
  ])("only the signed-in review service can send actions to its own endpoint: %s", (file, endpoint) => {
    const source = readFileSync(file, "utf8");
    expect(source.match(/^import .*$/gm)).toEqual(['import { API_ORIGIN } from "./account";']);
    expect(source.match(/\bfetch\s*\(/g)).toHaveLength(1);
    expect(source.match(/api\/client\/v1\/[a-z/_-]+/g)).toEqual([endpoint]);
    expect(source).not.toMatch(/localStorage|sessionStorage|FinanceStore|https?:\/\//);
  });

  it("submits only confirmed allocations for an owner-reviewed cloud loan event", () => {
    const source = readFileSync(LOAN_ALLOCATIONS, "utf8").replace(/\s/g, "").replace(/,}/g, "}");
    expect(source.match(/fetch\(endpoint,/g)).toHaveLength(2);
    expect(source).toContain('API_ORIGIN+"/api/client/v1/finance/loan-allocations"');
    expect(source).toContain('body:JSON.stringify({event_id,revision,client_key,interest,fees,escrow,confirmed})');
    expect(source.match(/credentials:"omit",cache:"no-store",redirect:"error"/g)).toHaveLength(2);
    expect(source).not.toMatch(/FinanceStore|localStorage|sessionStorage|ledger/);
  });

  it("shared account classification sends only explicit labels, row revisions and relationships", () => {
    const source = readFileSync(CLASSIFICATION, "utf8");
    expect(source.match(/fetch\(/g)).toHaveLength(1);
    expect(source).toContain('API_ORIGIN + "/api/client/v1/" + kind + suffix');
    expect(source).toContain('["account_categories", "account_tags", "user_institutions"]');
    expect(source).toContain('credentials: "omit", cache: "no-store", redirect: "error"');
    expect(source).not.toMatch(/FinanceStore|localStorage|sessionStorage|ledger|account_id|statement_id|holding|amountCents/);
  });

  it("website tag rule writes use only the explicit rule fields and the signed-in server", () => {
    const source = readFileSync(TAG_RULES, "utf8");
    expect(source.match(/fetch\(/g)).toHaveLength(1);
    expect(source).toContain('API_ORIGIN + "/api/client/v1/finance/tag-rules"');
    expect(source).toMatch(/credentials: "omit",\s*cache: "no-store",\s*redirect: "error"/);
    expect(source.replace(/\s/g, "")).toContain("tag_rule:{tag_id,merchant_key,category,bank_account_id,project_id,active}");
    expect(source).not.toMatch(/FinanceStore|localStorage|sessionStorage|amountCents|statement_id/);
  });

  it("market data only reads the first-party price endpoint", () => {
    const source = readFileSync(MARKET_DATA, "utf8");
    expect(source.match(/fetch\(.*$/gm)).toEqual(["fetch(`${MARKET_DATA}/prices?${params.toString()}`, {"]);
    expect(source).toContain("`${API_ORIGIN}/api/client/v1/market_data`");
    expect(source.match(/params\.append\(.*$/gm)).toEqual(['params.append("asset_ids[]", id);']);
    expect(source.match(/method: "\w+"/g)).toEqual(['method: "GET"']);
    expect(source).not.toMatch(/\bbody\s*:|FinanceStore|localStorage|sessionStorage/);
  });

  it("About BillieWeather only reads the server's release: one GET, no body, one endpoint", () => {
    const source = readFileSync(ABOUT, "utf8");
    expect(source.match(/fetch\(/g)?.length).toBe(1);
    expect(source).not.toMatch(/\bbody\s*:|\bmethod\s*:/);
    expect([...new Set([...source.matchAll(/api\/client\/v1\/[a-z_/]+/g)].map((match) => match[0]))]).toEqual(["api/client/v1/about"]);
  });

  it("the authentication deadline depends only on static interaction tokens", () => {
    const source = readFileSync(join(ROOT, "src/services/deadline.ts"), "utf8");
    expect(source.match(/^import .*$/gm)).toEqual(['import contract from "../../../../packages/design-tokens/src/interaction.json";']);
    expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|\bfetch\s*\(|@billie\//);
  });

  it("the account service can only import the data-independent deadline helper", () => {
    const source = readFileSync(ACCOUNT, "utf8");
    expect(source.match(/^import .*$/gm) ?? []).toEqual(['import { DeadlineExceeded, withDeadline } from "./deadline";']);
    expect(source).not.toMatch(/@billie\/|\bFinanceStore\b|\bTransaction\b|\bStatement\b|amountCents|merchantKey/);
    // Only the account and sign-out endpoints are ever called.
    expect([...source.matchAll(/request<[^>]*>\("([^"]+)"/g)].map((match) => match[1]).sort()).toEqual(["/account", "/account", "/session", "/session", "/session/google", "/session/revocations", "/sessions"]);
  });

  it("visibility sync has one account-scoped endpoint and never reads financial data", () => {
    const source = readFileSync(MODULE_PREFS, "utf8");
    expect(source.match(/^import .*$/gm)).toEqual([
      'import { AccountError, API_ORIGIN, networkFailure } from "./account";',
      'import type { ModuleMutation, ModuleSnapshot, MutationResult } from "./moduleSync";',
    ]);
    expect(source).toContain('API_ORIGIN + "/api/client/v1/module_preferences"');
    expect([...source.matchAll(/request<[^>]*>\("(\w+)"/g)].map((match) => match[1])).toEqual(["GET", "PUT"]);
    expect(source).not.toMatch(/FinanceStore|Transaction|Statement|amountCents|merchantKey|\/finance\//);
  });

  it("the cloud-data service sends no request body, sees no financial code, and deletes only one statement", () => {
    const source = readFileSync(CLOUD, "utf8");
    expect(source.match(/^import .*$/gm)).toEqual(['import { API_ORIGIN, AccountError } from "./account";']);
    expect(source).not.toMatch(/@billie\/|\bFinanceStore\b|amountCents|merchantKey/);
    expect(source).not.toMatch(/\bbody\s*:|JSON\.stringify/);
    expect(source).toMatch(/const FINANCE = `\$\{API_ORIGIN\}\/api\/client\/v1\/finance`/);
    // The only DELETE targets a single statement id.
    expect([...source.matchAll(/call\((`[^`]*`|"[^"]*"),\s*"DELETE"/g)].map((match) => match[1])).toEqual(["`/statements/${Math.trunc(id)}`"]);
  });

  it("the cloud-management service sends no financial data: it renames the database and deletes it with the confirm flag", () => {
    const source = readFileSync(MANAGE, "utf8");
    expect(source.match(/^import .*$/gm)).toEqual(['import { API_ORIGIN, AccountError } from "./account";']);
    expect(source).not.toMatch(/@billie\/|\bFinanceStore\b|amountCents|merchantKey|\bStatement\b/);
    expect([...source.matchAll(/call\((`[^`]*`|"[^"]*"),\s*"(\w+)"/g)].map((match) => `${match[2]} ${match[1]}`)).toEqual(['PATCH ""', 'DELETE "?confirm=delete"']);
    expect(source).toMatch(/const FINANCE = `\$\{API_ORIGIN\}\/api\/client\/v1\/finance`/);
  });

  it("only the upload service sends statements: POST, one statement per request, to the statements endpoint", () => {
    const source = readFileSync(UPLOAD, "utf8");
    expect([...source.matchAll(/method:\s*"(\w+)"/g)].map((match) => match[1])).toEqual(["POST"]);
    expect(source).toMatch(/const ENDPOINT = `\$\{API_ORIGIN\}\/api\/client\/v1\/finance\/statements`/);
    expect(source.match(/fetch\(/g)?.length).toBe(1);
    // Nothing else may call the upload.
    const callers = all.filter((file) => file !== UPLOAD && /\buploadStatement\b/.test(readFileSync(file, "utf8")));
    expect(callers).toEqual([join(ROOT, "src/services/transfer.ts")]);
  });

  it("the metadata report sends only the allowlisted fields and can never carry financial content", () => {
    const source = readFileSync(REPORT, "utf8");
    expect(source.match(/^import .*$/gm)).toEqual(['import { API_ORIGIN, AccountError } from "./account";']);
    expect(source).not.toMatch(/@billie\/|\bFinanceStore\b|amountCents|merchantKey|description|filename|sha256|\bTransaction\b|\bStatement\b/);
    expect(source).toMatch(/const DEVICES = `\$\{API_ORIGIN\}\/api\/client\/v1\/devices`/);
    expect([...source.matchAll(/call\("(\w+)"/g)].map((match) => match[1])).toEqual(["PUT", "DELETE", "DELETE"]);
    const fields = /REPORT_FIELDS = \[([^\]]+)\]/.exec(source)![1].match(/"(\w+)"/g)!.map((f) => f.replace(/"/g, ""));
    expect(fields).toEqual(["name", "device_name", "platform", "size_bytes", "statement_count", "transaction_count", "rule_count", "period_start", "period_end", "modified_at", "opened_at", "synced_at", "sequence"]);
    // The settings and queue code only ever reaches the network through this file.
    expect(readFileSync(join(ROOT, "src/services/reporting.ts"), "utf8")).not.toMatch(/\bfetch\s*\(/);
  });

  it("AI categorization sends only cleaned merchant text, direction and category names, to the BillieWeather server", () => {
    const source = readFileSync(AI, "utf8");
    expect(source.match(/^import .*$/gm)).toEqual(['import { API_ORIGIN, AccountError } from "./account";']);
    expect(source).not.toMatch(/@billie\/|\bFinanceStore\b|amountCents|bookedOn|filename|sha256|merchantKey|\bStatement\b/);
    expect(source).toMatch(/const ENDPOINT = `\$\{API_ORIGIN\}\/api\/client\/v1\/finance\/categorize`/);
    expect([...source.matchAll(/method:\s*"(\w+)"/g)].map((match) => match[1])).toEqual(["POST"]);
    expect(source.match(/fetch\(/g)?.length).toBe(1);
    expect(source).toContain('redirect: "error"');
    expect(source).toContain('referrerPolicy: "no-referrer"');
    // The request body, field by field.
    const body = /body: JSON\.stringify\(\{([\s\S]*?)\}\),\n\s*credentials/.exec(source)![1];
    expect([...body.matchAll(/(\w+):/g)].map((match) => match[1])).toEqual(["consent", "categories", "items", "key", "description", "direction"]);
    expect(body).toMatch(/description: item\.text/);
    // Only the "Categorize with AI" panel (shown on the Categories page and in AI Assistant) and the "Organize
    // with AI" panel call it, with text already cleaned on the device (aiGroups/cleanForAi: no digits, no email
    // addresses), and only after the person chose the AI option.
    const callers = all.filter((file) => file !== AI && /\brequestAiCategories\b/.test(readFileSync(file, "utf8"))).sort();
    expect(callers).toEqual([join(ROOT, "src/services/ai/featureTasks.ts"), join(ROOT, "src/services/featureClassification.ts")]);
    const callersOfGateway = all.filter(file => file !== join(ROOT, "src/services/featureClassification.ts") && /\brunClassification\b/.test(readFileSync(file, "utf8"))).sort();
    expect(callersOfGateway).toEqual(["AiCategorizePanel", "OrganizePanel", "ReceiptSuggestion"].map(name => join(ROOT, `src/components/${name}.tsx`)));
    expect(readFileSync(join(ROOT, "src/components/ReceiptSuggestion.tsx"), "utf8")).toContain("cleanForAi(merchant)");
    expect(readFileSync(join(ROOT, "src/components/AiCategorizePanel.tsx"), "utf8")).toMatch(/store\.aiCandidates\(\)/);
    // AI Insight 2.0 §3: relocated from the (now retired) AI Insight page cards to Categories and the
    // Transactions toolbar — never a second implementation, the same AiCategorizePanel both places.
    const panelUsers = all.filter((file) => /<AiCategorizePanel\b/.test(readFileSync(file, "utf8"))).sort();
    expect(panelUsers).toEqual([join(ROOT, "src/pages/Categories.tsx"), join(ROOT, "src/pages/Transactions.tsx")]);
    expect(readFileSync(join(ROOT, "src/components/OrganizePanel.tsx"), "utf8")).toMatch(/cloud && token && target[\s\S]+runClassification\(owner, "classification", target, token, items, custom, signal\)/);
    expect(readFileSync(join(ROOT, "src/services/organize.ts"), "utf8")).toMatch(/aiGroups\(leftover/);
  });

  it("only the receipt screen sends a receipt: one POST to the receipts endpoint, with a fixed body, after the Send button", () => {
    const source = readFileSync(RECEIPT, "utf8");
    expect(source.match(/^import .*$/gm)).toEqual(['import { API_ORIGIN, AccountError } from "./account";']);
    expect(source).not.toMatch(/@billie\/|\bFinanceStore\b|merchantKey|\bStatement\b|sha256/);
    expect(source).toMatch(/const ENDPOINT = `\$\{API_ORIGIN\}\/api\/client\/v1\/finance\/receipts`/);
    expect([...source.matchAll(/method:\s*"(\w+)"/g)].map((match) => match[1])).toEqual(["POST"]);
    expect(source.match(/fetch\(/g)?.length).toBe(1);
    // The request body, key by key: no account, ledger or other receipts ever travel with it.
    const body = /body: JSON\.stringify\(\{([\s\S]*?)\}\),\n\s*credentials/.exec(source)![1];
    expect([...body.matchAll(/(\w+):/g)].map((match) => match[1])).toEqual(["receipt", "client_request_id", "source", "engine", "lines", "text", "confidence", "fields", "file_base64", "filename", "content_type"]);
    expect(source).toMatch(/MAX_RECEIPT_UPLOAD_BYTES = 8 \* 1024 \* 1024/);
    // Only the receipt page calls it, from the Send button's handler.
    const callers = all.filter((file) => file !== RECEIPT && /\bsendReceipt\b/.test(readFileSync(file, "utf8")));
    expect(callers).toEqual([join(ROOT, "src/pages/Receipt.tsx")]);
    const page = readFileSync(join(ROOT, "src/pages/Receipt.tsx"), "utf8");
    expect(page.match(/sendReceipt\(/g)?.length).toBe(1);
    expect(page).toMatch(/onClick=\{\(\) => void send\(\)\}/);
    // Deep links name a screen only: the adapter has no network code and reads no query data.
    const links = readFileSync(join(ROOT, "src/services/deepLink.ts"), "utf8");
    expect(links).not.toMatch(/\bfetch\s*\(|api\/client|searchParams|URLSearchParams/);
  });

  it("registration sends only identity details to the identity service and sees no financial code", () => {
    const source = readFileSync(REGISTRATION, "utf8");
    expect(source.match(/^import .*$/gm) ?? []).toEqual(['import { DeadlineExceeded, withDeadline } from "./deadline";']);
    expect(source).not.toMatch(/@billie\/|\bFinanceStore\b|\bTransaction\b|\bStatement\b|amountCents|merchantKey|sqlite|localStorage|sessionStorage/i);
    expect(source).toMatch(/const API = `\$\{IDENTITY_ORIGIN\}\/v1`/);
    expect(source.match(/fetch\(/g)?.length).toBe(1);
    expect(source).not.toMatch(/api\/client\/v1/);
    // Every endpoint it can call.
    const paths = [...source.matchAll(/call<[^(]*\(\s*(`[^`]*`|"[^"]*")/g)].map((match) => match[1]).sort();
    expect(paths).toEqual([
      '"/config"', '"/google/flows"', '"/registrations"',
      "`/google/flows/${segment(flow.id)}/assertion`", "`/google/flows/${segment(flow.id)}/cancel`", "`/google/flows/${segment(flow.id)}/code`", "`/google/flows/${segment(flow.id)}/complete`", "`/google/flows/${segment(flow.id)}/link`",
      "`/google/flows/${segment(flow.id)}/status`", "`/registrations/${segment(pending.id)}/cancel`", "`/registrations/${segment(pending.id)}/complete`",
      "`/registrations/${segment(pending.id)}/resend`", "`/registrations/${segment(pending.id)}/status`",
      "`/registrations/${segment(pending.id)}/verify-code`",
    ].sort());
    // Every key any request body may carry.
    const bodies = [...source.matchAll(/"POST",\s*\{([^}]*)\}/g)].map((match) => match[1]);
    expect(bodies.length).toBe(13);
    const keys = new Set(bodies.flatMap((body) => body.split(",").map((part) => part.split(":")[0].trim()).filter(Boolean)));
    // Google (docs/architecture/google-sign-in-binding.md): where the code returns (delivery, loopback_port,
    // return_to) and the binding check (state + code with the verifier). Never a token or a Google profile field.
    expect([...keys].sort()).toEqual(["client", "code", "code_challenge", "code_challenge_method", "code_verifier", "delivery", "email", "locale", "loopback_port", "nickname", "password", "password_confirmation", "reauth_purpose", "registration_secret", "return_to", "state", "usage_region"].sort());
    // Registration, sign-in and the explicit cloud deletion confirmation use this service.
    const callers = all.filter((file) => file !== REGISTRATION && /services\/registration"/.test(readFileSync(file, "utf8")));
    expect(callers.sort()).toEqual([
      join(ROOT, "src/hooks/useCloudGoogleConfirmation.ts"), join(ROOT, "src/pages/Data.tsx"),
      join(ROOT, "src/pages/Login.tsx"), join(ROOT, "src/pages/Register.tsx"),
    ]);
    expect(source).toMatch(/export const FINANCIAL_DELETION_PURPOSE = "financial_data_deletion"/);
    // The native callback carrier has no network code of its own.
    const GOOGLE_FLOW = join(ROOT, "src/services/googleFlow.ts");
    expect(readFileSync(GOOGLE_FLOW, "utf8")).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|api\/client\/v1|@billie\/|\bFinanceStore\b/);
    expect(all.filter((file) => /services\/googleFlow"/.test(readFileSync(file, "utf8"))).sort()).toEqual([
      join(ROOT, "src/hooks/useCloudGoogleConfirmation.ts"), join(ROOT, "src/pages/Login.tsx"), join(ROOT, "src/pages/Register.tsx"),
    ]);
    // No website sign-up detour remains.
    expect(all.filter((file) => /users\/sign_up/.test(readFileSync(file, "utf8")))).toEqual([]);
  });

  it("the app never talks to OpenAI directly (outside the Dev app's own developer AI modules)", () => {
    expect(all.filter((file) => !isDeveloperAiNative(file) && /openai\.com/i.test(readFileSync(file, "utf8")))).toEqual([]);
  });

  it("the Tax API sends only Tax requests to the person's own Tax API, never device financial data", () => {
    const source = readFileSync(TAX_API, "utf8");
    expect(source).toMatch(/const TAX = `\$\{API_ORIGIN\}\/api\/client\/v1\/tax`/);
    expect(source.match(/fetch\(.*$/gm)).toEqual(["fetch(`${TAX}${path}`, {"]);
    expect([...new Set([...source.matchAll(/api\/client\/v1\/[a-z_/]+/g)].map((match) => match[0]))]).toEqual(["api/client/v1/tax"]);
    expect(source).toContain('credentials: "omit"');
    const code = source.replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/FinanceStore|useFinance|ledger|localStorage|sessionStorage|statement|balance|https?:\/\//);
  });

  it("only the reviewed services know the server API paths", () => {
    expect(all.filter((file) => !NETWORK_FILES.includes(file) && /api\/client\/v1/.test(readFileSync(file, "utf8")))).toEqual([]);
  });

  it("no console logging or Rust print macros (financial data must stay out of logs)", () => {
    const offenders = all.filter((file) => /\bconsole\.(log|info|debug|warn|error|trace)\b|\b(println|eprintln|dbg|log::\w+)!/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("no cloud credentials or Neon/Render endpoints", () => {
    const offenders = all.filter((file) => {
      const source = readFileSync(file, "utf8");
      if (/DATABASE_URL|neon\.tech|postgres(ql)?:\/\/|sk-[A-Za-z0-9]{10,}|onrender\.com|OPENAI_[A-Z]/.test(source)) return true;
      // Developer AI may name the native `apiKey` argument and the provider id `openai_compatible`, nothing more.
      return !isDeveloperAi(file) && /OPENAI_|api[_-]?key/i.test(source);
    });
    expect(offenders).toEqual([]);
  });

  it("the base Content Security Policy allows only the local IPC bridge and the app's own bundled files", () => {
    const config = JSON.parse(readFileSync(join(ROOT, "src-tauri/tauri.conf.json"), "utf8"));
    const csp: string = config.app.security.csp;
    // 'self' is the app bundle itself: the on-device OCR worker loads its WASM core and models from it.
    expect((/connect-src ([^;]+)/.exec(csp)?.[1].trim().split(/\s+/) ?? []).sort()).toEqual(["'self'", "http://ipc.localhost", "ipc:"]);
    expect(csp).not.toMatch(/jsdelivr|unpkg|cdn|https:\/\/(?!ipc)/i);
    expect(csp).toMatch(/default-src 'self'/);
  });

  it("OCR assets are local files only and the Tesseract engine refuses to run without local paths", async () => {
    const source = readFileSync(join(ROOT, "vite.config.ts"), "utf8");
    const assets = source.slice(source.indexOf("export const OCR_ASSETS"), source.indexOf("function ocrAssets"));
    expect(assets).not.toMatch(/https?:\/\//);
    const engine = readFileSync(join(ROOT, "src/services/ocr/tesseractEngine.ts"), "utf8");
    expect(engine).toMatch(/workerBlobURL: false/);
    expect(engine).not.toMatch(/https?:\/\//);
    const { tesseractEngine } = await import("../src/services/ocr/tesseractEngine");
    expect(() => tesseractEngine({ workerPath: "", corePath: "", langPath: "", cacheMethod: "none" })).toThrow(/CDN/);
  });

  it("builds add exactly two origins — the BillieWeather server and its identity service — and only over https", async () => {
    // @ts-expect-error plain JS build script
    const { apiOrigin, identityOrigin, cspWithOrigin } = await import("../scripts/tauri.mjs");
    const config = JSON.parse(readFileSync(join(ROOT, "src-tauri/tauri.conf.json"), "utf8"));
    const csp = cspWithOrigin(config.app.security.csp, apiOrigin("https://billieweather.example.com/some/path"), identityOrigin("https://identity.billieweather.example.com/v1"));
    expect((/connect-src ([^;]+)/.exec(csp)?.[1].trim().split(/\s+/) ?? []).sort()).toEqual(["'self'", "http://ipc.localhost", "https://billieweather.example.com", "https://identity.billieweather.example.com", "ipc:"]);
    expect(apiOrigin(undefined)).toBe("http://localhost:3000");
    expect(identityOrigin(undefined)).toBe("http://localhost:8100");
    expect(() => apiOrigin("http://billieweather.example.com")).toThrow(/https/);
    expect(() => identityOrigin("http://identity.example.com")).toThrow(/BILLIE_IDENTITY_URL must be https/);
  });

  it("release builds never silently depend on development servers on this computer", async () => {
    // @ts-expect-error plain JS build script
    const { assertReleaseOrigins } = await import("../scripts/tauri.mjs");
    const local = { BILLIE_API_URL: "http://localhost:3000", BILLIE_IDENTITY_URL: "http://localhost:8100" };
    expect(() => assertReleaseOrigins("build", local)).toThrow(/BILLIE_API_URL → http:\/\/localhost:3000[\s\S]*BILLIE_IDENTITY_URL → http:\/\/localhost:8100/);
    expect(() => assertReleaseOrigins("build", { ...local, BILLIE_API_URL: "https://billieweather.example.com" })).toThrow(/BILLIE_IDENTITY_URL/);
    expect(() => assertReleaseOrigins("build", { BILLIE_API_URL: "https://a.example.com", BILLIE_IDENTITY_URL: "https://b.example.com" })).not.toThrow();
    expect(() => assertReleaseOrigins("build", local, true)).not.toThrow(); // the Dev variant only
    expect(() => assertReleaseOrigins("dev", local)).not.toThrow();
  });

  it("the app requests no network, shell, or broad file-system permissions", () => {
    const capability = JSON.parse(readFileSync(join(ROOT, "src-tauri/capabilities/default.json"), "utf8"));
    const permissions: string[] = capability.permissions.map((p: string | { identifier: string }) => (typeof p === "string" ? p : p.identifier));
    // The dialogs grant access to explicitly selected files; neither metadata nor data may use a static scope.
    expect(permissions.filter((p) => /^(http|shell|fs:allow-read|fs:scope|fs:default|opener:default)/.test(p))).toEqual(["fs:allow-read-file"]);
    expect(permissions.filter((p) => /^fs:/.test(p)).sort()).toEqual(["fs:allow-read-file", "fs:allow-stat", "fs:allow-write-file"]);
    expect(capability.permissions.filter((p: unknown) => typeof p === "object" && p !== null && "identifier" in p && typeof p.identifier === "string" && p.identifier.startsWith("fs:"))).toEqual([]);
  });

  it("the local database file and build output are git-ignored", () => {
    const ignore = readFileSync(join(ROOT, ".gitignore"), "utf8");
    for (const pattern of ["*.db", "*.sqlite", "node_modules/", "src-tauri/target/"]) expect(ignore).toContain(pattern);
  });
});
