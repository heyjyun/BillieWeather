//! macOS Seatbelt (`sandbox-exec`) confinement for the local CLI agents.
//!
//! Each CLI run gets a generated profile:
//! - Files are an allowlist. Reads: system folders, the CLI's own install tree, its own config folder
//!   and the run's scratch folder. Writes: only the config folder and the scratch folder. Everything else
//!   (the home folder included) is unreadable. Only `stat`-style metadata stays readable, which programs
//!   need to resolve paths; directory listings and file contents are not.
//! - Every BillieWeather data location, the Keychain files and ~/Documents, ~/Desktop and ~/Downloads
//!   are also denied explicitly, after the allows, so no allowed tree can reach them.
//! - Network: outbound TCP to port 443 (and DNS via mDNSResponder) only, which is what the CLIs need to
//!   reach their own provider. Seatbelt cannot filter by host name, so any HTTPS host is reachable;
//!   loopback, other ports, listening and inbound are denied.
//!
//! `self_check` proves the profile works on this Mac before a CLI may run: under the same generated
//! profile, reading a file outside the allowlist and reading the app's data folder must fail, and
//! reading a scratch file must succeed.
use super::common::{AiError, AiResult};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

pub const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

/// Where the profile comes from on this Mac. Tests substitute the paths.
#[derive(Clone, Debug)]
pub struct SandboxConfig {
    pub exec: PathBuf,
    pub home: PathBuf,
    /// The running app's own data folders (`app_config_dir`), resolved at runtime.
    pub data_dirs: Vec<PathBuf>,
    /// Tests only: extra writable folders (to collect what a fake CLI saw).
    pub extra_rw: Vec<PathBuf>,
}

impl SandboxConfig {
    pub fn for_app(config_dir: &Path) -> SandboxConfig {
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
        SandboxConfig { exec: PathBuf::from(SANDBOX_EXEC), home, data_dirs: vec![config_dir.to_path_buf()], extra_rw: vec![] }
    }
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

/// Folders the CLI may read: its install tree, never the home folder or anything above it.
pub fn install_tree(program: &Path, home: &Path) -> Vec<PathBuf> {
    let mut trees = Vec::new();
    if let Some(dir) = program.parent() {
        trees.push(dir.to_path_buf());
    }
    if let Ok(resolved) = std::fs::canonicalize(program) {
        if let Some(dir) = resolved.parent() {
            trees.push(dir.to_path_buf());
            // `<package>/bin/<tool>`: the package root holds its resources.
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

/// The SBPL profile for one run of `program` with working folder `scratch` and its own `config_dir`.
pub fn profile(config: &SandboxConfig, program: &Path, config_dir: Option<&Path>, scratch: &Path) -> AiResult<String> {
    let mut read: Vec<String> = ["/usr", "/bin", "/sbin", "/System", "/Library/Apple", "/Library/Preferences", "/private/etc", "/private/var/db/timezone", "/private/var/db/dyld", "/dev", "/opt/homebrew"]
        .iter()
        .map(|p| format!("(subpath \"{p}\")"))
        .collect();
    read.extend(["/", "/etc", "/var", "/tmp"].iter().map(|p| format!("(literal \"{p}\")")));
    for tree in install_tree(program, &config.home) {
        read.push(format!("(subpath {})", quoted(&tree)?));
    }
    let mut write = vec![format!("(subpath {})", quoted(&real(scratch))?)];
    if let Some(dir) = config_dir {
        write.push(format!("(subpath {})", quoted(&real(dir))?));
    }
    for dir in &config.extra_rw {
        write.push(format!("(subpath {})", quoted(&real(dir))?));
    }
    let mut deny: Vec<String> = Vec::new();
    for path in denied_paths(config) {
        deny.push(format!("(subpath {})", quoted(&path)?));
    }
    for pattern in denied_patterns(config) {
        deny.push(format!("(regex #\"{pattern}\")"));
    }
    Ok(format!(
        "(version 1)\n\
         (allow default)\n\
         ; files: allowlist\n\
         (deny file-read* file-write*)\n\
         (allow file-read-metadata)\n\
         (allow file-read*\n  {}\n)\n\
         (allow file-read* file-write* (literal \"/dev/null\") (literal \"/dev/tty\") (literal \"/dev/dtracehelper\") (subpath \"/dev/fd\"))\n\
         (allow file-read* file-write*\n  {}\n)\n\
         ; network: HTTPS to the CLI's provider and DNS only\n\
         (deny network*)\n\
         (allow network-outbound (remote tcp \"*:443\") (literal \"/private/var/run/mDNSResponder\"))\n\
         ; BillieWeather data, Keychain files and personal folders: never, whatever was allowed above\n\
         (deny file-read* file-write*\n  {}\n)\n",
        read.join("\n  "),
        write.join("\n  "),
        deny.join("\n  ")
    ))
}

/// `sandbox-exec -p <profile> <program> <args…>`
pub fn wrap(config: &SandboxConfig, profile: &str, program: &Path, args: &[String]) -> (PathBuf, Vec<String>) {
    let mut wrapped = vec!["-p".to_string(), profile.to_string(), program.to_string_lossy().into_owned()];
    wrapped.extend(args.iter().cloned());
    (config.exec.clone(), wrapped)
}

/// `/bin/cat path` under the profile. Output is kept only for `keep_output` (the scratch file); for
/// files that must be denied it goes nowhere, so even a failing sandbox leaks nothing.
async fn run_cat(config: &SandboxConfig, profile: &str, path: &Path, cwd: &Path, keep_output: bool) -> Option<(bool, String)> {
    let cat = Path::new("/bin/cat");
    let (exec, args) = wrap(config, profile, cat, &[path.to_string_lossy().into_owned()]);
    let child = tokio::process::Command::new(exec)
        .args(args)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(if keep_output { Stdio::piped() } else { Stdio::null() })
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let output = tokio::time::timeout(Duration::from_secs(3), child.wait_with_output()).await.ok()?.ok()?;
    Some((output.status.success(), String::from_utf8_lossy(&output.stdout).into_owned()))
}

/// Proves on this Mac that the generated profile confines a process. `Err` holds the reason shown to the
/// developer; a CLI agent is then detection only.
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
    let profile = profile(config, Path::new("/bin/cat"), config_dir, &scratch.0).map_err(|e| e.detail.unwrap_or_default())?;
    for path in denied_paths(config) {
        if !profile.contains(&format!("(subpath \"{}\")", path.display())) {
            return Err("the sandbox profile is missing a BillieWeather data location".into());
        }
    }
    match run_cat(config, &profile, &allowed, &scratch.0, true).await {
        Some((true, text)) if text == "allowed" => {}
        _ => return Err("the macOS sandbox did not run a confined test process.".into()),
    }
    if !matches!(run_cat(config, &profile, &denied, &scratch.0, false).await, Some((false, _))) {
        return Err("the macOS sandbox did not block a file outside its allowlist.".into());
    }
    for dir in &config.data_dirs {
        if let Some(file) = std::fs::read_dir(dir).ok().and_then(|mut entries| entries.find_map(|e| e.ok().map(|e| e.path()).filter(|p| p.is_file()))) {
            if !matches!(run_cat(config, &profile, &file, &scratch.0, false).await, Some((false, _))) {
                return Err("the macOS sandbox did not block BillieWeather's data folder.".into());
            }
        }
    }
    Ok(())
}
