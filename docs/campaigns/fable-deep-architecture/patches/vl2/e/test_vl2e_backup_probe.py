"""VL2-E checks for a632e7c1 (ops/backup-daily.sh gpg_unattended_probe, N-H2).

The function is extracted from the script and run with stub gpg/alert, so no real gpg, no Production dump and no
osascript notification. Run from a repo root: pytest <this file> (BACKUP_SCRIPT overrides the script path).
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(os.environ.get("BACKUP_SCRIPT", "ops/backup-daily.sh"))


def probe_source() -> str:
    text = SCRIPT.read_text()
    match = re.search(r"^gpg_unattended_probe\(\) \{\n.*?^\}\n", text, re.S | re.M)
    assert match, "gpg_unattended_probe not found"
    return match.group(0)


def order_in_run() -> list[str]:
    run = re.search(r"^run\(\) \{\n(.*?)^\}\n", SCRIPT.read_text(), re.S | re.M).group(1)
    return [line.strip() for line in run.splitlines() if "gpg_unattended_probe" in line or "release_db.py\" backup" in line]


def harness(tmp_path: Path, decrypt_ok: bool, encrypt_ok: bool = True) -> Path:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "gpg.log"
    gpg = bin_dir / "gpg"
    gpg.write_text(f"""#!/bin/bash
echo "$*" >> {log}
if [[ " $* " == *" --encrypt "* ]]; then {'cat | sed s/^/ENC:/' if encrypt_ok else 'exit 2'}; exit 0; fi
if [[ " $* " == *" --decrypt "* ]]; then
  [[ " $* " == *" --pinentry-mode error "* ]] || {{ echo 'probe must use --pinentry-mode error' >&2; exit 9; }}
  {'cat | sed s/^ENC://' if decrypt_ok else 'echo "gpg: public key decryption failed: No pinentry" >&2; exit 2'}
fi
""")
    gpg.chmod(0o755)
    script = tmp_path / "probe.sh"
    script.write_text(f"""#!/usr/bin/env bash
set -euo pipefail
RECIPIENT=ABCDEF0123456789ABCDEF0123456789ABCDEF01
alert() {{ echo "ALERT: $1"; exit 1; }}
{probe_source()}
gpg_unattended_probe
echo PROBE_OK
""")
    return script


def run(script: Path, tmp_path: Path, tty: bool = False) -> subprocess.CompletedProcess:
    env = {**os.environ, "PATH": f"{tmp_path / 'bin'}:/usr/bin:/bin"}
    if tty:
        # `script` gives the child a pseudo-terminal on stdin (macOS syntax).
        return subprocess.run(["script", "-q", "/dev/null", "bash", str(script)], env=env, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    return subprocess.run(["bash", str(script)], env=env, capture_output=True, text=True, stdin=subprocess.DEVNULL)


def test_probe_runs_before_the_production_dump():
    lines = order_in_run()
    assert lines[0] == "gpg_unattended_probe" and "backup" in lines[1], lines


def test_unattended_with_cached_passphrase_passes(tmp_path):
    result = run(harness(tmp_path, decrypt_ok=True), tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "PROBE_OK" in result.stdout


def test_unattended_without_cached_passphrase_alerts_before_dump(tmp_path):
    result = run(harness(tmp_path, decrypt_ok=False), tmp_path)
    assert result.returncode == 1
    assert "ALERT: unattended run cannot decrypt" in result.stdout
    assert "PROBE_OK" not in result.stdout
    assert "No pinentry" not in result.stdout + result.stderr  # gpg stderr is silenced


def test_unattended_encrypt_failure_also_alerts(tmp_path):
    result = run(harness(tmp_path, decrypt_ok=True, encrypt_ok=False), tmp_path)
    assert result.returncode == 1 and "ALERT:" in result.stdout


@pytest.mark.skipif(shutil.which("script") is None, reason="needs script(1) for a pty")
def test_interactive_terminal_skips_the_probe(tmp_path):
    result = run(harness(tmp_path, decrypt_ok=False), tmp_path, tty=True)
    assert "PROBE_OK" in result.stdout, result.stdout
    assert not (tmp_path / "gpg.log").exists(), "no gpg call on a terminal"
