import pytest

from identity_api.database_target import PRODUCTION_ENDPOINTS, local_target, release_target, verify_development, verify_target

ENDPOINT = "ep-synthetic.us-east-2.aws.neon.tech"
DIRECT = f"postgresql://identity@{ENDPOINT}/finance?sslmode=verify-full"
POOLED = DIRECT.replace("ep-synthetic.", "ep-synthetic-pooler.")


def test_local_database_cannot_use_neon_or_a_libpq_override(monkeypatch):
    with pytest.raises(RuntimeError, match="non-local"):
        local_target(DIRECT, "development")
    monkeypatch.setenv("PGHOSTADDR", "192.0.2.4")
    with pytest.raises(RuntimeError, match="override"):
        local_target("postgresql://localhost/finance_test", "test")


def test_release_target_matches_direct_host_and_requires_verified_tls(monkeypatch):
    monkeypatch.setenv("BILLIE_DB_ENV", "staging")
    monkeypatch.setenv("BILLIE_DB_HOST", ENDPOINT)
    monkeypatch.setenv("BILLIE_DB_NAME", "finance")
    monkeypatch.setenv("BILLIE_DB_TARGET_ID", "synthetic_target_51")
    assert release_target(DIRECT, migration=True)["host"] == ENDPOINT
    assert "-pooler." in release_target(POOLED, migration=False)["host"]

    for invalid in (POOLED, DIRECT.replace("ep-synthetic", "ep-other"), DIRECT.replace("verify-full", "require"),
                    DIRECT + "&options=-c%20billie.target_id%3Dsynthetic", DIRECT + "&hostaddr=192.0.2.4"):
        with pytest.raises(RuntimeError):
            release_target(invalid, migration=True)


def test_verified_target_comes_from_database_marker(sql, monkeypatch):
    monkeypatch.setenv("BILLIE_DB_ENV", "staging")
    monkeypatch.setenv("BILLIE_DB_TARGET_ID", "synthetic_target_51")
    with sql.transaction(force_rollback=True):
        sql.execute("CREATE SCHEMA billie_release")
        sql.execute("CREATE TABLE billie_release.target (singleton boolean, target_id text, environment text)")
        sql.execute("INSERT INTO billie_release.target VALUES (true, 'synthetic_target_51', 'staging')")
        connection = sql.execute("SELECT current_database() AS dbname, current_user AS user").fetchone()
        verify_target(sql, connection, migration=True)
        sql.execute("UPDATE billie_release.target SET target_id = 'wrong_target_51'")
        sql.execute("SET LOCAL billie.target_id = 'synthetic_target_51'")
        with pytest.raises(RuntimeError, match="did not confirm the approved database target"):
            verify_target(sql, connection, migration=True)


def test_refused_release_target_names_what_is_wrong_without_values(monkeypatch):
    for key in ("BILLIE_DB_ENV", "BILLIE_DB_HOST", "BILLIE_DB_NAME", "BILLIE_DB_TARGET_ID"):
        monkeypatch.delenv(key, raising=False)
    url = "postgresql://runtime@ep-synthetic-pooler.us-east-2.aws.neon.tech/finance?sslmode=require"
    with pytest.raises(RuntimeError) as refused:
        release_target(url, migration=False)
    message = str(refused.value)
    for text in ("approved database target", "BILLIE_DB_ENV must be", "BILLIE_DB_NAME is missing", "BILLIE_DB_TARGET_ID must be"):
        assert text in message
    for value in ("ep-synthetic", "finance", "runtime"):
        assert value not in message
    monkeypatch.setenv("BILLIE_DB_ENV", "staging")
    monkeypatch.setenv("BILLIE_DB_HOST", ENDPOINT)
    monkeypatch.setenv("BILLIE_DB_NAME", "finance")
    monkeypatch.setenv("BILLIE_DB_TARGET_ID", "synthetic_target_51")
    with pytest.raises(RuntimeError, match="sslmode=verify-full"):
        release_target(url, migration=False)
    with pytest.raises(RuntimeError, match="must equal BILLIE_DB_HOST"):
        release_target(POOLED, migration=True)


DEV_HOST = "ep-devsynthetic.us-east-2.aws.neon.tech"
DEV_POOLED = f"postgresql://dev@ep-devsynthetic-pooler.us-east-2.aws.neon.tech/neondb?sslmode=verify-full"
PROD_HOST = f"{PRODUCTION_ENDPOINTS[0]}.c-8.us-east-2.aws.neon.tech"
DEV_ENV = {"BILLIE_DB_ENV": "development", "BILLIE_DB_HOST": DEV_HOST, "BILLIE_DB_NAME": "neondb",
           "BILLIE_DB_TARGET_ID": "synthetic_dev_target"}


def test_development_may_use_the_pinned_neon_development_branch():
    assert local_target(DEV_POOLED, "development", DEV_ENV) == {"environment": "development", "target_id": "synthetic_dev_target"}
    assert local_target(DEV_POOLED.replace("-pooler", ""), "development", DEV_ENV)["target_id"] == "synthetic_dev_target"
    for invalid in (DEV_POOLED.replace("ep-devsynthetic", "ep-other"), DEV_POOLED.replace("verify-full", "require"),
                    DEV_POOLED.replace("/neondb", "/other")):
        with pytest.raises(RuntimeError, match="development target"):
            local_target(invalid, "development", DEV_ENV)
    with pytest.raises(RuntimeError, match="non-local"):
        local_target(DEV_POOLED, "test", DEV_ENV)


@pytest.mark.parametrize("url", [
    f"postgresql://owner@{PROD_HOST}/neondb?sslmode=verify-full",
    f"postgresql://owner@{PROD_HOST.replace('.c-8', '-pooler.c-8')}/neondb?sslmode=verify-full",
])
@pytest.mark.parametrize("environment", ["development", "test"])
def test_development_and_tests_refuse_the_production_endpoint(url, environment):
    with pytest.raises(RuntimeError, match="production database"):
        local_target(url, environment, {**DEV_ENV, "BILLIE_DB_HOST": PROD_HOST})
    with pytest.raises(RuntimeError, match="production database"):
        local_target(url, environment, DEV_ENV)
    with pytest.raises(RuntimeError, match="production database"):
        local_target(DEV_POOLED, environment, {**DEV_ENV, "BILLIE_PRODUCTION_DB_ENDPOINTS": "ep-devsynthetic"})


def test_development_connection_requires_the_development_marker(sql):
    target = {"environment": "development", "target_id": "synthetic_dev_target"}
    with sql.transaction(force_rollback=True):
        sql.execute("CREATE SCHEMA billie_release")
        sql.execute("CREATE TABLE billie_release.target (singleton boolean, environment text, target_id text)")
        sql.execute("INSERT INTO billie_release.target VALUES (true, 'development', 'synthetic_dev_target')")
        verify_development(sql, target)
        sql.execute("UPDATE billie_release.target SET environment = 'production'")
        with pytest.raises(RuntimeError, match="did not confirm the approved development database"):
            verify_development(sql, target)


SOCKET = "/Library/BillieWeather/production/run"
LOCAL_URL = f"postgresql://billie_identity_runtime@/billie_production?host={SOCKET}&port=5433"


def local_production(monkeypatch, **overrides):
    values = {"BILLIE_DB_ENV": "production", "BILLIE_DB_PROVIDER": "local-production", "BILLIE_DB_HOST": SOCKET,
              "BILLIE_DB_NAME": "billie_production", "BILLIE_DB_TARGET_ID": "synthetic_local_prod_1"} | overrides
    for key in ("BILLIE_PROD_PG_PORT", "PGPORT", "K_SERVICE", "CLOUD_RUN_JOB", "RENDER"):
        monkeypatch.delenv(key, raising=False)
    for key, value in values.items():
        monkeypatch.setenv(key, value)


def test_local_production_accepts_socket_or_loopback_on_the_production_port(monkeypatch):
    local_production(monkeypatch)
    assert release_target(LOCAL_URL, migration=False)["dbname"] == "billie_production"
    local_production(monkeypatch, BILLIE_DB_HOST="127.0.0.1")
    assert release_target("postgresql://billie_identity_runtime@127.0.0.1:5433/billie_production", migration=False)["host"] == "127.0.0.1"
    local_production(monkeypatch, BILLIE_PROD_PG_PORT="5544")
    assert release_target(LOCAL_URL.replace("5433", "5544"), migration=False)
    with pytest.raises(RuntimeError):
        release_target(LOCAL_URL, migration=False)
    local_production(monkeypatch)
    assert release_target(LOCAL_URL.replace("billie_identity_runtime", "billie_migrator"), migration=True)


@pytest.mark.parametrize("url", [LOCAL_URL.replace("5433", "5432"), LOCAL_URL.replace("&port=5433", ""),
                                 LOCAL_URL.replace("billie_identity_runtime", "billie_migrator"),
                                 LOCAL_URL.replace(SOCKET, "/tmp/other"), LOCAL_URL.replace("/billie_production", "/other"),
                                 f"postgresql://billie_identity_runtime@{ENDPOINT}:5433/billie_production?sslmode=verify-full"])
def test_local_production_refuses_other_hosts_ports_roles_and_databases(monkeypatch, url):
    local_production(monkeypatch)
    with pytest.raises(RuntimeError, match="does not match the approved database target"):
        release_target(url, migration=False)


@pytest.mark.parametrize("override", [{"BILLIE_DB_ENV": "staging"}, {"BILLIE_DB_ENV": "local"}, {"K_SERVICE": "billie-prod-identity"},
                                      {"CLOUD_RUN_JOB": "x"}, {"PGPORT": "5432"}, {"BILLIE_DB_TARGET_ID": "short"},
                                      {"BILLIE_DB_HOST": "ep-x.us-east-2.aws.neon.tech"}])
def test_local_production_refuses_wrong_environment_or_pinning(monkeypatch, override):
    local_production(monkeypatch)
    for key, value in override.items():
        monkeypatch.setenv(key, value)
    with pytest.raises(RuntimeError):
        release_target(LOCAL_URL, migration=False)


def test_neon_production_unchanged_and_not_reachable_as_local(monkeypatch):
    local_production(monkeypatch, BILLIE_DB_PROVIDER="neon", BILLIE_DB_HOST=ENDPOINT, BILLIE_DB_NAME="finance")
    assert release_target(POOLED, migration=False)["host"].startswith("ep-synthetic-pooler")
    with pytest.raises(RuntimeError):
        release_target(LOCAL_URL, migration=False)


def test_local_production_marker_comes_from_the_database(sql, monkeypatch):
    local_production(monkeypatch, BILLIE_DB_TARGET_ID="synthetic_local_prod_1")
    with sql.transaction(force_rollback=True):
        sql.execute("CREATE SCHEMA billie_release")
        sql.execute("CREATE TABLE billie_release.target (singleton boolean, target_id text, environment text)")
        sql.execute("INSERT INTO billie_release.target VALUES (true, 'synthetic_local_prod_1', 'production')")
        connection = sql.execute("SELECT current_database() AS dbname, current_user AS user").fetchone()
        verify_target(sql, connection, migration=True)
        sql.execute("UPDATE billie_release.target SET environment = 'staging'")
        with pytest.raises(RuntimeError, match="did not confirm"):
            verify_target(sql, connection, migration=True)


@pytest.mark.parametrize("url,env", [("postgresql://localhost:5433/finance_test", {}),
                                      ("postgresql://localhost/finance_test", {"PGPORT": "5433"}),
                                      ("postgresql://localhost:5544/finance_test", {"BILLIE_PROD_PG_PORT": "5544"})])
def test_development_and_tests_refuse_the_production_cluster_port(monkeypatch, url, env):
    for key in ("PGPORT", "BILLIE_PROD_PG_PORT", "BILLIE_DB_ENV"):
        monkeypatch.delenv(key, raising=False)
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    for environment in ("development", "test"):
        with pytest.raises(RuntimeError, match="Production database port"):
            local_target(url, environment)
    monkeypatch.delenv("PGPORT", raising=False)
    monkeypatch.delenv("BILLIE_PROD_PG_PORT", raising=False)
    assert local_target("postgresql://localhost:5432/finance_test", "test") is None
