#!/bin/sh
# Dedicated latency run: 18 fixed documents (clean receipts and screenshots, 4 multilingual, 2 statements),
# one engine at a time, 3 cold starts each. Records the load average; run it when the machine is quiet.
set -u
cd "$(dirname "$0")/.."
IDS=$(.venv/bin/python -I -c "import sys; sys.path.insert(0,'bench'); import score; print(','.join(score.LATENCY_IDS))")
for e in "$@"; do .venv/bin/python -I bench/run.py "$e" --suffix latency --ids "$IDS"; done
