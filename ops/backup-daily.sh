#!/usr/bin/env bash
# Daily independent Production backup (docs/infrastructure/BACKUP_AND_RECOVERY.md).
#
#   ops/backup-daily.sh run              dump Production (read-only), verify it by a full restore into a disposable
#                                        socket-only PostgreSQL cluster, encrypt it (GPG), apply retention, alert on failure
#   ops/backup-daily.sh status           exit 0 only if the last success is < 26 h old (prints the status JSON)
#   ops/backup-daily.sh drill [FILE]     restore drill: decrypt FILE (default: newest) and verify it again by full restore
#   ops/backup-daily.sh key-setup        OWNER, interactive: create the backup GPG key (passphrase via pinentry)
#   ops/backup-daily.sh install-agent    copy the tooling outside ~/Documents and load the 03:30 launchd job
#   ops/backup-daily.sh uninstall-agent
#
# Never writes to Production: every database step is ops/release_db.py `backup` (read-only, pinned endpoint,
# verify-full TLS) and `verify-backup` (restore into a throwaway local cluster). Production is never restored into.
# Settings live in ~/.billieweather-backup/config (KEY=VALUE, mode 600; nothing in it is a password):
#   BILLIE_BACKUP_GPG_RECIPIENT   40-hex fingerprint; without it backups stay owner-only files and status warns
#   BILLIE_BACKUP_OFFSITE_DIR     optional second copy of the ENCRYPTED file (e.g. an iCloud Drive folder); never plaintext
#   BILLIE_BACKUP_RETENTION_DAYS  default 30; the newest 7 backups are always kept
set -euo pipefail
HOME_DIR="$HOME/.billieweather-backup"
CONFIG="$HOME_DIR/config"
STATUS="$HOME_DIR/status.json"
DAILY="$HOME/BillieWeather-Backups/production/daily"
LABEL="com.billieweather.prod-backup"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
HERE="$(cd "$(dirname "$0")" && pwd)"
umask 077
mkdir -p "$HOME_DIR" "$DAILY"; chmod 700 "$HOME_DIR" "$DAILY" "$(dirname "$DAILY")"
[[ -f "$CONFIG" ]] && source "$CONFIG"
RETENTION="${BILLIE_BACKUP_RETENTION_DAYS:-30}"
RECIPIENT="${BILLIE_BACKUP_GPG_RECIPIENT:-}"
OFFSITE="${BILLIE_BACKUP_OFFSITE_DIR:-}"
PY="${BILLIE_BACKUP_PYTHON:-python3}"
[[ -n "${BILLIE_BACKUP_PATH:-}" ]] && export PATH="$BILLIE_BACKUP_PATH"
# launchd provides no locale; PostgreSQL on macOS then refuses to start ("postmaster became multithreaded")
export LC_ALL="${LC_ALL:-en_US.UTF-8}" LANG="${LANG:-en_US.UTF-8}"
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() { printf '%s backup-daily: %s\n' "$(now)" "$*" >&2; }

write_status() {  # result file encrypted error
  "$PY" - "$STATUS" "$1" "$2" "$3" "$4" <<'EOF'
import json, sys, os, datetime
path, result, file, encrypted, error = sys.argv[1:]
old = json.load(open(path)) if os.path.exists(path) else {}
now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
old.update(last_attempt_at=now, last_result=result, last_error=error or None)
if result == "passed":
    rows = users = None
    if file and os.path.exists(file + ".verified.json"):
        rows = json.load(open(file + ".verified.json")).get("rows")
    if file and os.path.exists(file + ".manifest.json"):
        users = json.load(open(file + ".manifest.json"))["source"].get("users")
    old.update(last_success_at=now, last_file=file, encrypted=(encrypted == "1"), rows=rows, users=users)
json.dump(old, open(path, "w"), indent=2, sort_keys=True)
EOF
}

alert() {  # never includes data; the log has the detail
  log "FAILED: $1"
  write_status failed "" 0 "$1" || true
  /usr/bin/osascript -e "display notification \"Production backup FAILED: ${1//\"/}\" with title \"BillieWeather backup\" sound name \"Basso\"" 2>/dev/null || true
  exit 1
}

encrypt() {  # plaintext dump → .gpg; keeps manifest/verified JSON (counts only) beside it
  local plain="$1" out="$1.gpg"
  gpg --batch --yes --trust-model always --recipient "$RECIPIENT" --output "$out" --encrypt "$plain" || return 1
  gpg --batch --list-only --status-fd 1 --decrypt "$out" 2>/dev/null | grep -q "ENC_TO" || return 1
  "$PY" - "$plain" "$out" "$RECIPIENT" <<'EOF'
import hashlib, json, sys, os
plain, out, recipient = sys.argv[1:]
digest = lambda p: hashlib.sha256(open(p, "rb").read()).hexdigest()
json.dump({"file": os.path.basename(out), "sha256": digest(out), "bytes": os.path.getsize(out),
           "plaintext_sha256": digest(plain), "recipient": recipient},
          open(out + ".json", "w"), indent=2, sort_keys=True)
EOF
  chmod 600 "$out" "$out.json"
  rm -f "$plain"
}

prune() {  # $1 directory; delete backup sets older than RETENTION days, always keeping the newest 7
  local dir="$1" keep=7 n=0 f
  [[ -d "$dir" ]] || return 0
  while IFS= read -r f; do
    n=$((n + 1)); (( n <= keep )) && continue
    if [[ -n "$(find "$f" -maxdepth 0 -mtime +"$RETENTION" 2>/dev/null)" ]]; then
      log "retention: removing $(basename "$f") (older than $RETENTION days)"
      rm -f "$f" "$f".manifest.json "$f".verified.json "$f".gpg.json "${f%.gpg}".manifest.json "${f%.gpg}".verified.json "$f.json"
    fi
  done < <(ls -1t "$dir"/production-*Z.dump "$dir"/production-*Z.dump.gpg 2>/dev/null)
}

run() {
  LOCK="$HOME_DIR/run.lock"; local plain
  local lock="$LOCK"
  if ! mkdir "$lock" 2>/dev/null; then
    pid="$(cat "$lock/pid" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then log "another run is active (pid $pid)"; exit 0; fi
    rm -rf "$lock"; mkdir "$lock"
  fi
  echo $$ >"$lock/pid"; trap 'rm -rf "$LOCK"' EXIT
  command -v neon >/dev/null || alert "neon CLI not on PATH"
  command -v gpg >/dev/null || alert "gpg not on PATH"
  log "dumping Production (read-only) into $DAILY"
  plain="$("$PY" "$HERE/release_db.py" backup "$DAILY" | tail -1)" || alert "dump failed (Neon CLI session, network or pinned target)"
  [[ -f "$plain" ]] || alert "dump produced no file"
  log "verifying $(basename "$plain") by full restore into a disposable cluster"
  "$PY" "$HERE/release_db.py" verify-backup "$plain" || { rm -f "$plain" "$plain.manifest.json" "$plain.verified.json"; alert "verification restore failed"; }
  local final="$plain" enc=0
  if [[ -n "$RECIPIENT" ]]; then
    encrypt "$plain" || alert "GPG encryption failed"
    final="$plain.gpg"; enc=1
    if [[ -n "$OFFSITE" ]]; then
      mkdir -p "$OFFSITE" && cp -p "$final" "$final.json" "$plain.manifest.json" "$plain.verified.json" "$OFFSITE/" \
        && log "encrypted copy written to the off-site folder" || alert "off-site copy failed"
      prune "$OFFSITE"
    fi
  else
    log "WARNING: no BILLIE_BACKUP_GPG_RECIPIENT; this backup is an owner-only file, NOT encrypted (no off-site copy)"
  fi
  prune "$DAILY"
  write_status passed "$plain" "$enc" ""
  log "passed: $(basename "$final")"
}

status() {
  [[ -f "$STATUS" ]] || { echo '{"last_result": "never"}'; exit 1; }
  cat "$STATUS"
  "$PY" - "$STATUS" <<'EOF'
import json, sys, datetime
s = json.load(open(sys.argv[1]))
ok = s.get("last_success_at")
age = (datetime.datetime.now(datetime.timezone.utc) - datetime.datetime.strptime(ok, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=datetime.timezone.utc)).total_seconds() / 3600 if ok else None
if age is None or age > 26: sys.exit("backup-daily: STALE — no successful backup in the last 26 hours")
if not s.get("encrypted"): print("backup-daily: WARNING — latest backup is not encrypted (run key-setup)", file=sys.stderr)
print(f"backup-daily: OK — last success {age:.1f} h ago")
EOF
}

drill() {  # decrypt into a private temp folder and verify again; nothing touches Neon
  local f="${1:-$(ls -1t "$DAILY"/production-*Z.dump.gpg "$DAILY"/production-*Z.dump 2>/dev/null | head -1)}"
  [[ -n "$f" && -f "$f" ]] || { echo "no backup found"; exit 1; }
  if [[ "$f" == *.gpg ]]; then
    DRILL_TMP="$(mktemp -d /tmp/billie-drill.XXXXXX)"; local tmp="$DRILL_TMP"; chmod 700 "$tmp"; trap 'rm -rf "$DRILL_TMP"' EXIT
    local base; base="$(basename "${f%.gpg}")"
    gpg --batch --output "$tmp/$base" --decrypt "$f" || { echo "decryption failed (is the private key on this Mac?)"; exit 1; }
    cp -p "${f%.gpg}.manifest.json" "$tmp/"
    "$PY" - "$f.json" "$tmp/$base" <<'EOF'
import hashlib, json, sys
meta, plain = sys.argv[1:]
if hashlib.sha256(open(plain, "rb").read()).hexdigest() != json.load(open(meta))["plaintext_sha256"]:
    sys.exit("decrypted dump does not match the checksum recorded before encryption")
EOF
    f="$tmp/$base"
  fi
  "$PY" "$HERE/release_db.py" verify-backup "$f"
  echo "drill passed: $(basename "$f") restores completely and matches its manifest"
}

key_setup() {
  [[ -t 0 ]] || { echo "key-setup is interactive; run it yourself in Terminal"; exit 1; }
  echo "Creating the BillieWeather backup key. Choose a strong passphrase and store it in your password manager."
  gpg --quick-generate-key "BillieWeather Production backup <backup@billieweather.invalid>" ed25519 sign never
  local fpr; fpr="$(gpg --list-keys --with-colons "backup@billieweather.invalid" | awk -F: '/^fpr/{print $10; exit}')"
  gpg --quick-add-key "$fpr" cv25519 encr never
  touch "$CONFIG"; chmod 600 "$CONFIG"
  grep -v '^BILLIE_BACKUP_GPG_RECIPIENT=' "$CONFIG" >"$CONFIG.new" || true
  echo "BILLIE_BACKUP_GPG_RECIPIENT=$fpr" >>"$CONFIG.new"; mv "$CONFIG.new" "$CONFIG"
  local esc="$HOME/Desktop/billieweather-backup-key-$fpr.asc"
  gpg --armor --export-secret-keys "$fpr" >"$esc"; chmod 600 "$esc"
  echo "Recipient saved. Now copy $esc into your password manager (or a USB stick) and then delete it from the Desktop."
  echo "Without that copy, the encrypted backups cannot be restored if this Mac is lost."
}

install_agent() {
  local bin="$HOME_DIR/bin"; mkdir -p "$bin" "$HOME_DIR/logs"
  cp -p "$HERE/backup-daily.sh" "$HERE/release_db.py" "$HERE/infrastructure.py" "$bin/"
  touch "$CONFIG"; chmod 600 "$CONFIG"
  grep -vE '^BILLIE_BACKUP_(PATH|PYTHON)=' "$CONFIG" >"$CONFIG.new" || true
  printf 'BILLIE_BACKUP_PATH=%q\nBILLIE_BACKUP_PYTHON=%q\n' \
    "$(dirname "$(command -v neon)"):$(dirname "$(command -v gpg)"):/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
    "$(command -v python3)" >>"$CONFIG.new"
  mv "$CONFIG.new" "$CONFIG"
  sed -e "s#__HOME__#$HOME#g" "$HERE/launchd/$LABEL.plist.template" >"$PLIST"
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "installed: $LABEL runs daily at 03:30 (and at the next wake if the Mac was asleep); logs in $HOME_DIR/logs"
}

case "${1:-}" in
  run) run ;;
  status) status ;;
  drill) shift; drill "${1:-}" ;;
  key-setup) key_setup ;;
  install-agent) install_agent ;;
  uninstall-agent) launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true; rm -f "$PLIST"; echo "removed $LABEL" ;;
  *) sed -n 2,18p "$0"; exit 2 ;;
esac
