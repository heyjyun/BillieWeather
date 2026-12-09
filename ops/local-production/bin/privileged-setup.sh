#!/bin/bash
# One-time root setup for BillieWeather local Production on this Mac. The owner runs it once:
#     sudo ops/local-production/bin/privileged-setup.sh            (apply)
#     sudo ops/local-production/bin/privileged-setup.sh --dry-run  (print only)
# Idempotent: safe to run again, also on a new Mac mini.
#
# What it does, and nothing else:
#   1. Creates the hidden role account and group _billieprod (no login shell, no home,
#      no password). Production processes run as this user, not as the owner.
#   2. Adds the invoking owner ($SUDO_USER) to group _billieprod so deploys can place code
#      the service can read but not modify.
#   3. Creates /Library/BillieWeather/production with separate permissions:
#        releases, runtime   owner-writable, service read-only (code cannot be changed by the service)
#        pgdata              _billieprod only (0700)
#        storage, logs, run, backups, state   service-writable, group-readable
#        secrets             0750, group-readable; values are written later from Secret Manager
#   4. Installs fixed LaunchDaemon plists com.billieweather.prod.<service>. They run as
#      _billieprod and exec .../current/ops/local-production/bin/run-service <service>.
#      They are installed DISABLED and are not loaded; the deploy CLI enables them.
#   5. Installs /etc/sudoers.d/billieweather-production allowing the owner, without a password:
#        - any command as _billieprod (not root): pg_ctl, migrations, signals
#        - launchctl bootstrap/bootout/kickstart/enable/disable/print for the exact labels above
#        - pmset -g (read only)
#      Nothing else gains root.
#   6. Power: keeps system sleep off (display may sleep), restarts after power loss, wakes on LAN.
#      FileVault stays ON. After a power loss the Mac waits at the FileVault unlock screen,
#      so local Production stays down until someone unlocks it; cloud failover covers that gap.
set -euo pipefail

DRY=0; [[ "${1:-}" == "--dry-run" ]] && DRY=1
run() { echo "+ $*"; [[ $DRY == 1 ]] || "$@"; }

[[ $DRY == 1 || $EUID == 0 ]] || { echo "run with sudo" >&2; exit 1; }
OWNER="${SUDO_USER:-}"
[[ -n "$OWNER" && "$OWNER" != root ]] || { echo "run via sudo from the owner's account" >&2; exit 1; }

SVC=_billieprod
BASE=/Library/BillieWeather/production
SERVICES=(postgres rails identity worker scheduler tunnel ocr agent)

# 1. role account in the 200-399 range
gid=$(dscl . -read /Groups/$SVC PrimaryGroupID 2>/dev/null | awk '{print $2}' || true)
if [[ -z "$gid" ]]; then
  for c in $(seq 399 -1 300); do
    if ! dscl . -list /Groups PrimaryGroupID | awk '{print $2}' | grep -qx "$c" &&
       ! dscl . -list /Users UniqueID | awk '{print $2}' | grep -qx "$c"; then gid=$c; break; fi
  done
  [[ -n "$gid" ]] || { echo "no free id in 300-399" >&2; exit 1; }
  run dscl . -create /Groups/$SVC
  run dscl . -create /Groups/$SVC PrimaryGroupID "$gid"
  run dscl . -create /Groups/$SVC RealName "BillieWeather Production"
  run dscl . -create /Groups/$SVC Password '*'
fi
if ! dscl . -read /Users/$SVC >/dev/null 2>&1; then
  run dscl . -create /Users/$SVC
  run dscl . -create /Users/$SVC UniqueID "$gid"
  run dscl . -create /Users/$SVC PrimaryGroupID "$gid"
  run dscl . -create /Users/$SVC UserShell /usr/bin/false
  run dscl . -create /Users/$SVC NFSHomeDirectory /var/empty
  run dscl . -create /Users/$SVC RealName "BillieWeather Production"
  run dscl . -create /Users/$SVC Password '*'
  run dscl . -create /Users/$SVC IsHidden 1
fi
# 2. owner in the group
dseditgroup -o checkmember -m "$OWNER" $SVC >/dev/null 2>&1 || run dseditgroup -o edit -a "$OWNER" -t user $SVC

# 3. directories
run mkdir -p $BASE
run chown root:$SVC /Library/BillieWeather $BASE
run chmod 0755 /Library/BillieWeather
run chmod 0750 $BASE
for d in releases runtime; do run mkdir -p $BASE/$d; run chown "$OWNER":$SVC $BASE/$d; run chmod 2750 $BASE/$d; done
run mkdir -p $BASE/pgdata; run chown $SVC:$SVC $BASE/pgdata; run chmod 0700 $BASE/pgdata
for d in storage logs run backups state; do run mkdir -p $BASE/$d; run chown $SVC:$SVC $BASE/$d; run chmod 2770 $BASE/$d; done
run mkdir -p $BASE/secrets; run chown "$OWNER":$SVC $BASE/secrets; run chmod 2750 $BASE/secrets

# 4. LaunchDaemons (installed, disabled, not loaded)
for s in "${SERVICES[@]}"; do
  label=com.billieweather.prod.$s
  plist=/Library/LaunchDaemons/$label.plist
  tmp=$(mktemp)
  cat >"$tmp" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>UserName</key><string>$SVC</string>
  <key>GroupName</key><string>$SVC</string>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>$BASE/current/ops/local-production/bin/run-service</string><string>$s</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>BILLIE_PROD_BASE</key><string>$BASE</string>
    <key>HOME</key><string>$BASE/state</string>
  </dict>
  <key>WorkingDirectory</key><string>$BASE</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>ProcessType</key><string>Standard</string>
  <key>Umask</key><integer>23</integer>
  <key>StandardOutPath</key><string>$BASE/logs/$s.launchd.log</string>
  <key>StandardErrorPath</key><string>$BASE/logs/$s.launchd.log</string>
  <key>SoftResourceLimits</key><dict><key>NumberOfFiles</key><integer>8192</integer></dict>
</dict></plist>
PLIST
  plutil -lint "$tmp" >/dev/null
  if ! cmp -s "$tmp" "$plist" 2>/dev/null; then run install -m 0644 -o root -g wheel "$tmp" "$plist"; fi
  rm -f "$tmp"
  launchctl print-disabled system 2>/dev/null | grep -q "\"$label\" => enabled" || run launchctl disable system/$label
done

# 5. sudoers drop-in
SUD=/etc/sudoers.d/billieweather-production
tmp=$(mktemp)
{
  echo "# BillieWeather local Production. Installed by ops/local-production/bin/privileged-setup.sh"
  echo "$OWNER ALL=($SVC) NOPASSWD: ALL"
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
visudo -cf "$tmp" >/dev/null
if ! cmp -s "$tmp" "$SUD" 2>/dev/null; then run install -m 0440 -o root -g wheel "$tmp" "$SUD"; fi
rm -f "$tmp"

# 6. power
run pmset -a sleep 0 disksleep 0 autorestart 1 womp 1
echo "FileVault: $(fdesetup status)  (left unchanged)"
echo "privileged setup complete"
