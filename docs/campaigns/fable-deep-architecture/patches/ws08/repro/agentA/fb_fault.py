"""Runs the REAL billie_agent.failback (from $FD08_TREE) with one injected fault ($FD08_FAULT). Test tool only."""
import json, os, signal, sys
sys.path.insert(0, os.path.join(os.environ["FD08_TREE"], "ops/local-production/agent"))
from billie_agent import config, control, failback, notify, util
fault = os.environ.get("FD08_FAULT", "")
if fault == "kill_in_verify":            # after the Neon copy, before the swap
    failback.Failback._verify = lambda self, *a: os.kill(os.getpid(), signal.SIGKILL)
elif fault == "kill_after_swap":         # after the swap, before the old slot is dropped and the new one created
    _orig = failback.Failback._swap
    def _swap(self, *a):
        _orig(self, *a)
        os.kill(os.getpid(), signal.SIGKILL)
    failback.Failback._swap = _swap
cfg = config.Config()
fb = failback.Failback(cfg, control.ControlClient(cfg.control_url, cfg.hmac_key), util.Log(cfg.logs, stderr=False),
                       notify.Notifier(cfg.state, osascript="0"), out=lambda *_: None)
try:
    print(json.dumps(fb.run(), default=str))
except failback.FailbackError as e:
    print(json.dumps({"ok": False, "error": str(e)}))
    sys.exit(3)
