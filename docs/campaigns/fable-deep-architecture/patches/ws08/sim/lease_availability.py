"""D04 availability contract using the agent's Lease and a synthetic monotonic clock."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[6]
sys.path.insert(0, str(ROOT / "ops/local-production/agent"))
from billie_agent.lease import Lease


class LeaseAvailabilityTest(unittest.TestCase):
    def setUp(self):
        self.lease = Lease(lease_safety_s=10, boot="fixture", clock=lambda: 0)
        self.grant = {"lease_granted": True, "writer": "local", "mode": "normal",
                      "epoch": 1, "lease_ms": 90_000}

    def test_two_missed_heartbeats_and_recovery(self):
        self.lease.on_answer(0, self.grant)
        for second in (20, 40, 60):
            self.assertTrue(self.lease.valid(margin_s=15, now=second))
        self.lease.on_answer(60, self.grant)
        self.assertTrue(self.lease.valid(margin_s=15, now=124))
        self.assertFalse(self.lease.valid(margin_s=15, now=125))

    def test_silent_coordinator_stops_local_writes_at_65_seconds(self):
        self.lease.on_answer(0, self.grant)
        self.assertTrue(self.lease.valid(margin_s=15, now=64.999))
        self.assertFalse(self.lease.valid(margin_s=15, now=65))

    def test_next_ownership_term_uses_a_new_epoch(self):
        self.lease.on_answer(0, self.grant)
        self.lease.on_answer(20, {**self.grant, "lease_granted": False, "epoch": 2})
        self.assertFalse(self.lease.valid(margin_s=15, now=21))
        self.lease.on_answer(190, {**self.grant, "epoch": 3})
        self.assertEqual(self.lease.epoch, 3)
        self.assertTrue(self.lease.valid(margin_s=15, now=191))


if __name__ == "__main__":
    unittest.main()
