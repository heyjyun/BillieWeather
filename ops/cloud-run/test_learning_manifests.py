"""Offline contract for the Development scheduler and the job it starts."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parent


def render(script, *args):
    result = subprocess.run([sys.executable, str(ROOT / script), *args], check=True, capture_output=True, text=True)
    return json.loads(result.stdout)


class DevelopmentLearningManifestTest(unittest.TestCase):
    def test_scheduler_targets_the_scoped_worker_and_identity(self):
        schedule = render("learning_schedule.py", "dev")
        location = "projects/billieweather/locations/us-east5"
        self.assertEqual(f"{location}/jobs/billie-dev-learning-tick", schedule["name"])
        self.assertEqual("0 * * * *", schedule["schedule"])
        self.assertEqual("Etc/UTC", schedule["timeZone"])
        target = schedule["httpTarget"]
        self.assertEqual("POST", target["httpMethod"])
        self.assertEqual(f"https://run.googleapis.com/v2/{location}/jobs/billie-dev-learning:run", target["uri"])
        self.assertEqual("billie-dev-learning-invoker@billieweather.iam.gserviceaccount.com", target["oauthToken"]["serviceAccountEmail"])

    def test_pinned_worker_defaults_to_deterministic_maintenance(self):
        digest = "sha256:" + "a" * 64
        job = render("fx_job.py", "dev", digest, "--task", "learning", "--origin", "https://example.invalid",
                     "--database-version", "2", "--signing-version", "3")["template"]
        self.assertEqual((1, 1), (job["parallelism"], job["taskCount"]))
        task = job["template"]
        self.assertEqual((0, "600s"), (task["maxRetries"], task["timeout"]))
        container, = task["containers"]
        self.assertTrue(container["image"].endswith("/billie-images/rails@" + digest))
        self.assertEqual(["bundle"], container["command"])
        self.assertEqual(["exec", "rake", "billie:release:check", "finance:knowledge_maintenance"], container["args"])
        env = {row["name"]: row for row in container["env"]}
        self.assertEqual("development", env["BILLIE_DB_ENV"]["value"])
        self.assertNotIn("BILLIE_DEV_AI_LIVE", env)
        self.assertEqual({"secret": "billie-dev-rails-database-url", "version": "2"}, env["DATABASE_URL"]["valueSource"]["secretKeyRef"])
