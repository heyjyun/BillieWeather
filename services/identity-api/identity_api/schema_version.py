"""The schema this build expects, for the local-first standby compatibility check.

Derived from the packaged migration files (never from the database, so it answers while the database is down) and
published as `schema` on GET /health: {"count": N, "max": "<latest migration>", "digest": sha256 of the sorted
migration names joined by "\\n"}. ops/local-production/lib/billie_prod/schema_compat.py computes the same digest from
git and compares it with identity.schema_migrations. Names only: no table, host or credential.
"""
from __future__ import annotations

import hashlib
from functools import lru_cache
from importlib import resources


def names() -> list[str]:
    folder = resources.files("identity_api") / "migrations"
    return sorted(entry.name.removesuffix(".sql") for entry in folder.iterdir() if entry.name.endswith(".sql"))


@lru_cache(maxsize=1)
def expected() -> dict:
    found = names()
    return {"count": len(found), "max": found[-1] if found else None,
            "digest": hashlib.sha256("\n".join(found).encode()).hexdigest()}
