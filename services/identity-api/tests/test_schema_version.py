"""The schema this build expects (identity_api/schema_version.py) for the local-first standby compatibility check."""
from __future__ import annotations

import hashlib
import json

from identity_api import schema, schema_version


def test_expected_lists_the_packaged_migrations():
    names = [version for version, _ in schema.migrations()]
    assert schema_version.names() == names == sorted(names)
    exp = schema_version.expected()
    assert exp == {"count": len(names), "max": names[-1],
                   "digest": hashlib.sha256("\n".join(names).encode()).hexdigest()}


def test_health_reports_the_expected_schema_without_names_or_credentials(client):
    response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["schema"] == schema_version.expected()
    assert set(body["schema"]) == {"count", "max", "digest"}
    assert "postgres" not in json.dumps(body)


def test_expected_equals_what_migrate_applied(client, sql):
    applied = sorted(row["version"] for row in sql.execute("SELECT version FROM identity.schema_migrations").fetchall())
    assert applied == schema_version.names()
