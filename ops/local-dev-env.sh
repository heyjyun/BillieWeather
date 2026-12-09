#!/usr/bin/env bash
# Point this Mac's Development servers at the local PostgreSQL 18 devdb cluster (ops/local-production/devdb).
#
#   ops/local-dev-env.sh            # write .env.local + services/identity-api/.env for database billie_development
#   ops/local-dev-env.sh --check    # verify existing files only (used by ops/doctor.sh); changes nothing
#
# Replaces ops/neon-dev-env.sh (Neon is reserved for the Production standby). The URL is written only to the
# two git-ignored files (mode 600), never printed or committed. Previous files are kept next to them as
# *.pre-local-dev.bak (mode 600) the first time they are replaced. See docs/campaigns/local-first-production/DEV_DATABASES.md.
set -euo pipefail
cd "$(dirname "$0")/.."

DEVDB=ops/local-production/devdb/devdb.sh
DATABASE=billie_development
PORT="${BILLIE_DEVDB_PORT:-5434}"
RAILS_ENV_FILE=.env.local
IDENTITY_ENV_FILE=services/identity-api/.env

fail() { echo "local-dev-env: $*" >&2; exit 1; }

check_files() {
  local found=0 f url
  [[ "$PORT" != 5433 ]] || fail "refusing the Production cluster port 5433"
  for f in .env .env.development .env.development.local "$RAILS_ENV_FILE" "$IDENTITY_ENV_FILE"; do
    [[ -e "$f" ]] || continue
    [[ ! -L "$f" ]] || fail "$f is a symlink"
    [[ "$f" == "$RAILS_ENV_FILE" || "$f" == "$IDENTITY_ENV_FILE" ]] || fail "unexpected dotenv file $f"
    found=$((found + 1))
    ! grep -q 'neon\.tech' "$f" || fail "$f still names a Neon host"
    grep -qx 'BILLIE_DB_ENV=local' "$f" || fail "$f does not pin BILLIE_DB_ENV=local"
    url="$(sed -n 's/^DATABASE_URL=//p' "$f" | tr -d '"'"'")"
    [[ "$url" == postgresql://*@127.0.0.1:$PORT/*_development ]] || fail "$f DATABASE_URL is not the local devdb cluster"
    if [[ "$f" == "$RAILS_ENV_FILE" ]]; then
      [[ "$(sed -n 's/^DATABASE_URL_UNPOOLED=//p' "$f" | tr -d '"'"'")" == "$url" ]] || fail "$f DATABASE_URL_UNPOOLED must equal DATABASE_URL"
    fi
    [[ "$(stat -f %Lp "$f")" == 600 ]] || fail "$f must be mode 600"
  done
  git ls-files --error-unmatch "$RAILS_ENV_FILE" "$IDENTITY_ENV_FILE" >/dev/null 2>&1 && fail "an env file is tracked by git"
  case "$found" in
    0) echo "no dotenv files" ;;
    2) echo "dotenv files target only the local devdb cluster" ;;
    *) fail "expected both Development dotenv files" ;;
  esac
}

if [[ "${1:-}" == "--check" ]]; then check_files; exit 0; fi

for f in "$RAILS_ENV_FILE" "$IDENTITY_ENV_FILE"; do
  [[ ! -L "$f" ]] || fail "$f is a symlink"
  git check-ignore -q -- "$f" || fail "$f must be ignored by Git before writing credentials"
done
for f in .env .env.development .env.development.local; do
  [[ ! -e "$f" && ! -L "$f" ]] || fail "unexpected dotenv file $f"
done
[[ "$PORT" != 5433 ]] || fail "refusing the Production cluster port 5433"

"$DEVDB" status 2>/dev/null | grep -q '^running' || "$DEVDB" start >/dev/null || fail "devdb cluster is not running"
url="$("$DEVDB" url "$DATABASE" --password)"
[[ "$url" == postgresql://*@127.0.0.1:$PORT/$DATABASE ]] || fail "unexpected devdb URL shape"

umask 077
[[ -f "$IDENTITY_ENV_FILE" ]] || cp services/identity-api/.env.example "$IDENTITY_ENV_FILE"
touch "$RAILS_ENV_FILE"
for f in "$RAILS_ENV_FILE" "$IDENTITY_ENV_FILE"; do
  [[ -e "$f.pre-local-dev.bak" ]] || { cp -p "$f" "$f.pre-local-dev.bak"; chmod 600 "$f.pre-local-dev.bak"; }
done
DEV_URL="$url" python3 - "$RAILS_ENV_FILE" "$IDENTITY_ENV_FILE" <<'PY'
import os, sys, tempfile
url = os.environ["DEV_URL"]
header = ["# Local PostgreSQL 18 devdb cluster (database billie_development) - synthetic data only. Written by",
          "# ops/local-dev-env.sh. Never commit or copy this file. See docs/campaigns/local-first-production/DEV_DATABASES.md."]
managed = {"BILLIE_DB_ENV", "BILLIE_DB_HOST", "BILLIE_DB_NAME", "BILLIE_DB_TARGET_ID", "DATABASE_URL",
           "DATABASE_URL_UNPOOLED", "PRIMARY_DATABASE_URL", "NEON_BRANCH", "NEON_BRANCH_ID"}
def write(path, values):
    kept = []
    for line in open(path).read().splitlines():
        key = line.split("=", 1)[0].strip().removeprefix("export ").strip()
        if key in managed or line.startswith(("# Neon", "# ops/neon-dev-env.sh", "# Local PostgreSQL", "# ops/local-dev-env.sh")) \
           or "neon.tech" in line:
            continue
        if path.endswith("identity-api/.env") and key == "IDENTITY_ENV":
            line = "IDENTITY_ENV=development"
        kept.append(line)
    while kept and not kept[0].strip():
        kept.pop(0)
    body = header + [f"{k}={v}" for k, v in values.items()] + [""] + kept
    with tempfile.NamedTemporaryFile(mode="w", dir=os.path.dirname(path) or ".", delete=False) as out:
        out.write("\n".join(body).rstrip("\n") + "\n")
    os.chmod(out.name, 0o600)
    os.replace(out.name, path)
write(sys.argv[1], {"BILLIE_DB_ENV": "local", "DATABASE_URL": f'"{url}"', "DATABASE_URL_UNPOOLED": f'"{url}"'})
write(sys.argv[2], {"BILLIE_DB_ENV": "local", "DATABASE_URL": url})
PY
chmod 600 "$RAILS_ENV_FILE" "$IDENTITY_ENV_FILE"
check_files
echo "Configured Development for the local devdb cluster (billie_development). Run ops/dev-update.sh run --force."
