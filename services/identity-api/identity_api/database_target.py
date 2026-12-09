"""Verify the PostgreSQL target before startup or an explicit schema release."""
from __future__ import annotations

import os
import re
from collections.abc import Mapping

import psycopg
from psycopg.conninfo import conninfo_to_dict

LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
URL_OPTIONS = {"host", "port", "dbname", "user", "password", "sslmode", "sslrootcert", "channel_binding", "connect_timeout"}
OVERRIDES = ("PGSERVICE", "PGSERVICEFILE", "PGHOSTADDR", "PGOPTIONS")
REMOTE_HOST = r"(?=.{1,253}\Z)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*"
NEON_HOST = r"ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech"
# Neon endpoints of the production branch. Development and tests refuse them (direct or -pooler)
# whatever else is configured. BILLIE_PRODUCTION_DB_ENDPOINTS (comma-separated) can add more.
PRODUCTION_ENDPOINTS = ("ep-raspy-sound-bdlg3br7",)
# The Production cluster on the owner's Mac (ops/local-production), BILLIE_DB_PROVIDER=local-production.
LOCAL_PRODUCTION = "local-production"
PRODUCTION_PORT_DEFAULT = "5433"


def production_port(env: Mapping[str, str] | None = None) -> str:
    env = os.environ if env is None else env
    return (env.get("BILLIE_PROD_PG_PORT") or "").strip() or PRODUCTION_PORT_DEFAULT


def refuse_production_port(ports: tuple[str | None, ...], env: Mapping[str, str]) -> None:
    """Development and tests never touch the local Production cluster, whatever host the URL names."""
    denied = {production_port(env), PRODUCTION_PORT_DEFAULT}
    if any((port or "").strip() in denied for port in ports):
        raise RuntimeError("Refusing the local Production database port outside production")


def local_host(host: str) -> bool:
    return host in LOCAL_HOSTS or (host.startswith("/") and "," not in host)


def connection_options(url: str) -> dict[str, str]:
    if any(os.getenv(key) for key in OVERRIDES):
        raise RuntimeError("Unsafe libpq environment override")
    if not url.startswith(("postgresql://", "postgres://")):
        raise RuntimeError("Expected a PostgreSQL connection URL")
    try:
        target = conninfo_to_dict(url)
    except psycopg.Error:
        raise RuntimeError("Invalid PostgreSQL connection URL") from None
    if target.keys() - URL_OPTIONS:
        raise RuntimeError("Unexpected option in PostgreSQL connection URL")
    return target


def endpoint_id(host: str) -> str:
    return host.split(".", 1)[0].removesuffix("-pooler")


def refuse_production(hosts: tuple[str, ...], env: Mapping[str, str]) -> None:
    extra = {entry.strip() for entry in env.get("BILLIE_PRODUCTION_DB_ENDPOINTS", "").split(",") if entry.strip()}
    denied = set(PRODUCTION_ENDPOINTS) | extra
    if any(endpoint_id(part) in denied for host in hosts for part in (host or "").split(",")):
        raise RuntimeError("Refusing the production database outside production")


def local_target(url: str, environment: str, env: Mapping[str, str] | None = None) -> dict[str, str] | None:
    """None for a local database; the pinned target for the Neon development branch."""
    env = os.environ if env is None else env
    target = connection_options(url)
    refuse_production((target.get("host", ""), os.getenv("PGHOST", ""), env.get("BILLIE_DB_HOST", "")), env)
    refuse_production_port((target.get("port"), os.getenv("PGPORT"), os.getenv("DATABASE_PORT")), env)
    if environment == "development" and env.get("BILLIE_DB_ENV") == "development":
        return development_target(target, env)
    hosts = (target.get("host", ""), os.getenv("PGHOST", ""))
    suffix = r"_(?:test|compat)" if environment == "test" else r"_development"
    if (env.get("BILLIE_DB_ENV") or "local") != "local" \
        or not all(not host or local_host(host) for host in hosts) \
        or not re.search(suffix + r"\Z", target.get("dbname", "")):
        raise RuntimeError(f"Refusing a non-local or incorrectly named {environment} database")
    return None


def development_target(target: dict[str, str], env: Mapping[str, str]) -> dict[str, str]:
    """Development may use a dedicated Neon development branch, pinned like a release target."""
    pinned_host = env.get("BILLIE_DB_HOST", "")
    name = env.get("BILLIE_DB_NAME", "")
    identity = env.get("BILLIE_DB_TARGET_ID", "")
    endpoint, _, suffix = pinned_host.partition(".")
    problems: list[str] = []
    if not re.fullmatch(NEON_HOST, pinned_host) or endpoint.endswith("-pooler"):
        problems.append("BILLIE_DB_HOST must be the direct Neon endpoint hostname (without -pooler)")
    if target.get("host") not in {pinned_host, f"{endpoint}-pooler.{suffix}"}:
        problems.append("the URL host must be BILLIE_DB_HOST or its -pooler form")
    if target.get("sslmode") != "verify-full":
        problems.append("the URL must set sslmode=verify-full")
    if not name or target.get("dbname") != name:
        problems.append("the URL database must equal BILLIE_DB_NAME")
    if not target.get("user"):
        problems.append("the URL has no user")
    if not re.fullmatch(r"[a-zA-Z0-9_-]{12,128}", identity):
        problems.append("BILLIE_DB_TARGET_ID must be 12-128 letters, digits, _ or -")
    if problems:
        raise RuntimeError("Development database does not match the approved development target: " + "; ".join(problems))
    return {"environment": "development", "target_id": identity}


def verify_development(conn: psycopg.Connection, target: dict[str, str]) -> None:
    """Every development connection must reach the branch whose marker says 'development'."""
    try:
        row = conn.execute("SELECT environment, target_id FROM billie_release.target WHERE singleton").fetchone()
    except psycopg.Error:
        row = None
    values = tuple(row.values()) if isinstance(row, dict) else row
    if values is None or tuple(values) != ("development", target["target_id"]):
        raise RuntimeError("Connected PostgreSQL server did not confirm the approved development database")


def local_production_target(target: dict[str, str], *, migration: bool) -> dict[str, str]:
    """BILLIE_DB_PROVIDER=local-production: a Unix socket directory or loopback on BILLIE_PROD_PG_PORT, direct only.
    verify_target then requires the server's billie_release.target marker to say 'production' with
    BILLIE_DB_TARGET_ID, exactly as for Neon."""
    pinned_host = os.getenv("BILLIE_DB_HOST", "")
    name = os.getenv("BILLIE_DB_NAME", "")
    identity = os.getenv("BILLIE_DB_TARGET_ID", "")
    port = production_port()
    problems: list[str] = []
    if os.getenv("BILLIE_DB_ENV") != "production":
        problems.append("BILLIE_DB_ENV must be production for the local-production target")
    if os.getenv("K_SERVICE") or os.getenv("CLOUD_RUN_JOB") or os.getenv("RENDER") == "true":
        problems.append("the local-production target is refused on Cloud Run and Render")
    if not (pinned_host and local_host(pinned_host) and target.get("host") == pinned_host):
        problems.append("BILLIE_DB_HOST must be a local socket directory or loopback host equal to the URL host")
    if target.get("port") != port:
        problems.append(f"the URL must set port={port}")
    if os.getenv("PGPORT") not in (None, "", port):
        problems.append(f"PGPORT must be unset or {port}")
    if not name:
        problems.append("BILLIE_DB_NAME is missing")
    elif target.get("dbname") != name:
        problems.append("the URL database must equal BILLIE_DB_NAME")
    if not target.get("user"):
        problems.append("the URL has no user")
    elif not migration and target["user"] != "billie_identity_runtime":
        problems.append("the runtime URL must use the billie_identity_runtime role")
    if not re.fullmatch(r"[a-zA-Z0-9_-]{12,128}", identity):
        problems.append("BILLIE_DB_TARGET_ID must be 12-128 letters, digits, _ or -")
    if problems:
        raise RuntimeError("PostgreSQL URL does not match the approved database target: " + "; ".join(problems))
    return target


def release_target(url: str, *, migration: bool) -> dict[str, str]:
    target = connection_options(url)
    if os.getenv("BILLIE_DB_PROVIDER") == LOCAL_PRODUCTION:
        return local_production_target(target, migration=migration)
    environment = os.getenv("BILLIE_DB_ENV", "")
    pinned_host = os.getenv("BILLIE_DB_HOST", "")
    name = os.getenv("BILLIE_DB_NAME", "")
    identity = os.getenv("BILLIE_DB_TARGET_ID", "")
    # Each failed condition is named (never a value), so a refused start says what to fix.
    problems: list[str] = []
    if environment in {"staging", "production"}:
        endpoint, _, suffix = pinned_host.partition(".")
        provider = os.getenv("BILLIE_DB_PROVIDER", "neon")
        direct_only = migration or provider != "neon"
        allowed_hosts = {pinned_host} if direct_only else {pinned_host, f"{endpoint}-pooler.{suffix}"}
        if provider == "neon":
            if not re.fullmatch(NEON_HOST, pinned_host) or endpoint.endswith("-pooler"):
                problems.append("BILLIE_DB_HOST must be the direct Neon endpoint hostname (without -pooler)")
        elif provider == "postgres":
            if not re.fullmatch(REMOTE_HOST, pinned_host) or pinned_host.endswith(".localhost"):
                problems.append("BILLIE_DB_HOST must be a remote PostgreSQL DNS name")
        else:
            problems.append("BILLIE_DB_PROVIDER must be neon or postgres")
        if target.get("sslmode") != "verify-full":
            problems.append("the URL must set sslmode=verify-full")
        if target.get("host") not in allowed_hosts:
            problems.append("the URL host must equal BILLIE_DB_HOST" if direct_only
                            else "the URL host must be BILLIE_DB_HOST or its -pooler form")
    elif environment == "local":
        if os.getenv("RENDER") == "true":
            problems.append("BILLIE_DB_ENV=local is refused on Render")
        if not (local_host(pinned_host) and target.get("host") == pinned_host):
            problems.append("BILLIE_DB_HOST must be a local host equal to the URL host")
    else:
        problems.append("BILLIE_DB_ENV must be production, staging or local")
    if not name:
        problems.append("BILLIE_DB_NAME is missing")
    elif target.get("dbname") != name:
        problems.append("the URL database must equal BILLIE_DB_NAME")
    if not target.get("user"):
        problems.append("the URL has no user")
    if not re.fullmatch(r"[a-zA-Z0-9_-]{12,128}", identity):
        problems.append("BILLIE_DB_TARGET_ID must be 12-128 letters, digits, _ or -")
    if problems:
        raise RuntimeError("PostgreSQL URL does not match the approved database target: " + "; ".join(problems))
    return target


def verify_target(conn: psycopg.Connection, target: dict[str, str], *, migration: bool) -> None:
    actual = conn.execute("""
        SELECT current_database() AS database_name, current_user AS database_role,
               target_id, environment
        FROM billie_release.target
        WHERE singleton
    """).fetchone()
    if actual is None or tuple(actual.values()) != (
        target["dbname"], target["user"], os.environ["BILLIE_DB_TARGET_ID"], os.environ["BILLIE_DB_ENV"]
    ):
        raise RuntimeError("Connected PostgreSQL server did not confirm the approved database target")
    if migration:
        return
    row = conn.execute("""
        SELECT has_database_privilege(current_database(), 'CREATE')
          OR has_table_privilege('billie_release.target', 'INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER')
          OR has_any_column_privilege('billie_release.target', 'INSERT, UPDATE')
          OR EXISTS (
            SELECT 1 FROM pg_roles r
            WHERE (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
              AND pg_has_role(current_user, r.oid, 'MEMBER')
          )
          OR EXISTS (
            SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('public', 'identity', 'billie_release')
              AND (has_schema_privilege(n.oid, 'CREATE') OR pg_has_role(current_user, n.nspowner, 'MEMBER'))
          )
          OR EXISTS (
            SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('public', 'identity', 'billie_release') AND pg_has_role(current_user, c.relowner, 'MEMBER')
          ) AS writable_schema
    """).fetchone()
    if row is None or row["writable_schema"]:
        raise RuntimeError("Runtime database role has schema or target-marker write privileges")
