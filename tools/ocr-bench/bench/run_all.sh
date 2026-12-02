#!/bin/sh
# Runs every engine configuration sequentially (never in parallel: latency numbers must not compete).
set -u
cd "$(dirname "$0")/.."
PY=.venv/bin/python
for e in "$@"; do
  case "$e" in
    *-v5korean) $PY -I bench/run.py "$e" --langs ko ;;
    *-v5latin) $PY -I bench/run.py "$e" --langs es,fr,de,en ;;
    *) $PY -I bench/run.py "$e" ;;
  esac
done
