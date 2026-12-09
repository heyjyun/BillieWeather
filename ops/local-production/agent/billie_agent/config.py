"""Agent configuration from the environment (run-service loads defaults and $BASE/secrets/*.env first).

Secret values (the coordinator HMAC key, the Neon URL) are read into memory only and never logged.
"""
from __future__ import annotations

import os
from pathlib import Path

DEFAULT_BASE = "/Library/BillieWeather/production"
DEFAULT_CONTROL_URL = "https://api.billieweather.com/__billie/edge/v1/"
APP_ROLES = "billie_rails_runtime,billie_identity_runtime,billie_migrator"


def _int(name, default):
    v = os.environ.get(name, "")
    try:
        return int(v) if v.strip() else default
    except ValueError:
        return default


def _float(name, default):
    v = os.environ.get(name, "")
    try:
        return float(v) if v.strip() else default
    except ValueError:
        return default


class Config:
    def __init__(self, env=None):
        e = os.environ if env is None else env
        g = e.get
        self.base = Path(g("BILLIE_PROD_BASE", DEFAULT_BASE))
        self.state = self.base / "state"
        self.logs = self.base / "logs"
        self.lp_dir = Path(__file__).resolve().parents[2]          # .../ops/local-production
        self.pg_port = g("BILLIE_PROD_PG_PORT", "5433")
        self.db_name = g("BILLIE_PROD_DB_NAME", "billie_production")
        # Agent connection: the cluster owner (superuser) over the unix socket with peer authentication.
        self.pg_dsn = g("BILLIE_AGENT_PG_DSN") or "host=%s port=%s dbname=%s" % (self.base / "run", self.pg_port, self.db_name)
        # Roles granted read access to billie_agent.lease (jobs check their epoch there).
        self.fence_roles = [r for r in g("BILLIE_FENCE_ROLES", APP_ROLES).split(",") if r]
        # Fence scope: every non-superuser client backend is terminated at fence time (jobs, psql, migrations too).
        # Superuser sessions are the cluster owner's own tooling (agent, applier, backup) and never write app data.
        self.fence_all_nonsuper = g("BILLIE_FENCE_SCOPE", "nonsuperuser") != "roles"
        # Coordinator control API (FAILOVER_PROTOCOL.md section 6)
        self.control_url = g("BILLIE_COORDINATOR_URL", DEFAULT_CONTROL_URL)
        if not self.control_url.endswith("/"):
            self.control_url += "/"
        key = g("BILLIE_COORDINATOR_HMAC_KEY", "")
        kf = Path(g("BILLIE_COORDINATOR_HMAC_KEY_FILE", str(self.base / "secrets" / "coordinator-hmac-key")))
        if not key and kf.is_file():
            try:
                key = kf.read_text().strip()
            except OSError:
                key = ""
        self.hmac_key = key
        # Lease timing (milliseconds). Protocol: heartbeat every 20 s, gate open while mono < t_send + lease_ms - 10 s.
        self.heartbeat_ms = _int("BILLIE_AGENT_HEARTBEAT_MS", 20000)
        self.lease_safety_ms = _int("BILLIE_AGENT_LEASE_SAFETY_MS", 10000)
        # Start closing the fence this long before the protocol deadline so it is complete by then.
        self.fence_lead_ms = _int("BILLIE_AGENT_FENCE_LEAD_MS", 15000)
        self.http_timeout_s = _float("BILLIE_AGENT_HTTP_TIMEOUT_S", 8.0)
        self.tick_s = _float("BILLIE_AGENT_TICK_S", 0.5)
        self.watchdog = g("BILLIE_AGENT_WATCHDOG", "1") != "0"
        # Local service health
        self.rails_port = g("BILLIE_PROD_RAILS_PORT", "3100")
        self.identity_port = g("BILLIE_PROD_IDENTITY_PORT", "8200")
        self.health_urls = {
            "rails": g("BILLIE_AGENT_RAILS_HEALTH_URL", "http://127.0.0.1:%s/up" % self.rails_port),
            "identity": g("BILLIE_AGENT_IDENTITY_HEALTH_URL", "http://127.0.0.1:%s/health" % self.identity_port),
        }
        # Neon standby sync
        self.sync_slot = g("BILLIE_SYNC_SLOT", "billie_neon_standby")
        self.sync_publication = g("BILLIE_SYNC_PUBLICATION", "billie_standby")
        self.sync_target_url = g("BILLIE_SYNC_TARGET_URL", "")
        self.sync_source_url = g("BILLIE_SYNC_SOURCE_URL", "")
        self.sync_interval_s = _int("BILLIE_SYNC_INTERVAL", 1800)
        self.sync_max_interval_s = _int("BILLIE_SYNC_MAX_INTERVAL", 6 * 3600)
        self.sync_timeout_s = _int("BILLIE_SYNC_TIMEOUT", 1800)
        self.neon_cu = _float("BILLIE_NEON_CU", 0.25)                       # min CU of the Free endpoint
        self.neon_cu_hours_month = _float("BILLIE_NEON_CU_HOURS_MONTH", 100.0)
        self.neon_egress_bytes_month = _float("BILLIE_NEON_EGRESS_BYTES_MONTH", 5 * 2**30)
        self.neon_autosuspend_s = _int("BILLIE_NEON_AUTOSUSPEND_S", 300)
        self.neon_budget_backoff = _float("BILLIE_NEON_BUDGET_BACKOFF", 0.70)
        self.verify_hour = _int("BILLIE_SYNC_VERIFY_HOUR", 4)
        self.standby_release_file = Path(g("BILLIE_STANDBY_RELEASE_FILE", str(self.state / "standby-release.json")))
        # Backups and monitoring
        self.backup_hour = _int("BILLIE_BACKUP_HOUR", 3)
        self.backup_max_postpone_s = _int("BILLIE_BACKUP_MAX_POSTPONE_S", 6 * 3600)
        self.backup_load_max = _float("BILLIE_BACKUP_LOAD_MAX", 0.6)          # 1-min load average per core
        self.disk_warn_gb = _float("BILLIE_MON_DISK_WARN_GB", 15.0)
        self.disk_crit_gb = _float("BILLIE_MON_DISK_CRIT_GB", 6.0)
        self.swap_warn_mb = _float("BILLIE_MON_SWAP_WARN_MB", 2048.0)
        self.log_warn_mb = _float("BILLIE_MON_LOG_WARN_MB", 1024.0)
        self.monitor_interval_s = _int("BILLIE_MON_INTERVAL", 60)
        # Jobs
        self.jobs_enabled = g("BILLIE_AGENT_JOBS", "1") != "0"
        self.jobs = [j for j in g("BILLIE_AGENT_JOB_LIST", "fx,identity-retention,privacy-retention").split(",") if j]
        self.job_min_lease_s = _int("BILLIE_JOB_MIN_LEASE_S", 30)
        self.osascript = g("BILLIE_AGENT_OSASCRIPT", "auto")                  # auto | 0
        self.python = g("BILLIE_AGENT_PYTHON", "")

    def coordinator_configured(self) -> bool:
        return len(self.hmac_key) >= 32
