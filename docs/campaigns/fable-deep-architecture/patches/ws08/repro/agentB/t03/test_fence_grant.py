"""fd08/agentB finding 03: ops/local-production/sync/fence.sql grants billie_release.write_fence to billie_rails_runtime
only. Identity on Cloud Run must connect as billie_identity_runtime (identity_api/db.py refuses any other role) and runs
standby.check_fence (SELECT ... FOR SHARE, UPDATE to claim a newer epoch) in every write transaction of failover-write
mode, and job_guard.verify_fence in the Cloud retention job. With the repo's fence.sql both fail with
InsufficientPrivilege, which is neither Fenced nor Refused: every Identity write answers 500 during a failover.

Scratch cluster; FENCE_SQL=<repo or patched>/ops/local-production/sync/fence.sql; PGHOST/PGPORT of the scratch cluster."""
import os, subprocess, sys
import psycopg, pytest
from psycopg.rows import dict_row
sys.path.insert(0, os.environ["REPO"] + "/services/identity-api")
from identity_api import job_guard, standby  # noqa: E402
H, P, PSQL = os.environ["SIM_SOCK"], os.environ["PORT"], os.environ["PGB"] + "/psql"


def adm(sql, db="postgres"):
    subprocess.run([PSQL, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", H, "-p", P, "-U", "postgres", "-d", db, "-c", sql], check=True)


@pytest.fixture
def neon():
    adm("DROP DATABASE IF EXISTS neon_standin"); adm("CREATE DATABASE neon_standin OWNER billie_migrator TEMPLATE template0")
    # the state before fence.sql: schema billie_release with the target marker both runtime roles read
    adm("CREATE SCHEMA billie_release; CREATE TABLE billie_release.target(singleton bool PRIMARY KEY, environment text); "
        "GRANT USAGE ON SCHEMA billie_release TO billie_rails_runtime, billie_identity_runtime; "
        "GRANT SELECT ON billie_release.target TO billie_rails_runtime, billie_identity_runtime", "neon_standin")
    subprocess.run([PSQL, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", H, "-p", P, "-U", "postgres", "-d", "neon_standin",
                    "-f", os.environ["FENCE_SQL"]], check=True)
    adm("UPDATE billie_release.write_fence SET epoch = 5, writer = 'cloud'", "neon_standin")
    yield
    adm("DROP DATABASE neon_standin")


def conn(role):
    return psycopg.connect("host=%s port=%s dbname=neon_standin user=%s" % (H, P, role), row_factory=dict_row)


@pytest.mark.parametrize("role", ["billie_rails_runtime", "billie_identity_runtime"])
def test_runtime_role_can_check_and_claim_the_fence(neon, role):
    with conn(role) as c:
        standby.check_fence(c, 5)            # owns the epoch
        job_guard.verify_fence(c, 5)
    with conn(role) as c:
        standby.check_fence(c, 6)            # a newer epoch from the edge claims the row
    with conn(role) as c, pytest.raises(standby.Fenced):
        standby.check_fence(c, 5)            # the old epoch is fenced, cleanly
