//! Detection, model listing, connection tests and streaming for local agents and local models.
use super::cli::{self, CliRun, Dialect, Scratch};
use super::sandbox::{self, SandboxConfig};
use super::common::{
    chat_stream, gate, list_models, normalize_endpoint, parse_input, test_messages, AiError, AiResult, ChatTarget, DeltaSink, Env, Keychain, Message, Model, Requests, Secrets, Settings,
    StreamResult, PROBE_TIMEOUT, STREAM_TIMEOUT, TEST_INSTRUCTIONS, TEST_TIMEOUT,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::sync::watch;

pub static LOCAL_REQUESTS: Requests = Requests::new();
pub const DELTA_EVENT: &str = "local_ai://delta";

const CLAUDE_TERMS: &str = "code.claude.com/docs/en/legal-and-compliance";
const CODEX_TERMS: &str = "learn.chatgpt.com/docs/non-interactive-mode, learn.chatgpt.com/docs/app-server";
const SANDBOX_NOTE: &str = "It runs under a deny-default macOS sandbox (checked on this Mac before each run): it can start only its own binaries; read only system folders, its own install and config folders and an empty scratch folder; write only its config and scratch folders; it cannot reach BillieWeather data, the Keychain, the clipboard, Apple Events, Documents, Desktop or Downloads; and its network is limited to HTTPS (port 443) to non-loopback hosts.";

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Local {
    ClaudeCode,
    Codex,
    Ollama,
    Mlx,
    LmStudio,
    OpenClaw,
}

impl Local {
    pub const ALL: [Local; 6] = [Local::ClaudeCode, Local::Codex, Local::Ollama, Local::Mlx, Local::LmStudio, Local::OpenClaw];

    pub fn parse(id: &str) -> AiResult<Local> {
        Local::ALL.into_iter().find(|l| l.id() == id).ok_or_else(|| AiError::new("unsupported_capability", "unknown local provider"))
    }
    pub fn id(self) -> &'static str {
        match self {
            Local::ClaudeCode => "claude_code",
            Local::Codex => "codex",
            Local::Ollama => "ollama",
            Local::Mlx => "mlx",
            Local::LmStudio => "lmstudio",
            Local::OpenClaw => "openclaw",
        }
    }
    fn name(self) -> &'static str {
        match self {
            Local::ClaudeCode => "Claude Code",
            Local::Codex => "Codex",
            Local::Ollama => "Ollama",
            Local::Mlx => "Apple MLX (mlx_lm.server)",
            Local::LmStudio => "LM Studio",
            Local::OpenClaw => "OpenClaw Gateway",
        }
    }
    pub fn default_base(self) -> Option<&'static str> {
        match self {
            Local::Ollama => Some("http://127.0.0.1:11434/v1"),
            Local::LmStudio => Some("http://127.0.0.1:1234/v1"),
            Local::Mlx => Some("http://127.0.0.1:8080/v1"),
            Local::OpenClaw => Some("http://127.0.0.1:18789/v1"),
            Local::ClaudeCode | Local::Codex => None,
        }
    }
}

/// `NativeLocalProvider`.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalProvider {
    pub id: &'static str,
    pub installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endpoint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_methods: Option<Vec<String>>,
    pub execution: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<Model>>,
    /// OpenClaw only: whether a Gateway token is saved in the Keychain (never the token).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_token: Option<bool>,
    /// Opaque revision of this provider's configuration; consent binds to it (see `revision`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config_revision: Option<String>,
    pub state: &'static str,
}

impl LocalProvider {
    fn to_value(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }
}

/// Where binaries, secrets and settings come from. The app uses the Keychain; tests use memory.
pub struct Runtime {
    pub dirs: Vec<PathBuf>,
    pub applications: PathBuf,
    pub cloud: Box<dyn Secrets>,
    pub local: Box<dyn Secrets>,
    pub settings: Settings,
    pub sandbox: SandboxConfig,
}

impl Runtime {
    pub fn from_env(env: &Env) -> Runtime {
        let cloud: Keychain = env.cloud_secrets();
        let local: Keychain = env.local_secrets();
        Runtime { dirs: cli::candidate_dirs(), applications: PathBuf::from("/Applications"), cloud: Box::new(cloud), local: Box::new(local), settings: env.settings(), sandbox: SandboxConfig::for_app(&env.config_dir) }
    }

    fn binary(&self, name: &str) -> Option<PathBuf> {
        cli::find_binary_in(name, &self.dirs)
    }

    fn openclaw_token(&self) -> Option<String> {
        if self.settings.get("local", Local::OpenClaw.id())["pendingChange"] == true { return None; }
        self.local.get(Local::OpenClaw.id()).ok().flatten()
    }

    fn anthropic_key(&self) -> Option<String> {
        if self.settings.get("cloud", "anthropic")["pendingChange"] == true { return None; }
        self.cloud.get("anthropic").ok().flatten()
    }

    /// Codex's own config folder (its sign-in lives there), which its sandbox may use.
    fn codex_home(&self) -> PathBuf {
        std::env::var_os("CODEX_HOME").map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| self.sandbox.home.join(".codex"))
    }

    /// Allow the installed CLI to read its own login. Session transcripts, plugins and unrelated configuration stay outside its grant.
    pub fn codex_confine(&self) -> cli::Confine {
        cli::Confine { config: self.sandbox.clone(), grant: sandbox::Grant { read_files: vec![self.codex_home().join("auth.json"), self.codex_home().join("models_cache.json")], ..Default::default() } }
    }

    /// Probe confinement for Claude Code: its own ~/.claude and ~/.claude.json, read-only.
    pub fn claude_confine(&self) -> cli::Confine {
        let home = &self.sandbox.home;
        cli::Confine { config: self.sandbox.clone(), grant: sandbox::Grant { read_files: vec![home.join(".claude.json")], ..Default::default() } }
    }

    /// Probe confinement with nothing beyond the basics (`--version`).
    pub fn plain_confine(&self) -> cli::Confine {
        cli::Confine { config: self.sandbox.clone(), grant: sandbox::Grant::default() }
    }

    /// The sandbox must demonstrably work before a CLI agent may run.
    pub async fn sandbox_check(&self) -> Result<(), String> {
        sandbox::self_check(&self.sandbox, None).await
    }

    /// The base URL to use: the caller's (loopback only), the saved one (OpenClaw), or the default.
    pub fn base(&self, kind: Local, endpoint: Option<&str>) -> AiResult<String> {
        if let Some(endpoint) = endpoint.filter(|e| !e.trim().is_empty()) {
            return normalize_endpoint(endpoint, true);
        }
        if let Some(saved) = self.settings.get("local", kind.id()).get("endpoint").and_then(Value::as_str) {
            if let Ok(base) = normalize_endpoint(saved, true) {
                return Ok(base);
            }
        }
        kind.default_base().map(str::to_string).ok_or_else(|| AiError::new("unsupported_capability", "this provider has no endpoint"))
    }
}

// ─── Detection ───────────────────────────────────────────────────────────────────────────────

pub async fn detect_all(runtime: &Runtime) -> Vec<LocalProvider> {
    let check = runtime.sandbox_check().await;
    let (claude_confine, codex_confine) = (runtime.claude_confine(), runtime.codex_confine());
    let (a, b, c, d, e, f) = tokio::join!(
        detect_claude(runtime.binary("claude"), runtime.anthropic_key().is_some(), &check, &claude_confine),
        detect_codex(runtime.binary("codex"), &check, &codex_confine),
        detect(runtime, Local::Ollama),
        detect(runtime, Local::Mlx),
        detect(runtime, Local::LmStudio),
        detect(runtime, Local::OpenClaw),
    );
    let mut found = vec![a, b, c, d, e, f];
    for (provider, kind) in found.iter_mut().zip(Local::ALL) {
        if kind == Local::Codex { provider.models = Some(cached_codex_models(&runtime.codex_home())); }
        provider.config_revision = revision(runtime, kind, None).ok();
    }
    found
}

/// The configuration a consent was given for: provider, the binary or endpoint it reaches, and (Claude
/// Code) the Anthropic key's or (OpenClaw) the Gateway token's saved state. No secret material.
pub fn revision(runtime: &Runtime, kind: Local, endpoint: Option<&str>) -> AiResult<String> {
    let changed = |section: &str, id: &str| runtime.settings.get(section, id).get("changedAt").and_then(Value::as_str).unwrap_or("").to_string();
    let program = |name: &str| runtime.binary(name).map(|p| std::fs::canonicalize(&p).unwrap_or(p).to_string_lossy().into_owned()).unwrap_or_default();
    Ok(match kind {
        Local::ClaudeCode => {
            let key = if runtime.anthropic_key().is_some() { "key" } else { "nokey" };
            super::common::revision(&["local", kind.id(), &program("claude"), key, &changed("cloud", "anthropic")])
        }
        Local::Codex => {
            use std::os::unix::fs::MetadataExt;
            let identity = std::fs::metadata(runtime.codex_home().join("auth.json"))
                .map(|m| format!("{}-{}-{}-{}", m.dev(), m.ino(), m.mtime(), m.mtime_nsec())).unwrap_or_default();
            super::common::revision(&["local", kind.id(), &program("codex"), &identity])
        }
        Local::OpenClaw => {
            let token = if runtime.openclaw_token().is_some() { "token" } else { "notoken" };
            super::common::revision(&["local", kind.id(), &runtime.base(kind, endpoint)?, token, &changed("local", kind.id())])
        }
        _ => super::common::revision(&["local", kind.id(), &runtime.base(kind, endpoint)?]),
    })
}

pub async fn detect(runtime: &Runtime, kind: Local) -> LocalProvider {
    let mut found = detect_unrevised(runtime, kind).await;
    found.config_revision = revision(runtime, kind, None).ok();
    found
}

async fn detect_unrevised(runtime: &Runtime, kind: Local) -> LocalProvider {
    match kind {
        Local::ClaudeCode => {
            let confine = runtime.claude_confine();
            detect_claude(runtime.binary("claude"), runtime.anthropic_key().is_some(), &runtime.sandbox_check().await, &confine).await
        }
        Local::Codex => {
            let confine = runtime.codex_confine();
            detect_codex(runtime.binary("codex"), &runtime.sandbox_check().await, &confine).await
        }
        _ => {
            let base = runtime.base(kind, None).unwrap_or_else(|_| kind.default_base().unwrap_or_default().to_string());
            let installed = match kind {
                Local::Ollama => runtime.binary("ollama").is_some() || runtime.applications.join("Ollama.app").exists(),
                Local::LmStudio => runtime.binary("lms").is_some() || runtime.applications.join("LM Studio.app").exists(),
                Local::Mlx => runtime.binary("mlx_lm.server").is_some() || runtime.binary("mlx_lm").is_some(),
                _ => false,
            };
            if kind == Local::OpenClaw {
                let program = runtime.binary("openclaw");
                let version = match &program {
                    Some(path) => cli::version(path, &runtime.plain_confine()).await,
                    None => None,
                };
                let token = runtime.openclaw_token();
                let mut found = detect_server(kind, &base, program.is_some(), token.as_deref()).await;
                found.has_token = Some(token.is_some());
                drop(token);
                found.version = version;
                found
            } else {
                detect_server(kind, &base, installed, None).await
            }
        }
    }
}

pub async fn detect_claude(program: Option<PathBuf>, has_api_key: bool, sandbox: &Result<(), String>, confine: &cli::Confine) -> LocalProvider {
    let Some(program) = program else {
        return LocalProvider { id: "claude_code", installed: false, execution: "unavailable", state: "not_installed", reason: Some("Claude Code is not installed on this Mac.".into()), ..Default::default() };
    };
    let (version, auth) = tokio::join!(cli::version(&program, confine), cli::probe(&program, &["auth", "status", "--json"], PROBE_TIMEOUT, confine));
    let mut auth = auth.map(|(_, text)| cli::parse_claude_auth(&text)).unwrap_or(cli::CliAuth { state: "unknown", methods: vec![] });
    // The probe is sandboxed without the Keychain, where Claude Code keeps a Claude.ai sign-in, so
    // "signed out" cannot be trusted; only a positive answer is reported.
    if auth.state == "signed_out" {
        auth.state = "unknown";
    }
    let mut methods = auth.methods.clone();
    if has_api_key {
        methods.push("anthropic_api_key".into());
    }
    let (execution, reason) = if let Err(problem) = sandbox {
        ("detection_only", format!("{problem} Claude Code runs here only inside that sandbox."))
    } else if has_api_key {
        ("available", format!("Runs `claude --bare -p` with no tools, using your own Anthropic API key from Cloud APIs. Claude.ai sign-in and plan credentials are never used ({CLAUDE_TERMS}). {SANDBOX_NOTE}"))
    } else {
        ("detection_only", format!("This integration supports Claude Code with your own Anthropic API key. Add that key under Cloud APIs to enable synthetic tests ({CLAUDE_TERMS})."))
    };
    LocalProvider {
        id: "claude_code",
        installed: true,
        version,
        auth: Some(auth.state),
        auth_methods: Some(methods),
        execution,
        reason: Some(reason),
        state: "not_connected",
        models: Some(cli_models(Local::ClaudeCode)),
        ..Default::default()
    }
}

pub async fn detect_codex(program: Option<PathBuf>, sandbox: &Result<(), String>, confine: &cli::Confine) -> LocalProvider {
    let Some(program) = program else {
        return LocalProvider { id: "codex", installed: false, execution: "unavailable", state: "not_installed", reason: Some("Codex CLI is not installed on this Mac.".into()), ..Default::default() };
    };
    let (version, auth, features) = tokio::join!(cli::version(&program, confine), cli::probe(&program, &["login", "status"], PROBE_TIMEOUT, confine), codex_features(&program, confine));
    let auth = auth.map(|(ok, text)| cli::parse_codex_auth(ok, &text)).unwrap_or(cli::CliAuth { state: "unknown", methods: vec![] });
    let (execution, reason) = match (auth.state, sandbox, codex_missing_switches(&features)) {
        (_, Err(problem), _) => ("detection_only", format!("{problem} Codex runs here only inside that sandbox.")),
        (_, _, Some(missing)) => ("detection_only", format!("This Codex version cannot switch off {missing}, so BillieWeather does not run it.")),
        ("signed_in", Ok(()), None) => ("available", format!("Runs your own Codex CLI on this Mac with its own sign-in (`codex exec --json`, read-only, ephemeral, empty scratch folder, its shell, browser, computer use, apps and plugins switched off). BillieWeather never reads its credentials. {SANDBOX_NOTE} Local personal integrations are a documented use; not for hosted or commercial services ({CODEX_TERMS}).")),
        ("signed_out", _, _) => ("detection_only", "Codex is not signed in. Run `codex login` in Terminal, then detect again.".to_string()),
        _ => ("detection_only", "Codex did not report its sign-in status in time. Detect again.".to_string()),
    };
    LocalProvider {
        id: "codex",
        installed: true,
        version,
        auth: Some(auth.state),
        auth_methods: Some(auth.methods),
        execution,
        reason: Some(reason),
        state: "not_connected",
        models: Some(cli_models(Local::Codex)),
        ..Default::default()
    }
}

/// Loopback probe of an OpenAI-compatible server (and Ollama's version endpoint).
pub async fn detect_server(kind: Local, base: &str, installed: bool, token: Option<&str>) -> LocalProvider {
    let mut found = LocalProvider { id: kind.id(), installed, endpoint: Some(base.to_string()), execution: "unavailable", state: "not_installed", ..Default::default() };
    let Ok(client) = super::common::http_client(true) else { return found };
    let root = base.strip_suffix("/v1").unwrap_or(base).to_string();
    let needs_token = kind == Local::OpenClaw;
    let models_request = async {
        if needs_token && token.is_none() {
            // Without a token, only check that something answers; discovery needs the token.
            return client.get(format!("{root}/")).timeout(PROBE_TIMEOUT).send().await.ok().map(|r| (r.status().as_u16(), String::new()));
        }
        let mut request = client.get(format!("{base}/models")).timeout(PROBE_TIMEOUT);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request.send().await.ok()?;
        let status = response.status().as_u16();
        let body = super::common::read_capped_large(response, true).await.unwrap_or_default();
        Some((status, body))
    };
    let version_request = async {
        if kind != Local::Ollama {
            return None;
        }
        let response = client.get(format!("{root}/api/version")).timeout(PROBE_TIMEOUT).send().await.ok()?;
        let value: Value = serde_json::from_str(&super::common::read_capped(response, true).await.ok()?).ok()?;
        value.get("version").and_then(Value::as_str).map(str::to_string)
    };
    let (models, version) = tokio::join!(models_request, version_request);
    found.version = version;
    let Some((status, body)) = models else {
        found.running = Some(false);
        if installed {
            found.execution = "detection_only";
            found.state = "not_connected";
            found.reason = Some(format!("{} is installed but not running on {base}. Start it; BillieWeather connects only over loopback.", kind.name()));
        } else {
            found.reason = Some(format!("{} is not installed or not running on this Mac.", kind.name()));
        }
        return found;
    };
    found.installed = true;
    found.running = Some(true);
    found.state = "not_connected";
    if needs_token && token.is_none() {
        found.execution = "detection_only";
        found.reason = Some("Advanced, never a default route. Enter the Gateway token (stored in the Keychain) and enable gateway.http.endpoints.chatCompletions.enabled in the gateway.".into());
        return found;
    }
    match status {
        200..=299 => match super::common::parse_model_list(&body) {
            Ok(models) => {
                found.execution = "available";
                if models.is_empty() {
                    found.reason = Some(format!("{} is running but has no models. Download or load one first.", kind.name()));
                }
                found.models = Some(models);
            }
            Err(_) => {
                found.execution = "detection_only";
                found.reason = Some(format!("Something answers on {base}, but not with an OpenAI-compatible model list."));
            }
        },
        401 | 403 => {
            found.execution = "detection_only";
            found.state = "reauthorization_required";
            found.reason = Some("The server refused the saved token. Enter it again.".into());
        }
        404 if kind == Local::OpenClaw => {
            found.execution = "detection_only";
            found.reason = Some("The Gateway's OpenAI-compatible endpoint is off. Enable gateway.http.endpoints.chatCompletions.enabled.".into());
        }
        _ => {
            found.execution = "detection_only";
            found.reason = Some(format!("{} answered HTTP {status} to model discovery.", kind.name()));
        }
    }
    found
}

async fn codex_features(program: &Path, confine: &cli::Confine) -> Vec<String> {
    cli::probe(program, &["features", "list"], PROBE_TIMEOUT, confine).await.map(|(_, text)| cli::parse_codex_features(&text)).unwrap_or_default()
}

/// The required switches this Codex version does not know, if any.
fn codex_missing_switches(known: &[String]) -> Option<String> {
    let missing: Vec<&str> = cli::CODEX_REQUIRED_OFF.iter().copied().filter(|f| !known.iter().any(|k| k == f)).collect();
    (!missing.is_empty()).then(|| missing.join(", "))
}

fn cached_codex_models(folder: &Path) -> Vec<Model> {
    use std::io::Read;
    let mut models = cli_models(Local::Codex);
    let Ok(mut file) = std::fs::File::open(folder.join("models_cache.json")) else { return models };
    let mut data = Vec::new();
    if file.by_ref().take(2_000_001).read_to_end(&mut data).is_err() || data.len() > 2_000_000 { return models; }
    let Ok(catalog) = serde_json::from_slice::<Value>(&data) else { return models };
    if let Some(rows) = catalog["models"].as_array() {
        for row in rows.iter().filter(|row| row["visibility"] == "list").take(200) {
            let Some(id) = row["slug"].as_str() else { continue };
            if id.is_empty() || id.len() > 120 || !id.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c)) { continue; }
            models.push(Model::new(id, id));
        }
    }
    models
}

fn cli_models(kind: Local) -> Vec<Model> {
    match kind {
        Local::ClaudeCode => vec![Model::new("default", "Claude Code default"), Model::new("sonnet", "Sonnet (latest)"), Model::new("opus", "Opus (latest)"), Model::new("haiku", "Haiku (latest)")],
        _ => vec![Model::new("default", "Codex default (from your Codex configuration)")],
    }
}

// ─── Running ─────────────────────────────────────────────────────────────────────────────────

pub async fn list(runtime: &Runtime, kind: Local, endpoint: Option<&str>) -> AiResult<Vec<Model>> {
    match kind {
        Local::Codex => Ok(cached_codex_models(&runtime.codex_home())),
        Local::ClaudeCode => Ok(cli_models(kind)),
        _ => {
            let base = runtime.base(kind, endpoint)?;
            let token = if kind == Local::OpenClaw {
                Some(runtime.openclaw_token().ok_or_else(|| AiError::new("reauthorization_required", "enter the OpenClaw Gateway token first"))?)
            } else {
                None
            };
            let client = super::common::http_client(true)?;
            list_models(&client, &base, token.as_deref(), true, Duration::from_secs(5)).await
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn stream(runtime: &Runtime, kind: Local, model: &str, instructions: &str, messages: &[Message], endpoint: Option<&str>, signal: watch::Receiver<bool>, deadline: Duration, on_delta: DeltaSink<'_>) -> AiResult<StreamResult> {
    if model.trim().is_empty() {
        return Err(AiError::new("unsupported_capability", "choose a model first"));
    }
    super::common::refuse_sensitive(instructions, messages)?;
    match kind {
        Local::ClaudeCode => {
            let program = runtime.binary("claude").ok_or_else(|| AiError::new("provider_unavailable", "Claude Code is not installed"))?;
            let key = runtime.anthropic_key().ok_or_else(|| AiError::new("not_eligible", "Claude Code runs here only with your Anthropic API key (Cloud APIs); this connector uses API-key authentication"))?;
            runtime.sandbox_check().await.map_err(|problem| AiError::new("not_eligible", problem))?;
            let scratch = Scratch::new()?;
            let (home, work, tmp) = (scratch.0.join("home"), scratch.0.join("work"), scratch.0.join("tmp"));
            for dir in [&home, &work, &tmp] {
                std::fs::create_dir(dir).map_err(|_| AiError::new("unknown", "no scratch folder"))?;
            }
            let system = scratch.0.join("system.txt");
            write_private(&system, if instructions.trim().is_empty() { "You are a helpful assistant." } else { instructions })?;
            let profile = sandbox::profile(&runtime.sandbox, &program, None, &scratch.0)?;
            let tmp_text = tmp.to_string_lossy().into_owned();
            let spec = CliRun {
                args: cli::claude_args(model, &system),
                env: vec![
                    ("ANTHROPIC_API_KEY".into(), key.clone()),
                    ("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC".into(), "1".into()),
                    ("DISABLE_AUTOUPDATER".into(), "1".into()),
                    // Claude Code otherwise writes to /tmp/claude-<uid>, which the sandbox does not allow.
                    ("CLAUDE_CODE_TMPDIR".into(), tmp_text.clone()),
                    ("TMPDIR".into(), tmp_text),
                    // TLS trust from the system CA bundle: the sandbox gives no Keychain access.
                    ("SSL_CERT_FILE".into(), sandbox::CA_BUNDLE.into()),
                ],
                sandbox: Some((runtime.sandbox.clone(), profile)),
                home,
                cwd: work,
                stdin: cli::transcript(messages),
                dialect: Dialect::Claude,
                secret: Some(key),
                program,
            };
            let result = cli::run(spec, signal, deadline, on_delta).await;
            drop(scratch);
            result
        }
        Local::Codex => {
            let program = runtime.binary("codex").ok_or_else(|| AiError::new("provider_unavailable", "Codex CLI is not installed"))?;
            runtime.sandbox_check().await.map_err(|problem| AiError::new("not_eligible", problem))?;
            if !cached_codex_models(&runtime.codex_home()).iter().any(|entry| entry.id == model) {
                return Err(AiError::new("unsupported_capability", "model is absent from the installed Codex catalog"));
            }
            let features = codex_features(&program, &runtime.codex_confine()).await;
            if let Some(missing) = codex_missing_switches(&features) {
                return Err(AiError::new("not_eligible", format!("this Codex version cannot switch off {missing}")));
            }
            let scratch = Scratch::new()?;
            let tmp = scratch.0.join("tmp");
            std::fs::create_dir(&tmp).map_err(|_| AiError::new("unknown", "no scratch folder"))?;
            let home = runtime.sandbox.home.clone();
            let grant = runtime.codex_confine().grant;
            let codex_home = cli::isolated_codex_home(&scratch.0, &grant)
                .map_err(|_| AiError::new("not_eligible", "isolated Codex state unavailable"))?;
            let env = vec![
                ("CODEX_HOME".to_string(), codex_home.to_string_lossy().into_owned()),
                ("TMPDIR".to_string(), tmp.to_string_lossy().into_owned()),
                // TLS trust from the system CA bundle: the sandbox gives no Keychain access.
                ("SSL_CERT_FILE".to_string(), sandbox::CA_BUNDLE.to_string()),
                ("CODEX_CA_CERTIFICATE".to_string(), sandbox::CA_BUNDLE.to_string()),
            ];
            let profile = sandbox::profile_with(&runtime.sandbox, &program, &grant, &scratch.0)?;
            let prompt = if instructions.trim().is_empty() { cli::transcript(messages) } else { format!("<instructions>\n{instructions}\n</instructions>\n\n{}", cli::transcript(messages)) };
            let spec = CliRun { args: cli::codex_args(model, &scratch.0, &features), env, home, cwd: scratch.0.clone(), stdin: prompt, dialect: Dialect::Codex, secret: None, sandbox: Some((runtime.sandbox.clone(), profile)), program };
            let result = cli::run(spec, signal, deadline, on_delta).await;
            drop(scratch);
            result
        }
        _ => {
            let base = runtime.base(kind, endpoint)?;
            let token = if kind == Local::OpenClaw {
                Some(runtime.openclaw_token().ok_or_else(|| AiError::new("reauthorization_required", "enter the OpenClaw Gateway token first"))?)
            } else {
                None
            };
            let client = super::common::http_client(true)?;
            let target = ChatTarget { base: &base, bearer: token.as_deref(), local: true };
            super::common::guarded(signal, deadline, chat_stream(&client, &target, model, instructions, messages, on_delta)).await
        }
    }
}

fn write_private(path: &Path, contents: &str) -> AiResult<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path).map_err(|_| AiError::code("unknown"))?;
    file.write_all(contents.as_bytes()).map_err(|_| AiError::code("unknown"))
}

/// A real, minimal inference with a synthetic prompt. Success makes the provider `connected`.
pub async fn test(runtime: &Runtime, kind: Local, model: &str, endpoint: Option<&str>) -> AiResult<LocalProvider> {
    let (_keep, signal) = watch::channel(false);
    let result = stream(runtime, kind, model, TEST_INSTRUCTIONS, &test_messages(), endpoint, signal, TEST_TIMEOUT, &|_| {}).await?;
    if result.text.trim().is_empty() {
        return Err(AiError::new("invalid_response", "the test answer was empty"));
    }
    let mut found = detect(runtime, kind).await;
    if let Some(endpoint) = endpoint {
        found.endpoint = Some(runtime.base(kind, Some(endpoint))?);
        found.config_revision = Some(revision(runtime, kind, Some(endpoint))?);
    }
    found.state = "connected";
    found.execution = "available";
    Ok(found)
}

// ─── Commands ────────────────────────────────────────────────────────────────────────────────

fn runtime(app: &tauri::AppHandle) -> AiResult<Runtime> {
    gate(&tauri::Manager::config(app).identifier)?;
    if !crate::developer_switch::enabled() { return Err(AiError::code("unavailable_here")); }
    Ok(Runtime::from_env(&Env::from_app(app)?))
}

pub async fn detect_command(app: &tauri::AppHandle) -> AiResult<Vec<Value>> {
    let runtime = runtime(app)?;
    Ok(detect_all(&runtime).await.iter().map(LocalProvider::to_value).collect())
}

pub async fn list_models_command(app: &tauri::AppHandle, id: &str, endpoint: Option<&str>) -> AiResult<Vec<Value>> {
    let runtime = runtime(app)?;
    let models = list(&runtime, Local::parse(id)?, endpoint).await?;
    Ok(models.iter().map(|m| serde_json::to_value(m).unwrap_or(Value::Null)).collect())
}

fn recipient(runtime: &Runtime, kind: Local, endpoint: Option<&str>) -> AiResult<String> {
    match kind {
        Local::Codex => Ok("OpenAI via Codex CLI (synthetic only)".into()),
        Local::ClaudeCode => Ok("Anthropic via Claude Code (synthetic only)".into()),
        _ => runtime.base(kind, endpoint),
    }
}

pub async fn test_command(app: &tauri::AppHandle, id: &str, model: &str, endpoint: Option<&str>) -> AiResult<Value> {
    let runtime = runtime(app)?;
    let kind = Local::parse(id)?;
    let before = revision(&runtime, kind, endpoint)?;
    crate::developer_switch::confirm(app, None, "connection_test", id, model, &recipient(&runtime, kind, endpoint)?).await?;
    super::common::check_revision(Some(&before), &revision(&runtime, kind, endpoint)?)?;
    let result = test(&runtime, kind, model, endpoint).await?;
    if result.config_revision.as_deref() != Some(&before) {
        return Err(AiError::new("consent_required", "config_changed"));
    }
    runtime.settings.update("local", kind.id(), |entry| {
        entry.insert("verifiedModel".into(), json!(model));
        entry.insert("verifiedRevision".into(), json!(before));
    })?;
    Ok(result.to_value())
}

#[allow(clippy::too_many_arguments)]
pub async fn stream_command(app: &tauri::AppHandle, request_id: &str, id: &str, model: &str, instructions: &str, input: Vec<Value>, endpoint: Option<&str>, config_revision: Option<&str>, task: Option<&str>, feature: &str) -> AiResult<Value> {
    let runtime = runtime(app)?;
    let kind = Local::parse(id)?;
    let (instructions, messages) = if matches!(kind, Local::ClaudeCode | Local::Codex) {
        if !instructions.is_empty() || !input.is_empty() {
            return Err(AiError::new("permission_denied", "CLI agents accept the built-in synthetic evaluation only"));
        }
        match (task, feature) {
            (Some("fixture_evaluation"), "learning" | "optimization" | "evaluation") => (
                "Score three synthetic transactions. Return only JSON with cases [{id,category}] and proposal: keep_rules, review_merchant, or review_transfer.",
                vec![Message { role: "user".into(), content: "a: coffee purchase -425 cents; b: transfer between own accounts; c: ambiguous merchant. Choices: Food & dining, Transfers, Uncategorized.".into() }]),
            (Some("fixture_statistics"), "statistics") => (
                "Interpret the synthetic holdout. Return only JSON with method compare_periods or review_baseline and signal overforecast, underforecast or mixed. Bias is baseline minus actual.",
                vec![Message { role: "user".into(), content: include_str!("../../../../../packages/finance-core/fixtures/expected/learning-series.json").into() }]),
            _ => return Err(AiError::new("permission_denied", "unknown synthetic evaluation task")),
        }
    } else {
        (instructions, parse_input(input)?)
    };
    let current = revision(&runtime, kind, endpoint)?;
    super::common::check_revision(config_revision, &current)?;
    let saved = runtime.settings.get("local", kind.id());
    if saved["verifiedModel"].as_str() != Some(model) || saved["verifiedRevision"].as_str() != Some(&current) {
        return Err(AiError::new("consent_required", "config_changed"));
    }
    crate::developer_switch::confirm(app, Some(request_id), feature, id, model, &recipient(&runtime, kind, endpoint)?).await?;
    super::common::check_revision(config_revision, &revision(&runtime, kind, endpoint)?)?;
    let registration = LOCAL_REQUESTS.register(request_id)?;
    let emitter = app.clone();
    let rid = request_id.to_string();
    let sink = move |delta: &str| {
        use tauri::Emitter;
        let _ = emitter.emit(DELTA_EVENT, json!({ "requestId": rid, "delta": delta }));
    };
    let mut result = stream(&runtime, kind, model, instructions, &messages, endpoint, registration.signal(), STREAM_TIMEOUT, &sink).await?;
    drop(registration);
    result.request_id = Some(request_id.to_string());
    Ok(serde_json::to_value(result).unwrap_or(Value::Null))
}

pub async fn save_token_command(app: &tauri::AppHandle, id: &str, token: &str, endpoint: Option<&str>) -> AiResult<Value> {
    let runtime = runtime(app)?;
    let kind = Local::parse(id)?;
    if kind != Local::OpenClaw {
        return Err(AiError::new("unsupported_capability", "only the OpenClaw Gateway takes a token"));
    }
    save_token(&runtime, token, endpoint)?;
    Ok(detect(&runtime, kind).await.to_value())
}

pub fn save_token(runtime: &Runtime, token: &str, endpoint: Option<&str>) -> AiResult<()> {
    let token = super::common::validate_secret(token)?;
    let endpoint = endpoint.filter(|e| !e.trim().is_empty()).map(|e| normalize_endpoint(e, true)).transpose()?;
    runtime.settings.update("local", Local::OpenClaw.id(), |entry| {
        entry.insert("pendingChange".into(), json!(true));
        entry.remove("verifiedRevision");
        entry.insert("changedAt".into(), json!(super::common::change_stamp()));
    })?;
    runtime.local.set(Local::OpenClaw.id(), &token)?;
    runtime.settings.update("local", Local::OpenClaw.id(), |entry| {
        entry.remove("pendingChange");
        if let Some(endpoint) = endpoint {
            entry.insert("endpoint".into(), json!(endpoint));
        }
        entry.insert("changedAt".into(), json!(super::common::change_stamp()));
    })
}

pub fn remove_token(runtime: &Runtime) -> AiResult<()> {
    runtime.local.delete(Local::OpenClaw.id())?;
    runtime.settings.update("local", Local::OpenClaw.id(), |entry| {
        entry.insert("changedAt".into(), json!(super::common::change_stamp()));
    })
}

pub async fn remove_token_command(app: &tauri::AppHandle, id: &str) -> AiResult<Value> {
    let runtime = runtime(app)?;
    let kind = Local::parse(id)?;
    if kind != Local::OpenClaw {
        return Err(AiError::new("unsupported_capability", "only the OpenClaw Gateway takes a token"));
    }
    remove_token(&runtime)?;
    Ok(detect(&runtime, kind).await.to_value())
}
