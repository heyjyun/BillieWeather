"""Offline tests of stable_latest_backup (ops/lib/stable-guard.sh): python3 -m pytest ops/test_stable_backups.py

ops/install-stable.sh --rollback and ops/release.sh stable-acceptance use it to pick the newest Stable backup in
~/BillieWeather-Backups, which also holds production/ dumps and other folders. A scratch folder only; nothing is
installed or restored, and macOS's stock /bin/bash (3.2) runs the helper as install-stable.sh does."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest

GUARD = Path(__file__).resolve().parent / "lib" / "stable-guard.sh"
BASH = "/bin/bash" if Path("/bin/bash").exists() else "bash"


class StableLatestBackupTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)

    def backup(self, name, app=True, meta=True):
        folder = self.dir / name
        folder.mkdir()
        if meta:
            (folder / "backup.json").write_text('{"takenAt":"x","appVersion":"0.9.0","schema":1}\n')
        if app:
            (folder / "BillieWeather.app" / "Contents").mkdir(parents=True)
        return folder

    def latest(self, *args):
        result = subprocess.run([BASH, "-c", f'source "{GUARD}" && stable_latest_backup "$@"', "_", str(self.dir),
                                 *args], capture_output=True, text=True, timeout=30)
        return result.returncode, result.stdout.strip()

    def test_picks_the_newest_stable_backup_not_the_newest_folder(self):
        self.backup("20261201-090000-0.9.0")
        wanted = self.backup("20261205-090000-0.9.1")
        self.backup("20261204-090000-0.9.0-legacy-ledger")
        # Newer by name or mtime, but not Stable backups.
        self.backup("20261209-090000-0.9.1-replaced-by-rollback")
        (self.dir / "production" / "daily").mkdir(parents=True)
        self.backup("legacy-manual-copy")
        self.backup("20261208-090000-0.9.1-nometa", meta=False)
        os.symlink(wanted, self.dir / "20261210-000000-0.9.2")
        (self.dir / "20261211-000000-0.9.2.txt").write_text("not a folder")
        later = time.time() + 60
        os.utime(self.dir / "production", (later, later))  # the newest mtime, as daily dumps make it
        self.assertEqual(self.latest(), (0, str(wanted)))
        self.assertEqual(self.latest("app"), (0, str(wanted)))

    def test_rollback_needs_an_app_but_acceptance_does_not(self):
        with_app = self.backup("20261201-090000-0.9.0")
        without_app = self.backup("20261202-090000-none", app=False)
        self.assertEqual(self.latest(), (0, str(without_app)))
        self.assertEqual(self.latest("app"), (0, str(with_app)))

    def test_no_stable_backup_prints_nothing_and_fails(self):
        (self.dir / "production").mkdir()
        self.assertEqual(self.latest(), (1, ""))
        shutil.rmtree(self.dir)
        self.assertEqual(self.latest(), (1, ""))


if __name__ == "__main__":
    unittest.main()
