"""Offline deterministic CLI retry. No local or remote service is contacted."""
import io
import runpy
import unittest
import uuid
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "bin" / "baie-learning"


class LearningReviewCliTest(unittest.TestCase):
    def test_identified_replay_uses_local_deterministic_validation_or_cancel(self):
        main = runpy.run_path(str(SCRIPT))["main"]
        failed = str(uuid.UUID(int=42))
        for consent, expected in [("y", "/learning/complete"), ("n", "/learning/cancel")]:
            with self.subTest(consent=consent):
                calls = []

                def request(path, body=None, token=None, method=None):
                    calls.append((path, (body or {}).copy(), method))
                    if path == "/session":
                        return {"account": {"development_operator": True}, "token": "fixture"}
                    if path == "/learning/start":
                        return {"request_run_id": "local-run", "candidates": [], "evidence": {}}
                    if path == "/learning/complete":
                        return {"history": [{"id": "local-run", "status": "succeeded", "knowledge_version": 4}],
                                "next_cloud_learning_due_at": None}

                with patch.dict(main.__globals__, request=request), patch("sys.argv", [str(SCRIPT), "--replay-of", failed]), \
                     patch("builtins.input", side_effect=["fixture@example.invalid", consent]), \
                     patch("getpass.getpass", return_value="fixture"), redirect_stdout(io.StringIO()):
                    main()
                self.assertEqual(["/session", "/learning/start", expected, "/session"], [call[0] for call in calls])
                self.assertEqual(failed, calls[1][1]["replay_of"])
                self.assertEqual("tenant", calls[1][1]["scope"])
                self.assertEqual("local-run", calls[2][1]["run_id"])
                if consent == "y":
                    self.assertEqual("deterministic", calls[2][1]["accounting"])
                self.assertEqual("DELETE", calls[-1][2])
