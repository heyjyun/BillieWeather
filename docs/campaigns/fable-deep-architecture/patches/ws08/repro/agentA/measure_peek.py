import os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fdlib as T
sys.path.insert(0, str(T.AGENT_DIR))
from billie_agent import db
import psycopg
c = T.Cluster("mp")
try:
    T.make_prod(c)
    for n in (500_000, 1_500_000):
        c.sql("INSERT INTO public.transactions(account_id, amount, writer) SELECT 1 + g % 20, g, 'bulk' FROM generate_series(1, " + str(n) + ") g", db="billie_production")
        with db.connect(c.dsn("billie_production")) as conn:
            conn.execute("SET statement_timeout = 0")
            t = time.time(); lsn = db.last_local_commit_lsn(conn, "billie_neon_standby", "billie_standby"); dt = time.time() - t
            pend = c.sql("SELECT count(*) FROM public.transactions", db="billie_production")[0][0]
        print("pending changes ~%d: last_local_commit_lsn took %.1f s (statement_timeout in the agent: 10 s)" % (pend, dt), flush=True)
finally:
    c.stop()
