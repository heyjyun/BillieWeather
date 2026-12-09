#!/bin/bash
# One-time root setup for BillieWeather local Production on this Mac. The owner runs it once:
#     sudo ops/local-production/bin/privileged-setup.sh            (apply)
#     sudo ops/local-production/bin/privileged-setup.sh --dry-run  (print only; also works without sudo)
# Idempotent: safe to run again, also on a new Mac mini.
#
# What it does, and nothing else:
#   1. Creates two hidden role accounts (no login shell, no home, no password), each with its own group:
#        _billiepg    runs PostgreSQL (owns pgdata; the only database superuser, via socket peer auth), the Mac agent
#                     (fencing, replication slot) and backups. Member of group _billieprod to read code and secrets.
#        _billieprod  runs Rails, Identity, workers, scheduler, OCR, the tunnel. No database superuser: it reaches the
#                     database over 127.0.0.1 with per-service SCRAM credentials only (secrets/db/<svc>.pgpass).
#   2. Adds the invoking owner ($SUDO_USER) to group _billieprod so deploys can place code the services can read but
#      not modify. The owner is not in group _billiepg.
#   3. Creates /Library/BillieWeather/production (root:_billieprod 0750) with:
#        releases, runtime    owner:_billieprod 2750   code; releases/current is the switchable release symlink
#        control              owner 0700              deploy state, migrator credentials, CLI log (owner only)
#        secrets              owner:_billieprod 2750   written by `billie-production configure` / `db-credentials`
#        pgdata               _billiepg 0700          cluster data
#        run                  _billiepg 0750          PostgreSQL socket (0700), reachable by _billiepg only
#        state, logs          _billiepg:_billieprod 2750   agent/backup state, PostgreSQL/agent logs (services read only)
#        backups              _billiepg 0700          encrypted backups and the 0700 scratch restore area
#        storage              _billieprod 2770        Active Storage files
#        home                 _billieprod 0700        HOME of the service account
#        current              root-owned symlink -> releases/current (compatibility path)
#   4. Installs fixed LaunchDaemon plists com.billieweather.prod.<service> running as the account above (postgres and
#      agent as _billiepg, the rest as _billieprod) and exec'ing .../releases/current/ops/local-production/bin/run-service.
#      launchd's stdout/stderr go to /Library/Logs/BillieWeather/prod-<service>.log: a root-owned directory (0755) with
#      files pre-created by root (root:<service group> 0660), so no service can turn launchd's root-side open into a
#      symlink write. They are installed DISABLED and are not loaded; the CLI enables them.
#   5. Installs /etc/sudoers.d/billieweather-production allowing the owner, without a password:
#        - any command as _billieprod or _billiepg (never root): cluster.sh, backups, signals
#        - launchctl bootstrap/bootout/kickstart/enable/disable/print for the exact labels above
#        - pmset -g (read only)
#      Nothing else gains root.
#   6. Power: keeps system sleep off (display may sleep), restarts after power loss, wakes on LAN.
#      FileVault stays ON. After a power loss the Mac waits at the FileVault unlock screen,
#      so local Production stays down until someone unlocks it; cloud failover covers that gap.
# BILLIE_SETUP_EMIT_DIR (dry-run only): also write the generated plists and sudoers file there for inspection.
set -euo pipefail

DRY=0; [[ "${1:-}" == "--dry-run" ]] && DRY=1
run() { echo "+ $*"; [[ $DRY == 1 ]] || "$@"; }

[[ $DRY == 1 || $EUID == 0 ]] || { echo "run with sudo" >&2; exit 1; }
OWNER="${SUDO_USER:-}"
[[ -z "$OWNER" && $DRY == 1 ]] && OWNER="$(id -un)"
[[ -n "$OWNER" && "$OWNER" != root ]] || { echo "run via sudo from the owner's account" >&2; exit 1; }
OWNER_GROUP="$(id -gn "$OWNER")"

SVC=_billieprod
PGU=_billiepg
BASE=/Library/BillieWeather/production
LOGDIR=/Library/Logs/BillieWeather
SERVICES=(postgres rails identity worker scheduler tunnel ocr agent)
account_for() { case "$1" in postgres|agent) echo $PGU ;; *) echo $SVC ;; esac; }
EMIT="${BILLIE_SETUP_EMIT_DIR:-}"; [[ $DRY == 1 ]] || EMIT=""

# 1. role accounts in the 300-399 range (dry-run remembers the ids it would take)
TAKEN=""
free_id() {
  local c
  for c in $(seq 399 -1 300); do
    case " $TAKEN " in *" $c "*) continue ;; esac
    if ! dscl . -list /Groups PrimaryGroupID | awk '{print $2}' | grep -qx "$c" &&
       ! dscl . -list /Users UniqueID | awk '{print $2}' | grep -qx "$c"; then echo "$c"; return 0; fi
  done
  return 1
}
ensure_account() {  # ensure_account <name> <real name>
  local name="$1" real="$2" gid
  gid=$(dscl . -read /Groups/"$name" PrimaryGroupID 2>/dev/null | awk '{print $2}' || true)
  if [[ -z "$gid" ]]; then
    gid="$(free_id)" || { echo "no free id in 300-399" >&2; exit 1; }
    TAKEN="$TAKEN $gid"
    run dscl . -create /Groups/"$name"
    run dscl . -create /Groups/"$name" PrimaryGroupID "$gid"
    run dscl . -create /Groups/"$name" RealName "$real"
    run dscl . -create /Groups/"$name" Password '*'
  fi
  if ! dscl . -read /Users/"$name" >/dev/null 2>&1; then
    run dscl . -create /Users/"$name"
    run dscl . -create /Users/"$name" UniqueID "$gid"
    run dscl . -create /Users/"$name" PrimaryGroupID "$gid"
    run dscl . -create /Users/"$name" UserShell /usr/bin/false
    run dscl . -create /Users/"$name" NFSHomeDirectory /var/empty
    run dscl . -create /Users/"$name" RealName "$real"
    run dscl . -create /Users/"$name" Password '*'
    run dscl . -create /Users/"$name" IsHidden 1
  fi
}
ensure_account $SVC "BillieWeather Production services"
ensure_account $PGU "BillieWeather Production PostgreSQL"
# 2. group memberships: owner and the cluster account read code/secrets via group _billieprod
for m in "$OWNER" $PGU; do
  dseditgroup -o checkmember -m "$m" $SVC >/dev/null 2>&1 || run dseditgroup -o edit -a "$m" -t user $SVC
done
# _billieprod must never be in the cluster account's group
if dscl . -read /Groups/$PGU GroupMembership 2>/dev/null | grep -qw -- "$SVC"; then
  run dseditgroup -o edit -d $SVC -t user $PGU
fi

# 3. directories
mkd() {  # mkd <dir> <owner:group> <mode>
  # Root never follows a symlink here: a service account owning a parent directory (e.g. backups/ for _billiepg)
  # could otherwise swap a child for a link to /etc/... and have root chown it on a re-run.
  # Only the top-level root-owned system links (/var, /tmp, /etc -> private/...) are accepted as parents. Owner uid 0
  # alone is not enough: a service account could hard-link a root-owned symlink into a directory it owns.
  local p="$1" parent
  untrusted_link() { [[ -L "$1" ]] && ! [[ "$(dirname "$1")" == / && "$(stat -f %u "$1")" == 0 ]]; }
  parent="$(dirname "$p")"
  while [[ "$parent" != / ]]; do
    untrusted_link "$parent" && { echo "refusing: $parent is a symlink" >&2; exit 1; }
    parent="$(dirname "$parent")"
  done
  [[ -L "$p" ]] && { echo "refusing: $p is a symlink" >&2; exit 1; }
  [[ -e "$p" && ! -d "$p" ]] && { echo "refusing: $p exists and is not a directory" >&2; exit 1; }
  [[ -d "$p" ]] || run mkdir "$p"
  run chown -h "$2" "$p"; run chmod -h "$3" "$p"
}
mkd /Library/BillieWeather root:wheel 0755
mkd $BASE root:$SVC 0750
for d in releases runtime secrets; do mkd $BASE/$d "$OWNER":$SVC 2750; done
mkd $BASE/control "$OWNER":"$OWNER_GROUP" 0700
mkd $BASE/pgdata $PGU:$PGU 0700
mkd $BASE/run $PGU:$PGU 0750
for d in state logs; do mkd $BASE/$d $PGU:$SVC 2750; done
mkd $BASE/backups $PGU:$PGU 0700
mkd $BASE/backups/scratch $PGU:$PGU 0700
mkd $BASE/storage $SVC:$SVC 2770
mkd $BASE/home $SVC:$SVC 0700
if [[ -L $BASE/current ]]; then
  [[ "$(readlink $BASE/current)" == releases/current ]] || run ln -sfn releases/current $BASE/current
elif [[ -e $BASE/current ]]; then
  echo "$BASE/current exists and is not a symlink; leaving it (remove it, then re-run)" >&2
else
  run ln -s releases/current $BASE/current
fi
# launchd stdout/stderr: root-owned directory, files pre-created by root
mkd $LOGDIR root:wheel 0755
for s in "${SERVICES[@]}"; do
  f=$LOGDIR/prod-$s.log; g="$(account_for "$s")"
  if [[ -L "$f" || ( -e "$f" && ! -f "$f" ) ]]; then run rm -rf "$f"; fi
  [[ -f "$f" ]] || run touch "$f"
  run chown root:"$g" "$f"; run chmod 0660 "$f"
done

# 4. LaunchDaemons (installed, disabled, not loaded)
for s in "${SERVICES[@]}"; do
  label=com.billieweather.prod.$s
  plist=/Library/LaunchDaemons/$label.plist
  acct="$(account_for "$s")"
  home=$BASE/home; [[ $acct == "$PGU" ]] && home=$BASE/state
  tmp=$(mktemp)
  cat >"$tmp" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>UserName</key><string>$acct</string>
  <key>GroupName</key><string>$acct</string>
  <key>InitGroups</key><true/>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>$BASE/releases/current/ops/local-production/bin/run-service</string><string>$s</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>BILLIE_PROD_BASE</key><string>$BASE</string>
    <key>HOME</key><string>$home</string>
  </dict>
  <key>WorkingDirectory</key><string>$BASE</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>ProcessType</key><string>Standard</string>
  <key>Umask</key><integer>23</integer>
  <key>StandardOutPath</key><string>$LOGDIR/prod-$s.log</string>
  <key>StandardErrorPath</key><string>$LOGDIR/prod-$s.log</string>
  <key>SoftResourceLimits</key><dict><key>NumberOfFiles</key><integer>8192</integer></dict>
</dict></plist>
PLIST
  plutil -lint "$tmp" >/dev/null
  [[ -n "$EMIT" ]] && mkdir -p "$EMIT" && cp "$tmp" "$EMIT/$label.plist"
  if ! cmp -s "$tmp" "$plist" 2>/dev/null; then run install -m 0644 -o root -g wheel "$tmp" "$plist"; fi
  rm -f "$tmp"
  # disable only a label launchd has never seen: a re-run must not disable services the CLI has enabled since
  launchctl print-disabled system 2>/dev/null | grep -q "\"$label\" => " || run launchctl disable system/$label
done

# 5. sudoers drop-in
SUD=/etc/sudoers.d/billieweather-production
tmp=$(mktemp)
{
  echo "# BillieWeather local Production. Installed by ops/local-production/bin/privileged-setup.sh"
  echo "$OWNER ALL=($SVC,$PGU) NOPASSWD: ALL"
  for s in "${SERVICES[@]}"; do
    l=com.billieweather.prod.$s
    echo "$OWNER ALL=(root) NOPASSWD: /bin/launchctl bootstrap system /Library/LaunchDaemons/$l.plist"
    for v in bootout kickstart enable disable print; do
      [[ $v == kickstart ]] && echo "$OWNER ALL=(root) NOPASSWD: /bin/launchctl kickstart -k system/$l" ||
        echo "$OWNER ALL=(root) NOPASSWD: /bin/launchctl $v system/$l"
    done
  done
  echo "$OWNER ALL=(root) NOPASSWD: /usr/bin/pmset -g"
} >"$tmp"
if ! visudo -cf "$tmp" >/dev/null 2>&1; then
  [[ $DRY == 1 && $EUID != 0 ]] && echo "(visudo syntax check needs root; skipped in an unprivileged dry run)" ||
    { echo "generated sudoers file failed visudo -c" >&2; rm -f "$tmp"; exit 1; }
fi
[[ -n "$EMIT" ]] && cp "$tmp" "$EMIT/billieweather-production.sudoers"
if ! cmp -s "$tmp" "$SUD" 2>/dev/null; then run install -m 0440 -o root -g wheel "$tmp" "$SUD"; fi
rm -f "$tmp"

# 6. power
run pmset -a sleep 0 disksleep 0 autorestart 1 womp 1
echo "FileVault: $(fdesetup status 2>/dev/null || echo unknown)  (left unchanged)"
echo "privileged setup complete$([[ $DRY == 1 ]] && echo ' (dry run: nothing changed)')"
