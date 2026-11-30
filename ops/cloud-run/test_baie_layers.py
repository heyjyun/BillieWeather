"""Offline contracts for BAIE Cloud Run secret mounts and operator rotations."""
import contextlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from baie_key_fingerprints import main
from baie_layers import attach


class BaieDeploymentTest(unittest.TestCase):
    def test_worker_mounts_only_s2_and_the_shared_registry(self):
        spec = "S2,flash-lite,gemini-fixture-flash-lite,synthetic-project,3,40,200,300"
        for environment in ("dev", "prod"):
            task = {"containers": [{"env": []}]}
            attach(task, environment, [spec], allowed=("S2",))
            self.assertEqual({v["secret"]["secret"] for v in task["volumes"]},
                             {f"billie-{environment}-baie-key-registry", f"billie-{environment}-baie-s2-gemini-api-key"})
            self.assertTrue(all(v["secret"]["items"][0]["version"] == "latest" for v in task["volumes"]))
            with self.assertRaises(ValueError):
                attach(task, environment, [spec.replace("S2,", "S3,")], allowed=("S2",))

    def test_registry_rotation_preserves_unaffected_generations_and_excludes_input_values(self):
        with TemporaryDirectory() as root, contextlib.ExitStack() as stack:
            stack.enter_context(patch("sys.stdin.isatty", return_value=True))
            stack.enter_context(patch("sys.stderr.isatty", return_value=True))
            old, new = (Path(root) / name for name in ("old.json", "new.json"))
            def generate(path, args, values):
                with patch("sys.argv", ["registry", "development", str(path), "S2", "S3", *args]), patch("getpass.getpass", side_effect=values):
                    main()
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                self.assertTrue(all(v not in path.read_text() for v in values))
                return json.loads(path.read_text())["bindings"]
            first = generate(old, [], ["synthetic-alpha", "synthetic-beta"])
            second = generate(new, ["--previous", str(old)], ["synthetic-alpha", "synthetic-gamma"])
            self.assertEqual(first["S2"], second["S2"])
            self.assertNotEqual(first["S3"]["generation"], second["S3"]["generation"])


if __name__ == "__main__":
    unittest.main()
