"""Offline tests of release_db.migrate's journal (N-OPS-2): python3 -m unittest ops/test_release_db_migrate.py

Applying Rails migrations to Production cannot be undone, and steps after it can fail (Render settings, the row
check). These prove that every attempt leaves a journal next to the backup, that a failed attempt is resumed by the
next one instead of being refused as "Production changed since the backup", that the restore point is taken once,
that rows added during the migration are recorded and rows lost fail the gate with the journal saying Production IS
migrated, and that a journal for another commit or backup is ignored. Every external call (PostgreSQL, Neon, Render,
bin/billie-release) is a stub (MOCKED); nothing leaves this process."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import release_db  # noqa: E402

COMMIT = "a" * 40
BEFORE = {"public.users": 3, "public.finance_transactions": 10, "public.schema_migrations": 5}


class FakeProduction:
    """The state the stubs report: table counts, migrations, roles; and a log of what was changed."""

    def __init__(self):
        self.tables = dict(BEFORE)
        self.migrations = ["1", "2", "3", "4", "5"]
        self.roles = "2"
        self.calls = []
        self.render_failures = 0
        self.restore_points = 0

    def facts(self):
        return {"tables": dict(self.tables), "rails_migrations": list(self.migrations), "marker": True}

    def identity_report(self):
        return {}, self.facts(), {"rails_migrations": len(self.migrations), "latest_rails_migration": self.migrations[-1]}

    def restore_point(self):
        self.restore_points += 1
        return {"name": f"restore-{self.restore_points}", "id": f"br-{self.restore_points}", "created_at": "t"}

    def run(self, args, **kwargs):  # bin/billie-release rails
        self.calls.append("rails-migrations")
        if "6" not in self.migrations:
            self.migrations.append("6")
            self.tables["public.schema_migrations"] += 1
            self.tables["public.new_table"] = 0
        return subprocess.CompletedProcess(args, 0, b"migrated\n")

    def render_env_put(self, key, value):
        if self.render_failures:
            self.render_failures -= 1
            raise release_db.OperationError("Render refused " + key)
        self.calls.append(f"render:{key}")


class MigrateJournalTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.backup = self.tmp / "production-20261210T000000Z.dump.gpg"
        self.backup.write_text("backup")
        self.prod = FakeProduction()
        self.manifest = {"sha256": "b" * 64, "inventory": {"tables": dict(BEFORE), "rails_migrations": list(self.prod.migrations)}}
        source = self.tmp / "src"
        source.mkdir()
        stubs = {
            "manifest_of": lambda path: self.manifest,
            "migrate_gates": lambda path, commit: (False, ()),
            "identity_report": self.prod.identity_report,
            "restore_point": self.prod.restore_point,
            "snapshot": lambda commit, into: source,
            "pending_migrations": lambda source, facts: (["6"], []),
            "libpq_env": lambda url, read_only: {},
            "production_url": lambda: "postgresql://owner@host/neondb?sslrootcert=system",
            "certificates": lambda: "/tmp/roots.pem",
            "provision": lambda *args, **kwargs: self.prod.calls.append("provision:" + args[4]),
            "ruby_env": lambda base, source: {},
            "identity_migrate": lambda *args: (self.prod.calls.append("identity-migrations"), 0)[1],
            "sql": lambda env, query: self.prod.roles,
            "render_env_put": self.prod.render_env_put,
            "log": lambda message: None,
        }
        for name, stub in stubs.items():
            patcher = mock.patch.object(release_db, name, stub)
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = mock.patch.object(release_db.subprocess, "run", self.prod.run)
        patcher.start()
        self.addCleanup(patcher.stop)

    @property
    def journal_path(self):
        return Path(f"{self.backup}.production-{COMMIT[:12]}.journal.json")

    def journal(self):
        return json.loads(self.journal_path.read_text())

    def migrate(self):
        return release_db.migrate(COMMIT, "", str(self.backup))

    def test_a_clean_run_passes_and_the_journal_records_every_step(self):
        report = self.migrate()
        self.assertEqual(report["result"], "passed")
        self.assertFalse(report["resumed"])
        self.assertEqual(self.journal()["result"], "passed")
        self.assertEqual(self.journal()["steps"], ["marker", "rails-migrations", "identity-migrations", "runtime-roles",
                                                    "render-fallback-pins"])
        self.assertEqual(self.prod.restore_points, 1)

    def test_a_failure_after_the_migration_is_resumed_not_refused(self):
        self.prod.render_failures = 1
        with self.assertRaises(release_db.OperationError):
            self.migrate()
        journal = self.journal()
        self.assertIn("rails-migrations", journal["steps"])
        self.assertEqual(journal["result"], "in-progress")
        # Production now differs from the backup (it was migrated); without the journal this is refused before
        # anything runs. With it, the run resumes, repeats the safe steps, and keeps the first restore point.
        report = self.migrate()
        self.assertTrue(report["resumed"])
        self.assertEqual(report["result"], "passed")
        self.assertEqual(report["restore_point"]["name"], "restore-1")
        self.assertEqual(self.prod.restore_points, 1)
        self.assertEqual(self.journal()["attempts"], 2)
        self.assertEqual(self.journal()["result"], "passed")

    def test_without_a_journal_a_changed_production_is_refused_before_any_change(self):
        self.prod.tables["public.users"] += 1
        with self.assertRaisesRegex(release_db.OperationError, "Production changed since the backup"):
            self.migrate()
        self.assertEqual(self.prod.calls, [])
        self.assertEqual(self.prod.restore_points, 0)

    def test_a_journal_for_another_backup_or_commit_is_ignored(self):
        self.prod.render_failures = 1
        with self.assertRaises(release_db.OperationError):
            self.migrate()
        self.manifest["sha256"] = "c" * 64  # a new backup: the old attempt does not describe it
        with self.assertRaisesRegex(release_db.OperationError, "changed since the backup"):
            self.migrate()
        self.assertEqual(release_db.migrate_journal(str(self.journal_path), "d" * 40, "b" * 64), {})

    def test_rows_added_while_migrating_are_recorded_not_an_error(self):
        original = self.prod.run

        def busy(args, **kwargs):
            result = original(args, **kwargs)
            self.prod.tables["public.finance_transactions"] += 2  # people kept using Production
            return result
        with mock.patch.object(release_db.subprocess, "run", busy):
            report = self.migrate()
        self.assertEqual(report["result"], "passed")
        self.assertEqual(report["rows_added_since_backup"], {"public.finance_transactions": [10, 12]})

    def test_rows_lost_fail_the_gate_and_the_journal_says_production_is_migrated(self):
        original = self.prod.run

        def destructive(args, **kwargs):
            result = original(args, **kwargs)
            self.prod.tables["public.users"] = 1
            return result
        with mock.patch.object(release_db.subprocess, "run", destructive):
            with self.assertRaisesRegex(release_db.OperationError, "IS migrated") as raised:
                self.migrate()
        self.assertIn("Do not deploy", str(raised.exception))
        journal = self.journal()
        self.assertEqual(journal["result"], "needs-review")
        self.assertEqual(journal["rows_lost"], {"public.users": [3, 1]})
        self.assertFalse(Path(f"{self.backup}.production-{COMMIT[:12]}.json").exists(), "no passing report")

    def test_roles_created_but_url_lost_is_reported_on_resume(self):
        self.prod.roles = "0"
        self.prod.render_failures = 1  # the DATABASE_URL write fails right after the roles were created
        with self.assertRaises(release_db.OperationError):
            self.migrate()
        self.assertIn("runtime-roles-created", self.journal()["steps"])
        self.assertNotIn("runtime-url-delivered", self.journal()["steps"])
        self.prod.roles = "2"
        report = self.migrate()
        self.assertIn("rotate the billie_rails_runtime password", report["render_fallback_runtime_url"])
        self.assertEqual(report["result"], "passed")

    def test_the_journal_is_private(self):
        self.migrate()
        self.assertEqual(self.journal_path.stat().st_mode & 0o077, 0)


if __name__ == "__main__":
    unittest.main()
