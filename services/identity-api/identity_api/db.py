"""Database access: one psycopg 3 connection pool, explicit transactions, plain SQL.

`prepare_threshold=None` keeps the connections safe behind Neon's PgBouncer pooler.
"""
from __future__ import annotations

import os
from collections.abc import Iterator, Mapping
from contextlib import contextmanager

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from .database_target import connection_options, local_target, release_target, verify_development, verify_target
from . import job_guard
from .standby import FENCE_EPOCH, READONLY, check_fence, env_readonly


class Database:
    def __init__(self, url: str, max_size: int = 5, *, environment: str = "test", env: Mapping[str, str] | None = None):
        configure = None
        cloud_service = os.getenv("K_SERVICE")
        if cloud_service:
            expected = {"billie-dev-identity": "development", "billie-prod-identity": "production"}.get(cloud_service)
            if (expected != environment or expected != os.getenv("BILLIE_DB_ENV")
                    or connection_options(url).get("user") != "billie_identity_runtime"):
                raise RuntimeError("Cloud Run requires the matching environment and restricted Identity runtime role")
        if environment == "production":
            target = release_target(url, migration=False)

            def configure(conn: psycopg.Connection) -> None:
                verify_target(conn, target, migration=False)
        else:
            development = local_target(url, environment, env)
            if development is not None:
                def configure(conn: psycopg.Connection) -> None:
                    if cloud_service:
                        verify_target(conn, connection_options(url), migration=False)
                    else:
                        verify_development(conn, development)
        if env_readonly(os.environ) and "-pooler." not in (connection_options(url).get("host") or ""):
            # Defense in depth for a process that must never write (BILLIE_STANDBY_MODE=readonly). Not behind a
            # transaction-mode pooler, where a session setting would leak to other clients of the server connection.
            inner = configure

            def configure(conn: psycopg.Connection) -> None:  # noqa: F811
                if inner is not None:
                    inner(conn)
                conn.execute("SET default_transaction_read_only = on")
        self.pool = ConnectionPool(
            url,
            min_size=0,
            max_size=max_size,
            kwargs={"autocommit": True, "prepare_threshold": None, "row_factory": dict_row, "application_name": "billieweather-identity-api"},
            configure=configure,
            open=False,
        )

    def open(self) -> None:
        self.pool.open(wait=False)

    def close(self) -> None:
        self.pool.close()

    @contextmanager
    def transaction(self) -> Iterator[psycopg.Connection]:
        """One transaction: committed when the block succeeds, rolled back on any exception."""
        with self.pool.connection() as conn:
            with conn.transaction():
                if READONLY.get():  # read-only standby request: the database itself refuses writes
                    conn.execute("SET TRANSACTION READ ONLY")
                epoch = FENCE_EPOCH.get()
                if epoch is not None:  # Cloud Run write mode: Neon write fence (standby.py)
                    check_fence(conn, epoch)
                job_guard.begin_check(conn)  # scheduled job in Cloud fence mode (job_guard.enforce)
                yield conn
                job_guard.pre_commit(conn)  # lease lost mid-job: raise, so the transaction rolls back
