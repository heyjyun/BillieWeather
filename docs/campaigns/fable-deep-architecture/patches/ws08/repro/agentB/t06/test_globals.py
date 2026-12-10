"""fd08/agentB finding 06 (gpg is MOCKED: bin/gpg in the scratch directory; there is no gpg on this machine).
The globals (roles) file of a backup set is encrypted straight to its final name and a failure is swallowed: the
backup still reports "passed", the manifest says globals_file null, a truncated *.globals.sql.gpg stays in daily/,
and offsite.py (real code, fake gcloud = a directory) then uploads that truncated file as part of a "complete" set.

Needs the scratch source cluster of sim/ running (sim/env.sh).  BACKUP_DIR=<repo or patched>/ops/local-production/backup"""
import importlib.util, json, os, shutil, subprocess, sys, tempfile
from pathlib import Path
HERE = Path(__file__).parent
REPO = Path(os.environ["REPO"])
sys.path.insert(0, str(REPO / "ops/local-production/tests"))
import test_offsite as TO  # noqa: E402  (only for its fake gcloud script text)


def test_failed_globals_do_not_leave_a_passed_set_with_a_truncated_file():
    base = Path(tempfile.mkdtemp(prefix="g", dir=str(HERE)))
    try:
        env = dict(os.environ, BILLIE_PROD_BASE=str(base), MOCKGPG_GLOBALS_FAIL="100")
        r = subprocess.run([sys.executable, "-I", os.environ["BACKUP_DIR"] + "/backup.py", "run"], env=env, capture_output=True, text=True)
        daily = base / "backups" / "daily"
        status = json.loads((base / "state" / "backup-status.json").read_text())
        names = sorted(p.name for p in daily.iterdir())
        globals_files = [n for n in names if n.endswith(".globals.sql.gpg")]
        # the mock wrote 100 plaintext bytes and exited 2: whatever is on disk under the final name is truncated
        assert not globals_files, "truncated globals left under the final name: %s (backup rc %d, status %s)" % (globals_files, r.returncode, status["last_result"])
        assert r.returncode != 0 and status["last_result"] == "failed", "backup without usable globals reported %s" % status["last_result"]
        assert not [n for n in names if n.endswith((".manifest.json", ".dump.gpg", ".partial"))], names
        # offsite (real code): nothing complete, nothing uploaded
        bucket, fake, log = base / "bucket", base / "gcloud", base / "cp.log"
        bucket.mkdir(); fake.write_text(TO.FAKE); fake.chmod(0o755)
        oenv = dict(env, BILLIE_OFFSITE_SUDO="", BILLIE_OFFSITE_GCLOUD=str(fake), BILLIE_OFFSITE_BUCKET="gs://test-bucket",
                    BILLIE_OFFSITE_STATE=str(base / "offsite-status.json"), FAKE_BUCKET=str(bucket), FAKE_LOG=str(log))
        subprocess.run([sys.executable, "-I", str(REPO / "ops/local-production/offsite/offsite.py"), "run"], env=oenv, capture_output=True)
        assert not log.exists(), "offsite uploaded: " + log.read_text()
    finally:
        shutil.rmtree(base, ignore_errors=True)


def test_normal_backup_still_produces_a_complete_set():
    base = Path(tempfile.mkdtemp(prefix="g", dir=str(HERE)))
    try:
        r = subprocess.run([sys.executable, "-I", os.environ["BACKUP_DIR"] + "/backup.py", "run"], env=dict(os.environ, BILLIE_PROD_BASE=str(base)), capture_output=True, text=True)
        assert r.returncode == 0, r.stderr[-400:]
        names = sorted(p.name.split(".", 1)[1] for p in (base / "backups" / "daily").iterdir())
        assert names == ["dump.gpg", "globals.sql.gpg", "manifest.json", "sha256"]
        m = json.loads(next((base / "backups" / "daily").glob("*.manifest.json")).read_text())
        assert m["globals_file"] and m["verified"]["ok"]
    finally:
        shutil.rmtree(base, ignore_errors=True)
