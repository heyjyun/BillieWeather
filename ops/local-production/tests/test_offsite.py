"""offsite/offsite.py with a fake gcloud (a directory acts as the bucket), scratch dirs, no sudo, no network."""
import base64
import hashlib
import importlib.util
import json
import os
import shutil
import stat
import sys
import tempfile
import unittest
from pathlib import Path

LP = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("offsite", str(LP / "offsite" / "offsite.py"))
O = importlib.util.module_from_spec(spec)
spec.loader.exec_module(O)
rspec = importlib.util.spec_from_file_location("readiness", str(LP / "cutover" / "readiness.py"))
R = importlib.util.module_from_spec(rspec)
rspec.loader.exec_module(R)

FAKE = r'''#!/usr/bin/env python3
import base64, hashlib, json, os, sys
from pathlib import Path
root = Path(os.environ["FAKE_BUCKET"])
a = sys.argv[1:]
def obj(u):
    return root / u.split("//", 1)[1].split("/", 1)[1]
if os.environ.get("FAKE_FAIL"):
    sys.stderr.write("ERROR: boom\n"); sys.exit(1)
if a[:3] == ["storage", "objects", "describe"]:
    p = obj(a[3])
    if not p.exists():
        sys.stderr.write("ERROR: 404 No URLs matched\n"); sys.exit(1)
    b = p.read_bytes()
    meta = p.with_name(p.name + ".meta")
    print(json.dumps({"md5_hash": base64.b64encode(hashlib.md5(b).digest()).decode(), "size": len(b),
                      "metadata": json.loads(meta.read_text()) if meta.exists() else {}}))
elif a[:2] == ["storage", "cp"]:
    nc = "--no-clobber" in a
    md = [x for x in a if x.startswith("--custom-metadata=")]
    src, dst = [x for x in a[2:] if not x.startswith("--")]
    d = obj(dst)
    if d.exists():
        if nc: sys.exit(0)
        sys.stderr.write("clobber\n"); sys.exit(1)
    d.parent.mkdir(parents=True, exist_ok=True)
    d.write_bytes(Path(src).read_bytes())
    if md:
        k, v = md[0].split("=", 1)[1].split("=", 1)
        d.with_name(d.name + ".meta").write_text(json.dumps({k: v}))
    open(os.environ["FAKE_LOG"], "a").write("cp " + dst + "\n")
else:
    sys.exit(2)
'''


class OffsiteTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="offsite-test-"))
        self.addCleanup(shutil.rmtree, str(self.tmp), True)
        self.base = self.tmp / "base"
        self.daily = self.base / "backups" / "daily"
        self.daily.mkdir(parents=True)
        (self.base / "state").mkdir()
        self.bucket = self.tmp / "bucket"
        self.bucket.mkdir()
        self.fake = self.tmp / "gcloud"
        self.fake.write_text(FAKE)
        self.fake.chmod(0o755)
        self.log = self.tmp / "cp.log"
        self.state = self.tmp / "app" / "offsite-status.json"
        self.env = {"BILLIE_PROD_BASE": str(self.base), "BILLIE_OFFSITE_SUDO": "", "BILLIE_OFFSITE_GCLOUD": str(self.fake),
                    "BILLIE_OFFSITE_BUCKET": "gs://test-bucket", "BILLIE_OFFSITE_STATE": str(self.state),
                    "FAKE_BUCKET": str(self.bucket), "FAKE_LOG": str(self.log)}
        saved = dict(os.environ)
        os.environ.update(self.env)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(saved)))

    def make_set(self, ts, verified=True, bad_sidecar=False, complete=True):
        sid = "production-" + ts
        dump = os.urandom(300)
        (self.daily / (sid + ".dump.gpg")).write_bytes(dump)
        sha = hashlib.sha256(dump).hexdigest()
        (self.daily / (sid + ".sha256")).write_text(("0" * 64 if bad_sidecar else sha) + "  " + sid + ".dump.gpg\n")
        (self.daily / (sid + ".manifest.json")).write_text(json.dumps({"verified": {"ok": verified}, "sha256": sha}))
        if complete:
            (self.daily / (sid + ".globals.sql.gpg")).write_bytes(os.urandom(50))
        return sid, sha

    def run_offsite(self, *a):
        return O.main(["run"] + list(a))

    def uploads(self):
        return self.log.read_text().split("\n")[:-1] if self.log.exists() else []

    def st(self):
        return json.loads(self.state.read_text())

    def test_upload_verify_idempotent_and_status(self):
        sid, sha = self.make_set("20261209T235426Z")
        self.assertEqual(self.run_offsite(), 0)
        self.assertEqual(len(self.uploads()), 4)
        d = self.st()
        self.assertEqual(d["last_result"], "passed")
        self.assertTrue(d["newest_set_offsite_ok"])
        self.assertEqual(d["newest_set_sha256"], sha)
        self.assertEqual((self.bucket / "daily" / (sid + ".dump.gpg")).read_bytes(), (self.daily / (sid + ".dump.gpg")).read_bytes())
        self.assertEqual(self.run_offsite(), 0)           # second run uploads nothing
        self.assertEqual(len(self.uploads()), 4)
        self.assertEqual(O.main(["status"]), 0)
        self.assertEqual(len(list(self.daily.iterdir())), 4)    # nothing deleted locally

    def test_preexisting_manual_objects_detected_not_reuploaded(self):
        sid, _ = self.make_set("20261209T235426Z")
        (self.bucket / "daily").mkdir()
        for f in self.daily.iterdir():
            if not f.name.endswith(".sha256"):
                shutil.copy(str(f), str(self.bucket / "daily" / f.name))
        self.assertEqual(self.run_offsite(), 0)
        self.assertEqual(self.uploads(), ["cp gs://test-bucket/daily/%s.sha256" % sid])
        self.assertEqual(self.st()["sets"][sid]["objects"][sid + ".dump.gpg"]["verified_by"], "md5+size")

    def test_remote_mismatch_fails_and_never_overwrites(self):
        sid, _ = self.make_set("20261209T235426Z")
        (self.bucket / "daily").mkdir()
        (self.bucket / "daily" / (sid + ".dump.gpg")).write_bytes(b"different")
        self.assertEqual(self.run_offsite(), 1)
        self.assertEqual((self.bucket / "daily" / (sid + ".dump.gpg")).read_bytes(), b"different")
        self.assertEqual(self.st()["last_result"], "failed")
        self.assertTrue(list((self.state.parent / "notifications").glob("*offsite-failed.json")))
        self.assertEqual(O.main(["status"]), 1)

    def test_bad_sidecar_and_unverified_manifest_not_uploaded(self):
        self.make_set("20261209T235426Z", bad_sidecar=True)
        self.assertEqual(self.run_offsite(), 1)
        self.assertFalse((self.bucket / "daily" / "production-20261209T235426Z.dump.gpg").exists())
        self.make_set("20261210T235426Z", verified=False)
        self.assertEqual(self.run_offsite(), 1)
        self.assertFalse((self.bucket / "daily" / "production-20261210T235426Z.dump.gpg").exists())

    def test_incomplete_set_skipped_and_gcloud_failure(self):
        self.make_set("20261208T235426Z", complete=False)
        self.assertEqual(self.run_offsite(), 1)           # nothing complete
        self.assertEqual(self.uploads(), [])
        self.make_set("20261209T235426Z")
        os.environ["FAKE_FAIL"] = "1"
        self.assertEqual(self.run_offsite(), 1)
        os.environ.pop("FAKE_FAIL")
        self.assertEqual(self.run_offsite(), 0)
        self.assertEqual(self.st()["newest_set"], "production-20261209T235426Z")

    def test_backup_runs_only_when_stale(self):
        self.make_set("20261209T235426Z")
        marker = self.tmp / "ran"
        script = self.tmp / "fakebackup.sh"
        script.write_text("#!/bin/sh\necho x >> %s\n" % marker)
        script.chmod(0o755)
        os.environ["BILLIE_OFFSITE_BACKUP_CMD"] = str(script)
        fresh = O.now().strftime(O.STAMP)
        (self.base / "state" / "backup-status.json").write_text(json.dumps({"last_success_at": fresh}))
        self.run_offsite("--backup")
        self.assertFalse(marker.exists())
        (self.base / "state" / "backup-status.json").write_text(json.dumps({"last_success_at": "20200101T000000Z"}))
        self.run_offsite("--backup")
        self.assertTrue(marker.exists())
        self.assertTrue(self.st()["backup_attempted"])

    def test_install_plist_contents_and_script_location(self):
        src = (LP / "offsite" / "offsite.py").read_text()
        self.assertIn("Application Support", src)
        self.assertNotIn("Documents", src.split('"""', 2)[2])      # the agent never reads ~/Documents

    def test_readiness_offsite_row(self):
        ctx = R.Ctx(self.base, True, False, "x")
        self.assertEqual(R.check_offsite(ctx)[0], "BLOCKED")
        self.make_set(O.now().strftime(O.STAMP))
        self.run_offsite()
        self.assertEqual(R.check_offsite(ctx)[0], "PASS")
        d = self.st()
        d["checked_at"] = "2020-01-01T00:00:00Z"
        self.state.write_text(json.dumps(d))
        self.assertEqual(R.check_offsite(ctx)[0], "FAIL")
        d["checked_at"] = O.stamp()
        d["newest_set_stamp"] = "20200101T000000Z"
        self.state.write_text(json.dumps(d))
        self.assertEqual(R.check_offsite(ctx)[0], "FAIL")
        d["newest_set_stamp"] = O.now().strftime(O.STAMP)
        d["newest_set_offsite_ok"] = False
        self.state.write_text(json.dumps(d))
        self.assertEqual(R.check_offsite(ctx)[0], "FAIL")


if __name__ == "__main__":
    unittest.main()
