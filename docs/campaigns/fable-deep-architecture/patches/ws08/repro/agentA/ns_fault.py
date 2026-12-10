"""Runs the REAL neon_sync.py (from $FD08_TREE) with one injected fault ($FD08_FAULT). Test tool only."""
import importlib.util, os, signal, sys
tree = os.environ["FD08_TREE"]
spec = importlib.util.spec_from_file_location("neon_sync", os.path.join(tree, "ops/local-production/sync/neon_sync.py"))
ns = importlib.util.module_from_spec(spec); spec.loader.exec_module(ns)
fault = os.environ.get("FD08_FAULT", "")
if fault.startswith("kill_mid_batch:"):
    n = int(fault.split(":")[1])
    def hook(idx, end_lsn):
        if idx == n:
            os.kill(os.getpid(), signal.SIGKILL)
    ns._batch_hook = hook
elif fault == "kill_before_advance":
    import psycopg
    orig = psycopg.Connection.execute
    def execute(self, query, *a, **k):
        if isinstance(query, str) and "pg_replication_slot_advance" in query:
            os.kill(os.getpid(), signal.SIGKILL)
        return orig(self, query, *a, **k)
    psycopg.Connection.execute = execute
elif fault == "promote_mid_batch":
    import psycopg
    def hook(idx, end_lsn):
        if idx != 0:
            return
        out = "committed"
        try:
            with psycopg.connect(os.environ["BILLIE_SYNC_TARGET_URL"], autocommit=True) as c:
                c.execute("SET lock_timeout = '1500ms'")
                c.execute("UPDATE billie_release.write_fence SET epoch = 7, writer = 'cloud' WHERE epoch < 7")
        except psycopg.errors.LockNotAvailable:
            out = "blocked"
        open(os.environ["FD08_OUT"], "w").write(out)
    ns._batch_hook = hook
sys.exit(ns.main(sys.argv[1:]))
