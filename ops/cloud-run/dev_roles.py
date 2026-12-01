#!/usr/bin/env python3
"""Owner-side, Development-only provisioning. Secrets stay in process memory."""
import argparse
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urlsplit

import psycopg
from psycopg import sql
from psycopg.rows import dict_row

from learning_role_plan import GRANTS as LEARNING_GRANTS

ROOT = Path(__file__).resolve().parents[2]
HOST = "ep-old-surf-be0dnct5.c-9.us-east-2.aws.neon.tech"
DATABASE = "billieweather_development"
OWNER = "billie_development_owner"
MARKER = "billieweather-development-odd-firefly-71205607"
SERVICES = ("rails", "identity")


def checked_url(value, user, pooled):
    parsed = urlsplit(value)
    params = dict(parse_qsl(parsed.query, strict_parsing=True))
    ca = params.get("sslrootcert")
    expected = HOST.replace(".", "-pooler.", 1) if pooled else HOST
    if (parsed.scheme != "postgresql" or parsed.hostname != expected or parsed.port not in (None, 5432)
            or parsed.username != user or not parsed.password or parsed.path != "/" + DATABASE
            or parsed.fragment or params.get("sslmode") != "verify-full"
            or set(params) - {"sslmode", "sslrootcert", "channel_binding", "connect_timeout"}
            or ca not in {"/etc/ssl/cert.pem", "/etc/ssl/certs/ca-certificates.crt", "system"}):
        raise ValueError("A connection failed its Development target checks")
    return parsed


def secret(service):
    name = f"billie-dev-{service}-database-url"
    return subprocess.check_output(["gcloud", "secrets", "versions", "access", "1", "--secret", name,
                                    "--project", "billieweather", "--quiet"], stderr=subprocess.DEVNULL).decode().strip()


def marker(conn, user):
    row = conn.execute("SELECT current_database(),current_user,environment,target_id FROM billie_release.target WHERE singleton").fetchone()
    if row != (DATABASE, user, "development", MARKER):
        raise ValueError("Development server marker or login mismatch")


def rails_tables():
    # Explicit release inventory. A later migration cannot confer runtime access by itself.
    return """
        account_onboarding_invitation_lists action_mailbox_inbound_emails action_text_rich_texts
        active_storage_attachments active_storage_blobs active_storage_variant_records addresses
        ai_connections ai_model_prices ai_plans ai_preferences ai_subscriptions ai_usage_events billie_cache_entries
        community_honors community_payment_methods community_support_accesses finance_audit_events
        finance_bank_accounts finance_books finance_budgets finance_capture_tokens finance_categories
        finance_category_proposals finance_category_settings finance_command_executions
        finance_currency_balances finance_custom_categories finance_fx_snapshots finance_fx_sync_states
        finance_classification_outcomes finance_insights finance_knowledge_revisions finance_learning_queues finance_local_database_audits finance_local_database_reports
        finance_local_devices finance_merchant_rules finance_merchants
        finance_module_preference_mutations finance_module_preferences finance_organize_runs
        finance_profiles finance_projects finance_receipt_matches finance_receipts
        finance_receivable_customers finance_receivable_invoices finance_receivable_payments
        finance_assistant_messages finance_recurring_rules finance_sidebar_orders finance_statement_drafts finance_statements
        finance_tags finance_transaction_links finance_transaction_tags finance_transactions
        integrations_stripe_installations invitations memberships oauth_access_grants
        oauth_access_tokens oauth_applications oauth_stripe_accounts private_storage_files
        scaffolding_absolutely_abstract_creative_concepts
        scaffolding_completely_concrete_tangible_things
        scaffolding_completely_concrete_tangible_things_assignments teams user_sessions users
        webhooks_incoming_bullet_train_webhooks webhooks_incoming_oauth_stripe_account_webhooks
        webhooks_outgoing_deliveries webhooks_outgoing_delivery_attempts webhooks_outgoing_endpoints
        webhooks_outgoing_events
    """.split()


def grant_rails(conn, tables):
    identifiers = sql.SQL(", ").join(sql.Identifier("public", name) for name in tables)
    conn.execute(sql.SQL("GRANT SELECT, INSERT, UPDATE, DELETE ON {} TO billie_rails_runtime").format(identifiers))
    # Rails needs nextval on sequences owned by those application tables only.
    sequences = conn.execute("""
        SELECT s.relname FROM pg_class s JOIN pg_depend d ON d.objid=s.oid
        JOIN pg_class t ON t.oid=d.refobjid
        WHERE s.relkind='S' AND s.relnamespace='public'::regnamespace AND t.relnamespace=s.relnamespace
        AND d.classid='pg_class'::regclass AND d.refclassid=d.classid AND d.deptype IN ('a','i')
        AND t.relname=ANY(%s)
    """, (tables,)).fetchall()
    for (sequence,) in sequences:
        conn.execute(sql.SQL("GRANT USAGE ON SEQUENCE {} TO billie_rails_runtime").format(sql.Identifier("public", sequence)))


def install_roles(conn, passwords):
    conn.execute("SELECT pg_advisory_xact_lock(38531, 601)")
    roles = [f"billie_{s}_runtime" for s in SERVICES]
    existing = {row[0] for row in conn.execute("SELECT rolname FROM pg_roles WHERE rolname=ANY(%s)", (roles,))}
    if existing and existing != set(roles):
        raise ValueError("Partial pre-existing roles require owner review")
    if not existing:
        for service, role in zip(SERVICES, roles):
            # Neon rejects pre-hashed verifiers with an internal error (XX000). It accepts only plain text over
            # the verified TLS session and stores SCRAM. Neon API roles would join neon_superuser, so SQL stays.
            conn.execute(sql.SQL("CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD {}")
                         .format(sql.Identifier(role), sql.Literal(passwords[service])))
    # Reconcile reviewed application objects after additive Development migrations.
    # The restricted column grants are restored in the same transaction.
    grant_rails(conn, rails_tables())
    conn.execute((ROOT / "ops/cloud-run/runtime-grants.sql").read_text())
    conn.execute(LEARNING_GRANTS)
    # Verify effective privileges, including PUBLIC and role membership, before committing.
    for role in roles:
        unsafe = conn.execute("""
            SELECT has_database_privilege(%s,current_database(),'CREATE')
              OR EXISTS (SELECT FROM pg_namespace WHERE nspname IN ('public','identity','billie_release')
                         AND has_schema_privilege(%s,oid,'CREATE'))
              OR EXISTS (SELECT FROM pg_roles WHERE (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
                         AND pg_has_role(%s,oid,'MEMBER'))
              OR EXISTS (SELECT FROM pg_class WHERE relnamespace IN ('public'::regnamespace,'identity'::regnamespace,
                         'billie_release'::regnamespace) AND pg_has_role(%s,relowner,'MEMBER'))
              OR has_table_privilege(%s,'billie_release.target','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
              OR has_table_privilege(%s,'public.schema_migrations','INSERT,UPDATE,DELETE,TRUNCATE')
        """, (role,) * 6).fetchone()[0]
        if unsafe:
            raise ValueError("Runtime role has excessive effective privileges")
    if conn.execute("SELECT has_any_column_privilege('billie_identity_runtime','public.finance_transactions','SELECT,INSERT,UPDATE') OR has_table_privilege('billie_identity_runtime','public.users','DELETE')").fetchone()[0]:
        raise ValueError("Identity exceeds its account boundary")
    if conn.execute("""
        SELECT has_any_column_privilege('billie_rails_runtime','public.finance_audit_events','UPDATE')
            OR has_any_column_privilege('billie_rails_runtime','public.finance_local_database_audits','UPDATE')
            OR has_any_column_privilege('billie_rails_runtime','public.finance_fx_snapshots','UPDATE')
            OR has_table_privilege('billie_rails_runtime','public.finance_fx_snapshots','DELETE')
            OR has_table_privilege('billie_rails_runtime','public.finance_fx_sync_states','DELETE')
            OR has_column_privilege('billie_rails_runtime','public.ai_usage_events','user_id','UPDATE')
    """).fetchone()[0]:
        raise ValueError("Rails exceeds the audit or FX history boundary")


def provision():
    if any(v for k, v in os.environ.items() if k.startswith("PG")):
        raise ValueError("Clear libpq environment overrides before running")
    lines = (ROOT / ".env.local").read_text().splitlines()
    config = dict(line.split("=", 1) for line in lines if "=" in line and not line.startswith("#"))
    direct = config["DATABASE_URL_UNPOOLED"].strip().strip('"').strip("'")
    checked_url(direct, OWNER, False)
    urls = {s: secret(s) for s in SERVICES}
    passwords = {s: unquote(checked_url(urls[s], f"billie_{s}_runtime", True).password) for s in SERVICES}
    if len(set(passwords.values())) != 2 or any(len(p) < 32 for p in passwords.values()):
        raise ValueError("Runtime secrets must be independent")
    ca = next(str(p) for p in map(Path, ["/etc/ssl/cert.pem", "/etc/ssl/certs/ca-certificates.crt"]) if p.is_file())
    with psycopg.connect(direct, sslrootcert=ca, connect_timeout=8) as conn:
        marker(conn, OWNER)
        install_roles(conn, passwords)
    # A retry with both roles already present verifies the original credentials without rotating them.
    sys.path.insert(0, str(ROOT / "services/identity-api"))
    from identity_api.schema import compatibility_problems, identity_schema_ready
    for service in SERVICES:
        with psycopg.connect(urls[service], sslrootcert=ca, connect_timeout=8) as conn:
            marker(conn, f"billie_{service}_runtime")
            if service == "identity":
                conn.row_factory = dict_row
                if compatibility_problems(conn) or not identity_schema_ready(conn):
                    raise ValueError("Identity schema or account metadata grants are incomplete")
    print("Development runtime roles and both pooled Secret Manager logins verified.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply-development", required=True, action="store_true")
    parser.parse_args()
    try:
        provision()
    except Exception as error:
        # Driver diagnostics and subprocess output can carry credential material.
        state = getattr(error, "sqlstate", None)
        sys.exit(f"Development provisioning stopped ({type(error).__name__}{', SQLSTATE ' + state if state else ''}). Check the marker, owner grants and version 1 secrets.")
