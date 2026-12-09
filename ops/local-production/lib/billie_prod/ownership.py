"""Write-ownership handover between two Macs (interface; the coordinator itself is the Mac-agent workstream).

Why the order matters: the package must contain every committed write, and only one Mac may hold the write lease.

    old Mac:  billie-production export --fence ...   fences first (`failover --fence-local`: gate closed, sealed), then dumps
    new Mac:  billie-production import PKG --take-ownership
                1. package says it was exported while fenced (coordinator epoch recorded)  -> proceed
                   otherwise --old-mac ssh://host fences the old Mac now, or --old-unreachable waits out its lease
                   (lease_expires + 30 s margin at the coordinator); in both cases the package may be missing writes the old
                   Mac accepted after the export, so --accept-stale-package is required
                2. coordinator CAS: claim(expected_epoch) -> {epoch, writer: local, ...}; fails if the epoch moved
                3. start services (the agent's heartbeat then obtains the lease)

The coordinator client is looked up in this order: module named by $BILLIE_PROD_COORDINATOR (tests), billie_prod.coordinator,
billie_prod.agent.coordinator. A usable module exposes `client()` returning an object with
    status() -> {"epoch": int, "writer": str, "mode": str, "lease_expires": float epoch seconds, "now": float epoch seconds}
    claim(expected_epoch: int, host: str) -> {"epoch": int, "writer": "local", ...}   (raises on CAS failure)
If none exists, take_ownership() raises OwnershipUnavailable and the import leaves services stopped.
"""
from __future__ import annotations

import importlib
import os
import shlex
import socket
import subprocess
import time

from . import common as c

FENCE_MARGIN_S = 30


class OwnershipUnavailable(Exception):
    pass


def load_coordinator():
    names = [os.environ.get("BILLIE_PROD_COORDINATOR", ""), "billie_prod.coordinator", "billie_prod.agent.coordinator"]
    for n in names:
        if not n:
            continue
        try:
            mod = importlib.import_module(n)
        except ImportError:
            continue
        if hasattr(mod, "client"):
            return mod.client()
    return None


def _not_implemented(r) -> bool:
    out = r.stdout or ""
    return r.returncode == 3 or (r.returncode == 2 and ("unrecognized arguments" in out or "invalid choice" in out))


def fence_local(ctx) -> None:
    """Close the write gate on THIS Mac and seal (billie-production failover --fence-local)."""
    cli = str(c.LOCAL_PROD_DIR / "bin" / "billie-production")
    cmd = [cli, "failover", "--fence-local"]
    if ctx.dry_run:
        ctx.say("+ (dry-run) " + " ".join(cmd))
        return
    r = c.run(cmd, ctx)
    if _not_implemented(r):
        raise OwnershipUnavailable("`failover --fence-local` is not implemented yet (Mac-agent workstream)")
    if r.returncode != 0:
        raise SystemExit("fencing this Mac failed (exit %d): %s" % (r.returncode, (r.stdout or "").strip()[-300:]))


def fence_remote(ctx, target: str) -> None:
    """target: ssh://[user@]host[:port] of the old Mac."""
    host, port = parse_ssh(target)
    remote = "billie-production failover --fence-local"
    cmd = ["ssh"] + (["-p", port] if port else []) + [host, remote]
    if ctx.dry_run:
        ctx.say("+ (dry-run) " + " ".join(shlex.quote(x) for x in cmd))
        return
    r = c.run(cmd, ctx, timeout=120)
    if _not_implemented(r):
        raise OwnershipUnavailable("old Mac: `failover --fence-local` is not implemented there")
    if r.returncode != 0:
        raise SystemExit("could not fence the old Mac (ssh exit %d). If it is down, use --old-unreachable." % r.returncode)


def parse_ssh(target: str):
    if not target.startswith("ssh://"):
        raise SystemExit("expected ssh://[user@]host[:port], got %r" % target)
    rest = target[len("ssh://"):].split("/", 1)[0]
    host, port = rest, ""
    if ":" in rest:
        host, port = rest.rsplit(":", 1)
    if not host or (port and not port.isdigit()):
        raise SystemExit("bad ssh target %r" % target)
    return host, port


def wait_lease_expiry(ctx, coord, timeout_s: float, sleep=time.sleep) -> dict:
    deadline = time.monotonic() + timeout_s
    while True:
        st = coord.status()
        remaining = st["lease_expires"] + FENCE_MARGIN_S - st["now"]
        if st.get("writer") != "local" or remaining <= 0:
            return st
        ctx.say("   old lease valid for %d more seconds (+%d s margin)" % (max(0, st["lease_expires"] - st["now"]), FENCE_MARGIN_S))
        if time.monotonic() + min(remaining, 15) > deadline:
            raise SystemExit("old Mac's lease has not expired within the wait timeout")
        sleep(min(remaining, 15))


def take_ownership(ctx, args, manifest: dict) -> dict:
    """Returns {"epoch": n, ...}. Raises OwnershipUnavailable when the coordinator client does not exist yet."""
    coord = load_coordinator()
    if coord is None:
        raise OwnershipUnavailable("no coordinator client (billie_prod.coordinator is delivered by the Mac-agent workstream)")
    pkg = (manifest.get("checkpoints") or {}).get("coordinator") or {}
    st = coord.status()
    if pkg.get("fenced_at_export"):
        if pkg.get("epoch") != st.get("epoch"):
            raise SystemExit("coordinator epoch moved since the package was exported (%s -> %s); export again from the current writer"
                             % (pkg.get("epoch"), st.get("epoch")))
        ctx.say("   package was exported while the old Mac was fenced (epoch %s)" % st.get("epoch"))
    else:
        if not getattr(args, "accept_stale_package", False):
            raise SystemExit("package was not exported with --fence: it may miss writes made after the export. Re-export with "
                             "`export --fence`, or pass --accept-stale-package after fencing the old Mac (--old-mac / --old-unreachable)")
        if getattr(args, "old_mac", None):
            fence_remote(ctx, args.old_mac)
        elif getattr(args, "old_unreachable", False):
            ctx.say("   waiting for the old Mac's lease to expire at the coordinator")
            st = wait_lease_expiry(ctx, coord, float(getattr(args, "wait_timeout", 900)))
        else:
            raise SystemExit("name the old Mac: --old-mac ssh://host (it is fenced first) or --old-unreachable (wait for its lease to expire)")
        st = coord.status()
    if ctx.dry_run:
        ctx.say("+ (dry-run) coordinator claim(expected_epoch=%s, host=%s)" % (st.get("epoch"), socket.gethostname()))
        return {"epoch": st.get("epoch"), "dry_run": True}
    res = coord.claim(st["epoch"], socket.gethostname())
    ctx.log("ownership-claimed", epoch=res.get("epoch"))
    return res
