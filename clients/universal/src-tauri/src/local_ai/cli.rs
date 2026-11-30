//! Local CLI agents (Claude Code, Codex): finding the binary, read-only status probes, and running one
//! non-interactive answer in a scratch folder with a scrubbed environment and no tools that can write.
use super::common::{classify_text, guarded, redact, AiError, AiResult, DeltaSink, Message, StreamResult, Usage, PROBE_TIMEOUT};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::watch;

const SYSTEM_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";
const MAX_LINE: usize = 4 * 1024 * 1024;

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from).filter(|p| p.is_absolute())
}

/// Folders a GUI app does not have on its PATH but where these CLIs are commonly installed.
pub fn candidate_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(home) = home() {
        for rel in [".claude/local", ".local/bin", ".npm-global/bin", ".volta/bin", ".bun/bin", ".local/share/mise/shims", ".asdf/shims", ".lmstudio/bin", ".cargo/bin"] {
            dirs.push(home.join(rel));
        }
        for versions in [".local/share/mise/installs/node", ".nvm/versions/node"] {
            if let Ok(entries) = std::fs::read_dir(home.join(versions)) {
                let mut found: Vec<PathBuf> = entries.filter_map(|e| e.ok()).map(|e| e.path().join("bin")).collect();
                found.sort();
                found.reverse();
                dirs.extend(found);
            }
        }
    }
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|d| d.is_absolute() && seen.insert(d.clone()));
    dirs
}

pub fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

pub fn find_binary_in(name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    dirs.iter().map(|d| d.join(name)).find(|p| is_executable(p))
}

/// PATH for a child: the binary's own folder (node-based CLIs need their `node` next to them), the
/// folder it resolves to, then the system folders.
fn child_path(program: &Path) -> String {
    let mut parts: Vec<String> = Vec::new();
    for dir in [program.parent().map(Path::to_path_buf), std::fs::canonicalize(program).ok().and_then(|p| p.parent().map(Path::to_path_buf))].into_iter().flatten() {
        let text = dir.to_string_lossy().into_owned();
        if !parts.contains(&text) && !text.contains(':') {
            parts.push(text);
        }
    }
    parts.push(SYSTEM_PATH.into());
    parts.push("/opt/homebrew/bin:/usr/local/bin".into());
    parts.join(":")
}

/// A child with nothing of BillieWeather's environment: only what the CLI needs to start.
fn command(program: &Path, home: &Path, cwd: &Path) -> tokio::process::Command {
    command_as(program, program, home, cwd)
}

/// `launcher` is what is executed (the CLI itself, or sandbox-exec wrapping it); PATH follows `program`.
fn command_as(launcher: &Path, program: &Path, home: &Path, cwd: &Path) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(launcher);
    command
        .env_clear()
        .env("HOME", home)
        .env("PATH", child_path(program))
        .env("LANG", "en_US.UTF-8")
        .env("TERM", "dumb")
        .env("NO_COLOR", "1")
        .env("TMPDIR", std::env::temp_dir())
        .current_dir(cwd)
        .kill_on_drop(true);
    if let Ok(user) = std::env::var("USER") {
        command.env("USER", user);
    }
    command
}

/// How a detection probe is confined: the sandbox and what the CLI may use (its own config folder).
#[derive(Clone, Debug)]
pub struct Confine {
    pub config: super::sandbox::SandboxConfig,
    pub grant: super::sandbox::Grant,
}

/// Give Codex a fresh writable state directory. Only its installed authentication
/// and model catalog can be read through individually sandboxed, read-only links.
pub fn isolated_codex_home(scratch: &Path, grant: &super::sandbox::Grant) -> std::io::Result<PathBuf> {
    let dir = scratch.join("codex-state");
    std::fs::create_dir(&dir)?;
    for path in &grant.read_files {
        if let Some(name) = path.file_name().filter(|name| *name == "auth.json" || *name == "models_cache.json") {
            if path.is_file() {
                std::os::unix::fs::symlink(path, dir.join(name))?;
            }
        }
    }
    Ok(dir)
}

/// Runs `program args` with stdin closed, under its own deny-default sandbox profile, in an empty
/// scratch folder, and returns (success, stdout+stderr), or None on timeout or spawn failure. Used for
/// `--version` and status commands only.
pub async fn probe(program: &Path, args: &[&str], timeout: Duration, confine: &Confine) -> Option<(bool, String)> {
    let home = home()?;
    let scratch = Scratch::new().ok()?;
    let grant = super::sandbox::Grant { exec_launcher_dir: true, offline: true, ..confine.grant.clone() };
    let profile = super::sandbox::profile_with(&confine.config, program, &grant, &scratch.0).ok()?;
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    let (launcher, wrapped) = super::sandbox::wrap(&confine.config, &profile, program, &args);
    let mut cmd = command_as(&launcher, program, &home, &scratch.0);
    cmd.args(wrapped).env("TMPDIR", &scratch.0).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if program.file_name().is_some_and(|name| name == "codex") {
        cmd.env("CODEX_HOME", isolated_codex_home(&scratch.0, &grant).ok()?);
    }
    let mut child = cmd.kill_on_drop(true).spawn().ok()?;
    let mut stdout = child.stdout.take()?.take(65_537);
    let mut stderr = child.stderr.take()?.take(16_385);
    tokio::time::timeout(timeout, async {
        let (mut out, mut err) = (Vec::new(), Vec::new());
        tokio::try_join!(stdout.read_to_end(&mut out), stderr.read_to_end(&mut err)).ok()?;
        if out.len() > 65_536 || err.len() > 16_384 { return None; }
        let status = child.wait().await.ok()?;
        out.push(b'\n');
        out.extend(err);
        Some((status.success(), String::from_utf8_lossy(&out).into_owned()))
    }).await.ok()?
}

/// `2.1.332 (Claude Code)` → `2.1.332`; `codex-cli 0.172.0` → `0.172.0`; `OpenClaw 2026.11.12 (d8f98b6)` → `2026.11.12`.
pub fn parse_version(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    line.split_whitespace()
        .map(|w| w.trim_start_matches('v'))
        .find(|w| w.chars().next().is_some_and(|c| c.is_ascii_digit()) && w.contains('.'))
        .map(|w| w.chars().take(40).collect())
}

pub async fn version(program: &Path, confine: &Confine) -> Option<String> {
    let (_, text) = probe(program, &["--version"], PROBE_TIMEOUT, confine).await?;
    parse_version(&text)
}

#[derive(Debug, Clone, PartialEq)]
pub struct CliAuth {
    pub state: &'static str,
    pub methods: Vec<String>,
}

/// `claude auth status --json`: only `loggedIn` and `authMethod` are read. Never email or org.
pub fn parse_claude_auth(text: &str) -> CliAuth {
    let json = text.lines().map(str::trim).find(|l| l.starts_with('{')).and_then(|l| serde_json::from_str::<Value>(l).ok());
    let Some(value) = json.or_else(|| serde_json::from_str::<Value>(text.trim()).ok()) else {
        return CliAuth { state: "unknown", methods: vec![] };
    };
    let methods = value.get("authMethod").and_then(Value::as_str).filter(|m| m.len() < 40 && *m != "none").map(|m| vec![m.to_string()]).unwrap_or_default();
    match value.get("loggedIn").and_then(Value::as_bool) {
        Some(true) => CliAuth { state: "signed_in", methods },
        Some(false) => CliAuth { state: "signed_out", methods: vec![] },
        None => CliAuth { state: "unknown", methods },
    }
}

/// `codex login status`: "Logged in using ChatGPT" / "Logged in using an API key - …" / "Not logged in".
/// Only the method is kept; the line itself (which may show a masked key) is discarded.
pub fn parse_codex_auth(success: bool, text: &str) -> CliAuth {
    let lower = text.to_ascii_lowercase();
    if lower.contains("not logged in") {
        return CliAuth { state: "signed_out", methods: vec![] };
    }
    if success && lower.contains("logged in") {
        let mut methods = Vec::new();
        if lower.contains("chatgpt") {
            methods.push("chatgpt".to_string());
        }
        if lower.contains("api key") {
            methods.push("api_key".to_string());
        }
        return CliAuth { state: "signed_in", methods };
    }
    CliAuth { state: "unknown", methods: vec![] }
}

// ─── Execution ───────────────────────────────────────────────────────────────────────────────

/// One message transcript as the CLI's prompt (stdin).
pub fn transcript(messages: &[Message]) -> String {
    if let [only] = messages {
        if only.role == "user" {
            return only.content.clone();
        }
    }
    messages.iter().map(|m| format!("{}: {}", if m.role == "user" { "User" } else { "Assistant" }, m.content)).collect::<Vec<_>>().join("\n\n")
}

/// An empty, private folder that is removed when dropped. The CLI's working root and (for Claude Code)
/// its HOME, so it never starts in, or is pointed at, a folder with BillieWeather data.
pub struct Scratch(pub PathBuf);

impl Scratch {
    pub fn new() -> AiResult<Scratch> {
        use std::os::unix::fs::DirBuilderExt;
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("billieweather-dev-ai-{}-{nanos}-{n}", std::process::id()));
        std::fs::DirBuilder::new().mode(0o700).create(&path).map_err(|_| AiError::new("unknown", "no scratch folder"))?;
        Ok(Scratch(path))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Dialect {
    /// `claude -p --output-format stream-json --include-partial-messages`
    Claude,
    /// `codex exec --json`
    Codex,
}

pub struct CliRun {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    /// HOME for the child (Claude Code: the scratch folder; Codex: the real one, where its own sign-in lives).
    pub home: PathBuf,
    pub cwd: PathBuf,
    pub stdin: String,
    pub dialect: Dialect,
    /// Secrets passed in `env`, so they can be removed from any diagnostic text.
    pub secret: Option<String>,
    /// Seatbelt confinement: the config and the generated profile. Always set for real runs.
    pub sandbox: Option<(super::sandbox::SandboxConfig, String)>,
}

/// Parses the CLI's JSON lines into deltas and one terminal outcome.
#[derive(Default)]
pub struct LineParser {
    pub text: String,
    pub usage: Option<Usage>,
    streamed: bool,
    error_hint: Option<String>,
    pub outcome: Option<AiResult<()>>,
}

impl LineParser {
    pub fn line(&mut self, dialect: Dialect, line: &str, on_delta: DeltaSink<'_>, secret: Option<&str>) {
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else { return };
        match dialect {
            Dialect::Claude => self.claude(&value, on_delta, secret),
            Dialect::Codex => self.codex(&value, on_delta, secret),
        }
    }

    fn emit(&mut self, text: &str, on_delta: DeltaSink<'_>) {
        if !text.is_empty() {
            self.text.push_str(text);
            on_delta(text);
        }
    }

    fn claude(&mut self, value: &Value, on_delta: DeltaSink<'_>, secret: Option<&str>) {
        match value.get("type").and_then(Value::as_str) {
            Some("stream_event") => {
                let event = value.get("event").unwrap_or(&Value::Null);
                if event.get("type").and_then(Value::as_str) == Some("content_block_delta") && event.pointer("/delta/type").and_then(Value::as_str) == Some("text_delta") {
                    if let Some(text) = event.pointer("/delta/text").and_then(Value::as_str) {
                        self.streamed = true;
                        self.emit(text, on_delta);
                    }
                }
            }
            Some("assistant") => {
                if let Some(error) = value.get("error").and_then(Value::as_str) {
                    self.error_hint = Some(error.to_string());
                } else if !self.streamed {
                    let blocks = value.pointer("/message/content").and_then(Value::as_array).cloned().unwrap_or_default();
                    for block in blocks.iter().filter(|b| b.get("type").and_then(Value::as_str) == Some("text")) {
                        if let Some(text) = block.get("text").and_then(Value::as_str) {
                            self.emit(text, on_delta);
                        }
                    }
                }
            }
            Some("result") => {
                let usage = value.get("usage").map(|u| Usage { input_tokens: u.get("input_tokens").and_then(Value::as_u64), output_tokens: u.get("output_tokens").and_then(Value::as_u64) });
                self.usage = usage.filter(|u| !u.is_empty());
                let is_error = value.get("is_error").and_then(Value::as_bool).unwrap_or(true);
                let subtype = value.get("subtype").and_then(Value::as_str).unwrap_or("");
                let result = value.get("result").and_then(Value::as_str).unwrap_or("");
                self.outcome = Some(if !is_error && subtype == "success" {
                    if self.text.is_empty() && !result.is_empty() {
                        let result = result.to_string();
                        self.emit(&result, on_delta);
                    }
                    Ok(())
                } else if subtype.starts_with("error_max") {
                    Err(AiError::new("incomplete", "Claude Code stopped at a limit"))
                } else {
                    let hint = self.error_hint.clone().unwrap_or_default();
                    Err(classify_text(&format!("{hint} {result}"), &redact(if result.is_empty() { &hint } else { result }, secret)))
                });
            }
            _ => {}
        }
    }

    fn codex(&mut self, value: &Value, on_delta: DeltaSink<'_>, secret: Option<&str>) {
        match value.get("type").and_then(Value::as_str) {
            Some("item.completed") => {
                let item = value.get("item").unwrap_or(&Value::Null);
                if item.get("type").and_then(Value::as_str) == Some("agent_message") {
                    if let Some(text) = item.get("text").and_then(Value::as_str) {
                        if !self.text.is_empty() && !text.is_empty() {
                            self.emit("\n\n", on_delta);
                        }
                        self.emit(text, on_delta);
                    }
                }
            }
            Some("turn.completed") => {
                let usage = value.get("usage").map(|u| Usage { input_tokens: u.get("input_tokens").and_then(Value::as_u64), output_tokens: u.get("output_tokens").and_then(Value::as_u64) });
                self.usage = usage.filter(|u| !u.is_empty());
                self.outcome = Some(Ok(()));
            }
            Some("turn.failed") => {
                let message = value.pointer("/error/message").and_then(Value::as_str).unwrap_or("Codex reported a failed turn");
                self.outcome = Some(Err(classify_text(message, &redact(message, secret))));
            }
            Some("error") => {
                // Also sent for transient reconnects; it only decides the outcome if no turn completes.
                if let Some(message) = value.get("message").and_then(Value::as_str) {
                    self.error_hint = Some(message.to_string());
                }
            }
            _ => {}
        }
    }

    fn fallback_error(&self, stderr: &str, secret: Option<&str>) -> AiError {
        let hint = self.error_hint.clone().unwrap_or_default();
        let text = if hint.is_empty() { stderr.trim().lines().last().unwrap_or("").to_string() } else { hint };
        if text.is_empty() {
            AiError::new("incomplete", "the CLI exited before it finished an answer")
        } else {
            let error = classify_text(&text, &redact(&text, secret));
            if error.code == "provider_unavailable" { AiError { code: "incomplete", detail: error.detail } } else { error }
        }
    }
}

/// Runs the CLI once: prompt on stdin, JSON lines on stdout. Cancellation or the deadline kills it.
pub async fn run(spec: CliRun, signal: watch::Receiver<bool>, deadline: Duration, on_delta: DeltaSink<'_>) -> AiResult<StreamResult> {
    let mut cmd = match &spec.sandbox {
        Some((config, profile)) => {
            let (launcher, args) = super::sandbox::wrap(config, profile, &spec.program, &spec.args);
            let mut cmd = command_as(&launcher, &spec.program, &spec.home, &spec.cwd);
            cmd.args(args);
            cmd
        }
        None => {
            let mut cmd = command(&spec.program, &spec.home, &spec.cwd);
            cmd.args(&spec.args);
            cmd
        }
    };
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for (key, value) in &spec.env {
        cmd.env(key, value);
    }
    let mut child = cmd.spawn().map_err(|_| AiError::new("provider_unavailable", "the CLI could not be started"))?;
    let mut stdin = child.stdin.take();
    let stdout = child.stdout.take().ok_or_else(|| AiError::code("unknown"))?;
    let mut stderr = child.stderr.take().ok_or_else(|| AiError::code("unknown"))?;
    let stderr_task = tokio::spawn(async move {
        let mut buffer = Vec::new();
        let mut chunk = [0u8; 4096];
        while let Ok(n) = stderr.read(&mut chunk).await {
            if n == 0 {
                break;
            }
            buffer.extend_from_slice(&chunk[..n]);
            if buffer.len() > 32 * 1024 {
                buffer.drain(..buffer.len() - 16 * 1024);
            }
        }
        String::from_utf8_lossy(&buffer).into_owned()
    });
    let secret = spec.secret.clone();
    let dialect = spec.dialect;
    let input = spec.stdin.clone();
    let mut parser = LineParser::default();
    let work = async {
        if let Some(mut pipe) = stdin.take() {
            pipe.write_all(input.as_bytes()).await.map_err(|_| AiError::new("provider_unavailable", "the CLI closed its input"))?;
            pipe.shutdown().await.ok();
            drop(pipe);
        }
        let mut reader = BufReader::new(stdout);
        let mut line = Vec::new();
        loop {
            line.clear();
            let n = (&mut reader).take(MAX_LINE as u64).read_until(b'\n', &mut line).await.map_err(|_| AiError::new("incomplete", "the CLI output stopped"))?;
            if n == 0 {
                break;
            }
            parser.line(dialect, &String::from_utf8_lossy(&line), on_delta, secret.as_deref());
            if parser.outcome.is_some() {
                break;
            }
        }
        Ok::<(), AiError>(())
    };
    let outcome = guarded(signal, deadline, work).await;
    if let Err(error) = outcome {
        let _ = child.kill().await;
        stderr_task.abort();
        return Err(error);
    }
    let status = match tokio::time::timeout(Duration::from_secs(5), child.wait()).await {
        Ok(Ok(status)) => Some(status),
        _ => {
            let _ = child.kill().await;
            None
        }
    };
    let stderr_text = tokio::time::timeout(Duration::from_secs(1), stderr_task).await.ok().and_then(Result::ok).unwrap_or_default();
    match parser.outcome.take() {
        Some(Ok(())) => Ok(StreamResult { text: parser.text, usage: parser.usage, request_id: None }),
        Some(Err(error)) => Err(error),
        None => {
            let _ = status;
            Err(parser.fallback_error(&stderr_text, secret.as_deref()))
        }
    }
}

// ─── Argument builders ──────────────────────────────────────────────────────────────────────

/// `claude --bare -p`: API-key-only auth (OAuth and Keychain are never read, per `claude --help`), no
/// tools, no MCP, no slash commands, no session files.
pub fn claude_args(model: &str, system_prompt_file: &Path) -> Vec<String> {
    let mut args: Vec<String> = [
        "--bare", "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--tools", "", "--strict-mcp-config",
        "--no-session-persistence", "--disable-slash-commands",
    ]
    .map(String::from)
    .to_vec();
    args.push("--system-prompt-file".into());
    args.push(system_prompt_file.to_string_lossy().into_owned());
    if !model.is_empty() && model != "default" {
        args.push("--model".into());
        args.push(model.into());
    }
    args
}

/// Codex features that reach outside the prompt (shell, browser, computer use, apps, plugins).
pub const CODEX_DISABLE: [&str; 11] = ["shell_tool", "unified_exec", "shell_snapshot", "browser_use", "browser_use_external", "in_app_browser", "computer_use", "apps", "plugins", "remote_plugin", "code_mode_host"];

/// Features that must be switchable off for Codex to run here: its shell and its app connectors.
pub const CODEX_REQUIRED_OFF: [&str; 3] = ["shell_tool", "unified_exec", "apps"];

/// `codex features list` → the names this version knows (so `--disable` never fails on an unknown one).
pub fn parse_codex_features(text: &str) -> Vec<String> {
    text.lines().filter_map(|l| l.split_whitespace().next()).filter(|w| w.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')).map(String::from).collect()
}

/// `codex exec` in a read-only sandbox, outside any repository, without session files, user config or
/// rules, with web search and every tool feature this version can disable turned off. Prompt from stdin.
pub fn codex_args(model: &str, cwd: &Path, known_features: &[String]) -> Vec<String> {
    let mut args: Vec<String> = ["exec", "--json", "--color", "never", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--ignore-rules"].map(String::from).to_vec();
    args.push("-C".into());
    args.push(cwd.to_string_lossy().into_owned());
    args.push("-c".into());
    args.push("web_search=\"disabled\"".into());
    for feature in CODEX_DISABLE.iter().filter(|f| known_features.iter().any(|k| k == *f)) {
        args.push("--disable".into());
        args.push((*feature).into());
    }
    if !model.is_empty() && model != "default" {
        args.push("-m".into());
        args.push(model.into());
    }
    args.push("-".into());
    args
}
