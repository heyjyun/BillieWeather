"""Writes job lease files exactly like the Mac agent (ops/local-production/agent/billie_agent/jobs.py), so the
Identity guard is tested against the real writer. Synthetic keys only."""
from __future__ import annotations

import os
import time
from pathlib import Path

KEY = b"job-lease-test-key-0123456789abcdef"


def _jobs():
    # jobs.py uses a relative import (from . import util); load the package instead of the file.
    import sys

    pkg = str(Path(__file__).resolve().parents[3] / "ops" / "local-production" / "agent")
    if pkg not in sys.path:
        sys.path.insert(0, pkg)
    from billie_agent import jobs  # noqa: PLC0415

    return jobs


def write_lease(tmp_path, epoch=7, writable=True, valid_for=60.0, issued_offset=0.0, key=None, name="lease.json", mutate=None):
    """Signed lease valid for `valid_for` seconds from now (negative: already expired). `issued_offset` shifts issued_ms
    (positive = issued in the future). `mutate(doc)` edits the document after signing (tampering)."""
    jobs = _jobs()
    now = time.time()
    doc = jobs.lease_doc(epoch, writable, int((now + valid_for) * 1000), int((now + issued_offset) * 1000), key)
    if mutate:
        mutate(doc)
    import json

    path = Path(tmp_path) / name
    path.write_text(json.dumps(doc))
    os.chmod(path, 0o644)
    return str(path)
