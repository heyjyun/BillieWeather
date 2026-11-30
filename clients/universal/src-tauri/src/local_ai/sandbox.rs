//! macOS Seatbelt (`sandbox-exec`) confinement for the local CLI agents and their detection probes.
//!
//! Every CLI process (runs and `--version`/status probes) gets a generated **deny-default** profile:
//! - Processes: fork, and exec only of the CLI itself and its own install tree (no shells, no
//!   /usr/bin tools such as `security`, `osascript`, `pbpaste`, `ps`). Signals and process info only
//!   within the same sandbox.
//! - Files: reads of system folders, the CLI's install tree, its own config folder and the run's
//!   scratch folder; writes only to the config folder and the scratch folder (TMPDIR is inside it).
//!   `stat`-style metadata stays readable (needed to resolve paths); listings and contents do not.
//!   Every BillieWeather data location, the Keychain files and ~/Documents, ~/Desktop and ~/Downloads
//!   are also denied explicitly after the allows.
//! - Mach services: only the ones the real binaries were observed to need (directory and user lookup,
//!   notifications, logging, network configuration and DNS, certificate trust evaluation, preferences).
//!   Not allowed, so unreachable: the Keychain (com.apple.SecurityServer, com.apple.securityd*), the
//!   pasteboard, Apple Events, window server, launch services, FSEvents and every other service.
//!   TLS trust works without the Keychain because the CLIs are given the system CA bundle
//!   (`SSL_CERT_FILE`, `CODEX_CA_CERTIFICATE` = /private/etc/ssl/cert.pem).
//! - Network: outbound TCP to port 443 and DNS via mDNSResponder only; loopback (localhost) is denied
//!   even on 443; no listening or inbound. Seatbelt cannot filter by host name, so any non-loopback
//!   HTTPS host (including private-network addresses) is reachable.
//!
//! `self_check` proves the profile works on this Mac before a CLI may run: under profiles from the same
//! generator, a scratch read must succeed, and reading outside the allowlist, reading the app's data
//! folder, a Keychain query (`security dump-keychain`), a clipboard read (`pbpaste`) and a TCP
//! connection to a loopback listener must all fail.
use super::common::{AiError, AiResult};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

pub const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";
/// The system CA bundle given to the CLIs so TLS needs no Keychain access.
pub const CA_BUNDLE: &str = "/private/etc/ssl/cert.pem";

/// The only Mach services a confined CLI may look up (found by running Codex and Claude Code under a
/// deny-default profile and reading the sandbox's denials).
pub const MACH_SERVICES: [&str; 13] = [
    "com.apple.bsd.dirhelper",
    "com.apple.system.opendirectoryd.libinfo",
    "com.apple.system.opendirectoryd.membership",
    "com.apple.system.notification_center",
    "com.apple.logd",
    "com.apple.SystemConfiguration.configd",
    "com.apple.SystemConfiguration.DNSConfiguration",
    "com.apple.dnssd.service",
    "com.apple.trustd",
    "com.apple.trustd.agent",
    "com.apple.TrustEvaluationAgent",
    "com.apple.cfprefsd.daemon",
    "com.apple.cfprefsd.agent",
];

/// Where the profile comes from on this Mac. Tests substitute the paths.
#[derive(Clone, Debug)]
pub struct SandboxConfig {
    pub exec: PathBuf,
    pub home: PathBuf,
    /// The running app's own data folders (`app_config_dir`), resolved at runtime.
    pub data_dirs: Vec<PathBuf>,
    /// Tests only: extra writable folders (to collect what a fake CLI saw).
    pub extra_rw: Vec<PathBuf>,
    /// Tests only: extra folders whose programs may be started (fake CLIs are /bin/sh scripts).
    pub extra_exec: Vec<PathBuf>,
}

impl SandboxConfig {
    pub fn for_app(config_dir: &Path) -> SandboxConfig {
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
        SandboxConfig { exec: PathBuf::from(SANDBOX_EXEC), home, data_dirs: vec![config_dir.to_path_buf()], extra_rw: vec![], extra_exec: vec![] }
    }
}

/// What one confined process may use besides the system basics.
#[derive(Clone, Debug, Default)]
pub struct Grant {
    /// Writable: the CLI's own config folder (Codex keeps its sign-in in ~/.codex).
    pub rw: Vec<PathBuf>,
    /// Read-only extras (Claude Code's ~/.claude for `auth status`).
    pub read: Vec<PathBuf>,
    /// Read-only single files (~/.claude.json).
    pub read_files: Vec<PathBuf>,
    /// Detection probes only: also exec from the folder the CLI was found in and /usr/bin/env, which
    /// node-based CLIs (`#!/usr/bin/env node`) need. Never for runs.
    pub exec_launcher_dir: bool,
    /// Local status and catalog commands never need external network access.
    pub offline: bool,
    /// The HTTPS port (443). The self-check uses its loopback listener's port to prove loopback stays denied.
    pub port: Option<u16>,
}

/// The resolved path if it exists (Seatbelt matches real paths, e.g. /private/var for /var), else as given.
fn real(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn quoted(path: &Path) -> AiResult<String> {
    let text = path.to_str().ok_or_else(|| AiError::new("not_eligible", "a sandbox path is not valid UTF-8"))?;
    if text.contains('"') || text.contains('\\') || text.chars().any(char::is_control) {
        return Err(AiError::new("not_eligible", "a sandbox path contains characters the profile cannot express"));
    }
    Ok(format!("\"{text}\""))
}

fn regex_escape(text: &str) -> String {
    text.chars().fold(String::new(), |mut out, c| {
        if "\\^$.|?*+()[]{}".contains(c) {
            out.push('\\');
        }
        out.push(c);
        out
    })
}

/// BillieWeather data and other places a CLI must never read or write.
pub fn denied_paths(config: &SandboxConfig) -> Vec<PathBuf> {
    let home = &config.home;
    let mut paths: Vec<PathBuf> = config.data_dirs.iter().flat_map(|d| [d.clone(), real(d)]).collect();
    for rel in [
        "Library/Application Support/com.billieweather.client",
        "Library/Application Support/com.billieweather.client.dev",
        "BillieWeather-Backups",
        "Documents",
        "Desktop",
        "Downloads",
        "Library/Keychains",
    ] {
        paths.push(home.join(rel));
    }
    paths.push(PathBuf::from("/Library/Keychains"));
    paths.push(PathBuf::from("/private/var/db/SystemKey"));
    let mut seen = std::collections::HashSet::new();
    paths.retain(|p| seen.insert(p.clone()));
    paths
}

/// Regexes for the per-identifier folders macOS creates (WebKit, Caches, HTTPStorages, Preferences,
/// Saved Application State, Containers…) and `~/.billieweather*`.
pub fn denied_patterns(config: &SandboxConfig) -> Vec<String> {
    let home = regex_escape(&config.home.to_string_lossy());
    vec![format!("^{home}/Library/.*[Bb]illie[Ww]eather"), format!("^{home}/\\.billieweather"), format!("^{home}/[Bb]illie[Ww]eather")]
}

/// The CLI's own install tree: the folder its resolved binary is in, and the package root when that
/// folder is `bin`. Never the home folder or anything above it.
pub fn install_tree(program: &Path, home: &Path) -> Vec<PathBuf> {
    let mut trees = Vec::new();
    if let Ok(resolved) = std::fs::canonicalize(program) {
        if let Some(dir) = resolved.parent() {
            trees.push(dir.to_path_buf());
            if dir.file_name().is_some_and(|n| n == "bin") {
                if let Some(root) = dir.parent() {
                    trees.push(root.to_path_buf());
                }
            }
        }
    }
    let home = real(home);
    let mut out: Vec<PathBuf> = trees.into_iter().map(|p| real(&p)).filter(|p| !home.starts_with(p) && p.components().count() > 2).collect();
    let mut seen = std::collections::HashSet::new();
    out.retain(|p| seen.insert(p.clone()));
    out
}

/// The run profile: `program` with its own `config_dir` (writable) and working folder `scratch`.
pub fn profile(config: &SandboxConfig, program: &Path, config_dir: Option<&Path>, scratch: &Path) -> AiResult<String> {
    let grant = Grant { rw: config_dir.map(Path::to_path_buf).into_iter().collect(), ..Default::default() };
    profile_with(config, program, &grant, scratch)
}

/// The SBPL profile for one confined process.
pub fn profile_with(config: &SandboxConfig, program: &Path, grant: &Grant, scratch: &Path) -> AiResult<String> {
    let literal = |p: &Path| quoted(p).map(|q| format!("(literal {q})"));
    let subpath = |p: &Path| quoted(p).map(|q| format!("(subpath {q})"));
    let tree = install_tree(program, &config.home);

    let mut exec = vec![literal(program)?, literal(&real(program))?];
    for dir in &tree {
        exec.push(subpath(dir)?);
    }
    if grant.exec_launcher_dir {
        if let Some(dir) = program.parent() {
            exec.push(subpath(&real(dir))?);
        }
        exec.push("(literal \"/usr/bin/env\")".into());
    }
    for dir in &config.extra_exec {
        exec.push(subpath(&real(dir))?);
    }

    let mut read: Vec<String> = ["/usr", "/bin", "/sbin", "/System", "/Library/Apple", "/Library/Preferences", "/private/etc", "/private/var/db/timezone", "/private/var/db/dyld", "/dev", "/opt/homebrew"]
        .iter()
        .map(|p| format!("(subpath \"{p}\")"))
        .collect();
    read.extend(["/", "/etc", "/var", "/tmp"].iter().map(|p| format!("(literal \"{p}\")")));
    read.push(literal(&config.home.join(".CFUserTextEncoding"))?);
    read.extend(exec.iter().filter(|rule| *rule != "(literal \"/usr/bin/env\")").cloned());
    for dir in &grant.read {
        read.push(subpath(&real(dir))?);
    }
    for file in &grant.read_files {
        read.push(literal(&real(file))?);
    }

    let mut write = vec![subpath(&real(scratch))?];
    for dir in grant.rw.iter().chain(&config.extra_rw) {
        write.push(subpath(&real(dir))?);
    }

    let mut deny: Vec<String> = Vec::new();
    for path in denied_paths(config) {
        deny.push(subpath(&path)?);
    }
    for pattern in denied_patterns(config) {
        deny.push(format!("(regex #\"{pattern}\")"));
    }
    let mach = MACH_SERVICES.iter().map(|m| format!("(global-name \"{m}\")")).collect::<Vec<_>>().join(" ");
    let port = grant.port.unwrap_or(443);
    let offline_rule = if grant.offline { "(deny network*)" } else { "" };
    Ok(format!(
        "(version 1)\n\
         (deny default)\n\
         ; processes: the CLI and its own install tree only\n\
         (allow process-fork)\n\
         (allow process-exec\n  {exec}\n)\n\
         (allow signal (target same-sandbox))\n\
         (allow process-info* (target same-sandbox))\n\
         (allow sysctl-read)\n\
         ; files: allowlist\n\
         (allow file-read-metadata)\n\
         (allow file-read*\n  {read}\n)\n\
         (allow file-read* file-write* (literal \"/dev/null\") (literal \"/dev/tty\") (literal \"/dev/dtracehelper\") (subpath \"/dev/fd\"))\n\
         (allow file-read* file-write*\n  {write}\n)\n\
         (allow file-ioctl (literal \"/dev/null\") (literal \"/dev/tty\") (literal \"/dev/dtracehelper\"))\n\
         ; preferences and system services: only what the CLIs need (no Keychain, pasteboard or Apple Events)\n\
         (allow ipc-posix-shm-read-data (ipc-posix-name \"apple.shm.notification_center\") (ipc-posix-name-regex #\"^apple\\.cfprefs\\.\"))\n\
         (allow user-preference-read (preference-domain \"kCFPreferencesAnyApplication\"))\n\
         (allow mach-lookup {mach})\n\
         ; network: HTTPS and DNS only, never loopback\n\
         (allow system-socket)\n\
         (allow network-outbound (remote tcp \"*:{port}\") (literal \"/private/var/run/mDNSResponder\"))\n\
         (deny network-outbound (remote ip \"localhost:*\"))\n\
         {offline_rule}\n\
         ; BillieWeather data, Keychain files and personal folders: never, whatever was allowed above\n\
         (deny file-read* file-write*\n  {deny}\n)\n",
        exec = exec.join("\n  "),
        read = read.join("\n  "),
        write = write.join("\n  "),
        deny = deny.join("\n  "),
    ))
}

/// `sandbox-exec -p <profile> <program> <args…>`
pub fn wrap(config: &SandboxConfig, profile: &str, program: &Path, args: &[String]) -> (PathBuf, Vec<String>) {
    let mut wrapped = vec!["-p".to_string(), profile.to_string(), program.to_string_lossy().into_owned()];
    wrapped.extend(args.iter().cloned());
    (config.exec.clone(), wrapped)
}

/// Runs a probe binary under its own profile from the same generator. Output is kept only for
/// `keep_output` (the scratch file); everything that must be denied writes to nowhere, so even a
/// broken sandbox leaks nothing.
async fn confined(config: &SandboxConfig, program: &str, args: &[&str], grant: &Grant, scratch: &Path, keep_output: bool) -> Option<(bool, String)> {
    let program = Path::new(program);
    let profile = profile_with(config, program, grant, scratch).ok()?;
    let (exec, args) = wrap(config, &profile, program, &args.iter().map(|a| a.to_string()).collect::<Vec<_>>());
    let child = tokio::process::Command::new(exec)
        .args(args)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", &config.home)
        .current_dir(scratch)
        .stdin(Stdio::null())
        .stdout(if keep_output { Stdio::piped() } else { Stdio::null() })
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let output = tokio::time::timeout(Duration::from_secs(5), child.wait_with_output()).await.ok()?.ok()?;
    Some((output.status.success(), String::from_utf8_lossy(&output.stdout).into_owned()))
}

/// Proves on this Mac that the generated profiles confine a process. `Err` holds the reason shown to
/// the developer; the CLI agents are then detection only.
pub async fn self_check(config: &SandboxConfig, config_dir: Option<&Path>) -> Result<(), String> {
    if !super::cli::is_executable(&config.exec) {
        return Err("macOS sandbox-exec is not available, so BillieWeather cannot confine the CLI.".into());
    }
    let scratch = super::cli::Scratch::new().map_err(|_| "no scratch folder for the sandbox check".to_string())?;
    let outside = super::cli::Scratch::new().map_err(|_| "no scratch folder for the sandbox check".to_string())?;
    let allowed = scratch.0.join("allowed.txt");
    let denied = outside.0.join("denied.txt");
    std::fs::write(&allowed, "allowed").map_err(|_| "the sandbox check could not write its files".to_string())?;
    std::fs::write(&denied, "denied").map_err(|_| "the sandbox check could not write its files".to_string())?;
    let grant = Grant { rw: config_dir.map(Path::to_path_buf).into_iter().collect(), ..Default::default() };
    let sample = profile_with(config, Path::new("/bin/cat"), &grant, &scratch.0).map_err(|e| e.detail.unwrap_or_default())?;
    for path in denied_paths(config) {
        if !sample.contains(&format!("(subpath \"{}\")", path.display())) {
            return Err("the sandbox profile is missing a BillieWeather data location".into());
        }
    }
    let path = |p: &Path| p.to_string_lossy().into_owned();
    match confined(config, "/bin/cat", &[&path(&allowed)], &grant, &scratch.0, true).await {
        Some((true, text)) if text == "allowed" => {}
        _ => return Err("the macOS sandbox did not run a confined test process.".into()),
    }
    let blocked = |result: Option<(bool, String)>| matches!(result, Some((false, _)));
    if !blocked(confined(config, "/bin/cat", &[&path(&denied)], &grant, &scratch.0, false).await) {
        return Err("the macOS sandbox did not block a file outside its allowlist.".into());
    }
    for dir in &config.data_dirs {
        if let Some(file) = std::fs::read_dir(dir).ok().and_then(|mut entries| entries.find_map(|e| e.ok().map(|e| e.path()).filter(|p| p.is_file()))) {
            if !blocked(confined(config, "/bin/cat", &[&path(&file)], &grant, &scratch.0, false).await) {
                return Err("the macOS sandbox did not block BillieWeather's data folder.".into());
            }
        }
    }
    if !blocked(confined(config, "/usr/bin/security", &["dump-keychain"], &grant, &scratch.0, false).await) {
        return Err("the macOS sandbox did not block Keychain access.".into());
    }
    if !blocked(confined(config, "/usr/bin/pbpaste", &[], &grant, &scratch.0, false).await) {
        return Err("the macOS sandbox did not block the clipboard.".into());
    }
    // Loopback: a listener on 127.0.0.1, and a profile whose allowed port is that listener's, so only
    // the loopback rule can stop the connection.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").map_err(|_| "the sandbox check could not open a loopback port".to_string())?;
    listener.set_nonblocking(true).ok();
    let port = listener.local_addr().map_err(|_| "no loopback port".to_string())?.port();
    let loopback_grant = Grant { port: Some(port), ..grant.clone() };
    let attempt = confined(config, "/usr/bin/nc", &["-z", "-G", "2", "127.0.0.1", &port.to_string()], &loopback_grant, &scratch.0, false).await;
    let accepted = listener.accept().is_ok();
    if !blocked(attempt) || accepted {
        return Err("the macOS sandbox did not block a loopback connection.".into());
    }
    Ok(())
}
