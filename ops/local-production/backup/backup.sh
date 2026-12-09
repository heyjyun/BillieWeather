#!/bin/bash
# Daily encrypted, restore-verified Production backup. See backup/backup.py for options.
#   backup.sh [run] [--dry-run] | prune | status
# Run as the PostgreSQL cluster owner (_billieprod in Production). Needs BILLIE_PROD_BASE for a scratch base.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export LC_ALL="${LC_ALL:-en_US.UTF-8}" LANG="${LANG:-en_US.UTF-8}"
PY="$(command -v python3.13 || command -v python3)"
exec "$PY" -I "$HERE/backup.py" "$@"
