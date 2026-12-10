# Shared checks for a Stable (com.billieweather.client) bundle. Sourced by ops/release-build.sh and
# ops/install-stable.sh. Uses only tools macOS ships with. Each function prints one line per problem and
# returns non-zero when the bundle must not be released or installed.
#
# Why: Stable 0.9.0 build 179 (2026-11-28) was built outside the release script with localhost servers and
# signed people into Development. A Stable artifact must never contain a development endpoint, a
# development database identifier, or a database host at all.

# Fixed strings that must not appear anywhere in a Stable bundle (binary and resources).
STABLE_FORBIDDEN=(
  "localhost:3000" "localhost:8100" "localhost:1420" "127.0.0.1:3000" "127.0.0.1:8100"
  "odd-firefly" "ep-old-surf" "billieweather_development" "billie_development_owner"
  "billieweather-development" "neon.tech" "BILLIE_ALLOW_LOCAL_SERVERS"
)

# True (exit 0) when $HOME has never held the real Stable app or its data. This is the isolation
# guarantee a build or test environment depends on, and it is keyed on $HOME, not on machine identity
# or hostname — nothing in this repo checks which physical Mac a build runs on. A second local macOS
# user account on the same Mac satisfies this exactly as well as a second physical Mac, because macOS
# gives each local user their own $HOME and, by default, no read access to another user's (owner
# decision 2026-12-04: a second physical Mac is no longer required — docs/dual-mac/SINGLE_MAC_BUILD_USER.md).
# Covered by test/lib/stable_guard_test.rb, which proves this is $HOME-scoped by swapping $HOME to a
# synthetic directory rather than by relying on the state of any real machine.
stable_home_independent() {
  [[ ! -e "$HOME/Library/Application Support/com.billieweather.client/billieweather.db" ]]
}

# $1 app bundle → problems on stdout, status 1 if any
stable_scan_bundle() {
  local app="$1" bad=0 pattern hits
  for pattern in "${STABLE_FORBIDDEN[@]}"; do
    hits="$(grep -rlaF -- "$pattern" "$app/Contents" 2>/dev/null | sed "s#^$app/##" | head -3 | tr '\n' ' ')"
    if [[ -n "$hits" ]]; then echo "forbidden '$pattern' in $hits"; bad=1; fi
  done
  return $bad
}

# $1 dist folder (the Vite output that is embedded in the binary, compressed) → same contract
stable_scan_dist() {
  local dist="$1" bad=0 pattern hits
  [[ -d "$dist" ]] || { echo "no frontend build at $dist"; return 1; }
  for pattern in "${STABLE_FORBIDDEN[@]}"; do
    hits="$(grep -rlaF -- "$pattern" "$dist" 2>/dev/null | head -3 | tr '\n' ' ')"
    if [[ -n "$hits" ]]; then echo "forbidden '$pattern' in frontend $hits"; bad=1; fi
  done
  return $bad
}

# $1 app bundle, $2 expected source revision, $3 api origin, $4 identity origin.
# Asks the binary what it would use (--billie-identity opens no window, database or keychain).
stable_check_identity() {
  local app="$1" rev="$2" api="$3" identity="$4" report
  local problems
  report="$("$app/Contents/MacOS/billieweather" --billie-identity 2>/dev/null)" || { echo "the binary did not answer --billie-identity"; return 1; }
  problems="$(/usr/bin/osascript -l JavaScript - "$report" "$rev" "$api" "$identity" <<'JS'
function run(argv) {
  const [text, rev, api, identity] = argv; const r = JSON.parse(text); const problems = [];
  if (r.identifier !== "com.billieweather.client" || r.bundleIdentifier !== "com.billieweather.client") problems.push("identifier is " + r.identifier + "/" + r.bundleIdentifier);
  if (r.debug) problems.push("debug build");
  if (r.refusal) problems.push("the app refuses to start: " + r.refusal);
  if (r.devUrl) problems.push("a Stable build must not carry a devUrl");
  if (rev && r.sourceRevision !== rev) problems.push("embedded revision " + r.sourceRevision + " is not " + rev);
  const allowed = ["'self'", "ipc:", "http://ipc.localhost", api, identity];
  const extra = r.connect.filter((s) => !allowed.includes(s));
  if (extra.length) problems.push("connects to " + extra.join(" "));
  for (const origin of [api, identity]) if (!r.connect.includes(origin)) problems.push("does not connect to " + origin);
  return problems.join("\n");
}
JS
)" || { echo "could not read the identity report"; return 1; }
  [[ -z "$problems" ]] || { echo "$problems"; return 1; }
}

# $1 backups folder (~/BillieWeather-Backups), $2 "app" to require a restorable app bundle → prints the newest
# Stable backup folder made by ops/install-stable.sh's backup_now, or nothing (status 1). That folder also holds
# production/ database dumps and other directories that change often, so "newest by mtime" is not a Stable
# backup: only <YYYYMMDD-HHMMSS>-<version>[-label] folders with backup.json count, newest by their timestamp
# name, and the aside copies a rollback keeps (-replaced-by-rollback) never do. Covered by ops/test_stable_backups.py.
stable_latest_backup() {
  local dir="$1" need_app="${2:-}" name
  [[ -d "$dir" ]] || return 1
  while IFS= read -r name; do
    [[ "$name" =~ ^[0-9]{8}-[0-9]{6}- && "$name" != *-replaced-by-rollback ]] || continue
    [[ -d "$dir/$name" && ! -L "$dir/$name" && -f "$dir/$name/backup.json" ]] || continue
    [[ -z "$need_app" || -d "$dir/$name/BillieWeather.app" ]] || continue
    echo "$dir/$name"; return 0
  done < <(ls -1 "$dir" 2>/dev/null | LC_ALL=C sort -r)
  return 1
}
