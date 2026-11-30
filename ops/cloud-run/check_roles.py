"""Integration rehearsal inside the isolated build-worker PostgreSQL container only."""
import os

import psycopg
from psycopg.rows import dict_row

from dev_roles import SERVICES, install_roles
from identity_api.accounts import create_account
from identity_api.database_target import verify_target
from identity_api.schema import compatibility_problems, identity_schema_ready, migrate

db = "billie_container_test"
host = "127.0.0.1"
if os.environ["DATABASE_URL"] != f"postgresql://postgres@{host}/{db}":
    raise SystemExit("Isolated rehearsal URL required")
passwords = {s: os.environ[f"FIXTURE_{s.upper()}_PASSWORD"] for s in SERVICES}
with psycopg.connect(os.environ["DATABASE_URL"], row_factory=dict_row) as conn:
    migrate(conn)
    conn.execute("CREATE SCHEMA billie_release")
    conn.execute("CREATE TABLE billie_release.target (singleton boolean PRIMARY KEY, environment text, target_id text)")
    conn.execute("INSERT INTO billie_release.target VALUES (true,'local','synthetic_role_fixture')")
with psycopg.connect(os.environ["DATABASE_URL"]) as owner:
    install_roles(owner, passwords)
with psycopg.connect(os.environ["DATABASE_URL"]) as owner:
    install_roles(owner, passwords)
os.environ.update(BILLIE_DB_ENV="local", BILLIE_DB_TARGET_ID="synthetic_role_fixture")
for service in SERVICES:
    user = f"billie_{service}_runtime"
    with psycopg.connect(host=host, dbname=db, user=user, password=passwords[service], row_factory=dict_row) as conn:
        verify_target(conn, {"dbname": db, "user": user}, migration=False)
        if service == "identity":
            assert not compatibility_problems(conn) and identity_schema_ready(conn)
            create_account(conn, email="rehearsal@example.invalid", encrypted_password="synthetic-fixture",
                           usage_region="US", nickname="Synthetic", locale="en")
            assert not conn.execute("SELECT has_column_privilege(current_user,'public.users','otp_secret','SELECT') AS ok").fetchone()["ok"]
        else:
            assert conn.execute("SELECT has_table_privilege(current_user,'public.finance_transactions','INSERT') AS ok").fetchone()["ok"]
            assert not conn.execute("SELECT has_any_column_privilege(current_user,'public.finance_audit_events','UPDATE') AS ok").fetchone()["ok"]
            assert not conn.execute("SELECT has_table_privilege(current_user,'public.finance_fx_snapshots','DELETE') AS ok").fetchone()["ok"]
            assert conn.execute("SELECT has_column_privilege(current_user,'public.ai_usage_events','status','UPDATE') AS ok").fetchone()["ok"]
            assert not conn.execute("SELECT has_column_privilege(current_user,'public.ai_usage_events','user_id','UPDATE') AS ok").fetchone()["ok"]
        conn.rollback()
print("BILLIE_CHECK restricted grants, rerun, protected marker, schema readiness, account creation and rollback passed")
