"""Explicit Identity retention job. Run with `python -m identity_api.maintenance --apply`."""
from __future__ import annotations

import argparse
import os

from .config import get_settings
from .database_target import connection_options
from . import job_guard
from .db import Database
from .ratelimit import PostgresRateLimiter
from .registration import purge_registrations, utcnow


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", required=True, help="Apply Identity retention rules")
    parser.parse_args(argv)

    settings = get_settings()
    if settings.production:
        if os.getenv("BILLIE_DB_ENV") != "production" or not os.getenv("BILLIE_RELEASE_APPROVAL", "").strip():
            raise RuntimeError("Set BILLIE_DB_ENV=production and BILLIE_RELEASE_APPROVAL to the approved retention change reference")
        if connection_options(settings.database_url).get("user") != "billie_identity_runtime":
            raise RuntimeError("Production retention requires the restricted Identity runtime role")

    db = Database(settings.database_url, max_size=1, environment=settings.identity_env, env=settings.database_target_env)
    db.open()
    try:
        if job_guard.required():
            try:
                epoch = job_guard.check(db)
            except job_guard.Refused as error:
                print(f"Identity retention refused: {error}")
                return job_guard.refused_exit_code()
            job_guard.enforce()  # re-check the lease before every commit and external side effect
            print(f"Job ownership verified (epoch {epoch}).")
        deleted = purge_registrations(db, utcnow())
        limiter = PostgresRateLimiter(db, settings.hmac_key)
        while limiter.cleanup():  # expired rate_limit_windows, one batch at a time (cleanup never raises)
            pass
    except job_guard.Refused as error:  # lease lost mid-job: the transaction was rolled back
        print(f"Identity retention aborted without commit: {error}")
        return job_guard.refused_exit_code()
    finally:
        db.close()
    print(f"Identity retention applied. Deleted rows: {deleted}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
