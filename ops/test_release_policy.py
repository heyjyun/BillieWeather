"""Offline tests of the release classification policy: python3 -m unittest ops/test_release_policy.py
(scratch git repositories and files only; no network, no Production access)."""
import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import release_db  # noqa: E402
import release_policy  # noqa: E402


def run(repo, *args):
    return subprocess.check_output(["git", *args], cwd=repo, text=True,
                                   env=dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.test",
                                            GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.test")).strip()


class Repo:
    def __init__(self, path):
        self.path = Path(path)
        self.path.mkdir(parents=True)
        run(self.path, "init", "-q", "-b", "main")
        run(self.path, "config", "core.hooksPath", "/dev/null")

    def commit(self, files, message="change"):
        for name, text in files.items():
            target = self.path / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text)
        run(self.path, "add", "-A")
        run(self.path, "commit", "-q", "-m", message)
        return run(self.path, "rev-parse", "HEAD")


PRODUCTION_EVIDENCE = "Cloud Run Production 9c0c8ab352a3: rails billie-prod-rails-00020-abc"


def record_deploy(audit, commit, at="2026-12-01T06:54:46Z", result="passed", stage="deploy",
                  evidence=PRODUCTION_EVIDENCE):
    folder = Path(audit) / commit
    folder.mkdir(parents=True, exist_ok=True)
    with open(folder / "gates.jsonl", "a") as gates:
        gates.write(json.dumps({"stage": stage, "result": result, "at": at, "evidence": evidence}) + "\n")


class ClassifyTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = Repo(Path(self.tmp.name) / "repo")
        self.audit = Path(self.tmp.name) / "audit"
        self.audit.mkdir()
        self.saved_root = release_policy.ROOT
        release_policy.ROOT = self.repo.path
        self.live = self.repo.commit({"app/views/home.html.erb": "hi", "db/migrate/20260101000000_a.rb": "m"})
        record_deploy(self.audit, self.live)

    def tearDown(self):
        release_policy.ROOT = self.saved_root
        self.tmp.cleanup()

    def classify(self, commit, base=None):
        return release_policy.classify(commit, base, self.audit)

    def test_documentation_ui_locale_legal_and_configuration_changes_are_application_releases(self):
        commit = self.repo.commit({"docs/legal/PRIVACY_POLICY.md": "v1", "app/views/home.html.erb": "hello",
                                   "config/locales/en.yml": "en: {}", "site/legal-approved.json": "{}",
                                   "ops/cloud-run/service.py": "x = 1", "ops/release_db.py": "# tooling"})
        result = self.classify(commit)
        self.assertEqual(result["class"], "application")
        self.assertEqual(result["base"], self.live)
        self.assertEqual(result["reasons"], [])

    def test_migrations_schema_data_grants_and_storage_are_database_releases(self):
        for path in ("db/migrate/20261201000000_b.rb", "db/schema.rb", "db/seeds.rb",
                     "services/identity-api/identity_api/migrations/0007_x.sql", "ops/neon-release-provision.sql",
                     "ops/cloud-run/runtime-grants.sql", "config/storage.yml", "config/database.yml",
                     "config/initializers/active_record_encryption.rb", "bin/billie-release"):
            with self.subTest(path=path):
                commit = self.repo.commit({path: f"changed {path}"})
                result = self.classify(commit)
                self.assertEqual(result["class"], "database")
                self.assertIn(path, result["reasons"])
                record_deploy(self.audit, commit, at=f"2026-12-01T07:{len(path):02d}:00Z")

    def test_database_change_anywhere_since_the_live_commit_counts(self):
        migration = self.repo.commit({"db/migrate/20261201000000_c.rb": "m"})
        docs = self.repo.commit({"README.md": "docs only"})
        result = self.classify(docs)
        self.assertEqual(result["class"], "database")
        self.assertEqual(result["reasons"], ["db/migrate/20261201000000_c.rb"])
        # Once the migration is live, the next documentation release is an application release again.
        record_deploy(self.audit, migration, at="2026-12-01T08:00:00Z")
        self.assertEqual(self.classify(docs)["class"], "application")

    def test_without_a_deployed_ancestor_the_release_is_a_database_release(self):
        commit = self.repo.commit({"README.md": "x"})
        empty = Path(self.tmp.name) / "empty-audit"
        self.assertEqual(release_policy.classify(commit, None, empty)["class"], "database")
        record_deploy(self.audit, "f" * 40, at="2026-12-02T00:00:00Z")  # unknown commit: ignored safely
        failed = self.repo.commit({"README.md": "y"})
        record_deploy(self.audit, failed, at="2026-12-03T00:00:00Z", result="failed")
        self.assertEqual(self.classify(failed)["base"], self.live)

    def test_only_cloud_run_production_evidence_makes_a_base(self):
        # Newer passed `deploy` lines without the Cloud Run Production evidence (Render era, private candidate)
        # never become the base, even when they are newer ancestors.
        render = self.repo.commit({"db/migrate/20261202000000_r.rb": "m"})
        record_deploy(self.audit, render, at="2026-12-02T00:00:00Z", evidence="render dep-abc live")
        candidate = self.repo.commit({"README.md": "candidate"})
        record_deploy(self.audit, candidate, at="2026-12-03T00:00:00Z",
                      evidence="private candidate billie-prod-rails-00021-xyz (no traffic)")
        release = self.repo.commit({"README.md": "release"})
        result = self.classify(release)
        self.assertEqual(result["base"], self.live)
        self.assertEqual(result["class"], "database")
        self.assertEqual(result["reasons"], ["db/migrate/20261202000000_r.rb"])
        # A passed verify-deploy with the Cloud Run Production evidence counts like a deploy.
        record_deploy(self.audit, candidate, at="2026-12-04T00:00:00Z", stage="verify-deploy",
                      evidence="Cloud Run Production 1234abcd (re-verified after deploy): ...")
        self.assertEqual(self.classify(release)["base"], candidate)
        self.assertEqual(self.classify(release)["class"], "application")
        # Other passed stages with the same evidence text do not.
        later = self.repo.commit({"README.md": "later"})
        record_deploy(self.audit, release, at="2026-12-05T00:00:00Z", stage="identity")
        self.assertEqual(self.classify(later)["base"], candidate)

    def test_explicit_base_must_be_an_ancestor(self):
        other = run(self.repo.path, "commit-tree", "-m", "orphan", run(self.repo.path, "write-tree"))
        commit = self.repo.commit({"README.md": "z"})
        self.assertEqual(self.classify(commit, base=other)["class"], "database")
        self.assertEqual(self.classify(commit, base=self.live)["class"], "application")


class RecoveryEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.now = datetime.datetime(2026, 12, 1, 8, 0, tzinfo=datetime.timezone.utc)

    def tearDown(self):
        self.tmp.cleanup()

    def backup(self, stamp, verified_at, rehearsal=True, verified="passed", mode=None):
        path = self.dir / f"production-{stamp}.dump.gpg"
        path.write_bytes(b"encrypted")
        (self.dir / (path.name + ".verified.json")).write_text(json.dumps({"result": verified, "verified_at": verified_at, "rows": 3}))
        if rehearsal:
            record = {"result": "passed"}
            if mode:
                record["mode"] = mode
            (self.dir / (path.name + ".rehearsal-abc.json")).write_text(json.dumps(record))
        return path

    def evidence(self, days=7):
        return release_policy.recovery_evidence(self.dir, days, now=self.now)

    def test_newest_verified_and_rehearsed_backup_within_the_window_is_reused(self):
        self.backup("20261125T000000Z", "2026-11-25T00:10:00Z")
        newest = self.backup("20261130T000000Z", "2026-11-30T00:10:00Z")
        self.backup("20261201T070000Z", "2026-12-01T07:10:00Z", rehearsal=False)  # verified only
        found = self.evidence()
        self.assertEqual(found["backup"], str(newest))
        self.assertEqual(found["verified_at"], "2026-11-30T00:10:00Z")

    def test_stale_failed_unrehearsed_or_attested_only_backups_never_count(self):
        self.backup("20261101T000000Z", "2026-11-01T00:10:00Z")
        self.backup("20261130T010000Z", "2026-11-30T01:10:00Z", verified="failed")
        self.backup("20261130T020000Z", "2026-11-30T02:10:00Z", rehearsal=False)
        self.backup("20261130T030000Z", "2026-11-30T03:10:00Z", mode="not-required")
        self.assertIsNone(self.evidence())
        self.assertIsNotNone(self.evidence(days=60))


class MigrateGateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_application_releases_need_the_attestation_and_database_releases_need_both_reports(self):
        backup = self.dir / "production-x.dump.gpg"
        commit = "a" * 40
        rehearsal = Path(f"{backup}.rehearsal-{commit[:12]}.json")
        self.assertEqual(release_db.migrate_gates(backup, commit), (False, (f"{backup}.verified.json", str(rehearsal))))
        rehearsal.write_text(json.dumps({"result": "passed"}))
        self.assertFalse(release_db.migrate_gates(backup, commit)[0])
        rehearsal.write_text(json.dumps({"result": "passed", "mode": "not-required"}))
        self.assertEqual(release_db.migrate_gates(backup, commit), (True, (str(rehearsal),)))

    def test_pending_migrations_are_detected_for_rails_and_identity(self):
        source = self.dir / "src"
        (source / "db/migrate").mkdir(parents=True)
        (source / "services/identity-api/identity_api/migrations").mkdir(parents=True)
        for name in ("20260101000000_a.rb", "20261201000000_b.rb"):
            (source / "db/migrate" / name).write_text("")
        for name in ("0001_identity_schema.sql", "0002_links.sql"):
            (source / "services/identity-api/identity_api/migrations" / name).write_text("")
        facts = {"rails_migrations": ["20260101000000"], "identity_migrations": ["0001_identity_schema"]}
        self.assertEqual(release_db.pending_migrations(source, facts), (["20261201000000"], ["0002_links"]))
        facts = {"rails_migrations": ["20260101000000", "20261201000000"],
                 "identity_migrations": ["0001_identity_schema", "0002_links"]}
        self.assertEqual(release_db.pending_migrations(source, facts), ([], []))


if __name__ == "__main__":
    unittest.main()
