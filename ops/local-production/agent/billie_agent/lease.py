"""Write-lease bookkeeping (FAILOVER_PROTOCOL.md 7.3). Pure logic; no I/O except the persisted lease file.

Writes are allowed only while all hold:
  * the last answer had lease_granted: true, writer: "local", mode: "normal";
  * mono_now < t_send + lease_ms - safety (t_send recorded on the Mac's monotonic clock before sending);
  * the epoch equals the epoch of that answer, and is >= every epoch this Mac has ever accepted.
Any successful answer that does not grant closes the gate at once. A failed call (network, 401/409/5xx) changes
nothing: the gate stays open only until the existing deadline. Only the Mac's monotonic clock is used, so wall-clock
skew between the Mac and the edge cannot extend the lease (the edge's lease_expires is measured from when it
received the heartbeat, which is after t_send).
"""
from __future__ import annotations

from . import util


class Lease:
    def __init__(self, lease_safety_s, path=None, clock=util.mono, boot=None):
        self.safety = lease_safety_s
        self.path = path
        self.clock = clock
        self.boot = boot if boot is not None else util.boot_id()
        self.epoch = 0                # epoch of the answer that granted the current lease
        self.max_epoch = 0            # highest epoch ever accepted (persisted): never go back
        self.deadline = None          # monotonic deadline (seconds) or None
        self.last_answer = None
        if path:
            st = util.read_json(path, {}) or {}
            self.max_epoch = int(st.get("max_epoch", 0))
            if st.get("boot") == self.boot and st.get("deadline_mono") is not None:
                self.deadline = float(st["deadline_mono"])
                self.epoch = int(st.get("epoch", 0))

    def valid(self, margin_s=0.0, now=None) -> bool:
        now = self.clock() if now is None else now
        return self.deadline is not None and now < self.deadline - margin_s

    def remaining(self, now=None) -> float:
        now = self.clock() if now is None else now
        return (self.deadline - now) if self.deadline is not None else 0.0

    def revoke(self):
        self.deadline = None
        self._save()

    def on_answer(self, t_send, ans):
        """Fold a successful heartbeat answer. Returns 'grant', 'deny' or 'stale-epoch'."""
        self.last_answer = ans
        try:
            epoch = int(ans.get("epoch"))
        except (TypeError, ValueError):
            self.revoke()
            return "deny"
        granted = ans.get("lease_granted") is True and ans.get("writer") == "local" and ans.get("mode") == "normal"
        try:
            lease_ms = float(ans.get("lease_ms") or 0)
        except (TypeError, ValueError):
            lease_ms = 0
        if epoch < self.max_epoch:
            # An answer from an older epoch can never grant (coordinator reset or replay): close.
            self.revoke()
            return "stale-epoch"
        if not granted or lease_ms <= 0:
            self.max_epoch = max(self.max_epoch, epoch)
            self.revoke()
            return "deny"
        new_deadline = t_send + lease_ms / 1000.0 - self.safety
        if epoch == self.epoch and self.deadline is not None:
            self.deadline = max(self.deadline, new_deadline)
        else:
            self.deadline = new_deadline
        self.epoch = epoch
        self.max_epoch = max(self.max_epoch, epoch)
        self._save()
        return "grant"

    def _save(self):
        if self.path:
            util.write_json(self.path, {"epoch": self.epoch, "max_epoch": self.max_epoch, "boot": self.boot,
                                        "deadline_mono": self.deadline, "saved_at": util.iso()})
