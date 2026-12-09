#!/bin/bash
# Restore an encrypted backup into a rehearsal scratch cluster or a NEW database. See backup/restore.py.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export LC_ALL="${LC_ALL:-en_US.UTF-8}" LANG="${LANG:-en_US.UTF-8}"
PY="$(command -v python3.13 || command -v python3)"
exec "$PY" -I "$HERE/restore.py" "$@"
