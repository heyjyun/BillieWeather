"""Render the least-privilege PostgreSQL grants for the existing learning worker role."""
import argparse

from service import TARGETS

GRANTS = """GRANT SELECT, INSERT ON public.finance_learning_events, public.finance_learning_runs,
    public.finance_learning_scopes TO billie_rails_runtime;
GRANT USAGE ON SEQUENCE public.finance_learning_scopes_id_seq, public.finance_learning_events_id_seq
TO billie_rails_runtime;
-- Learning events and immutable run identity remain append-only. Financial erasure
-- cascades from the owning queue; worker updates are limited to execution state.
REVOKE UPDATE, DELETE ON public.finance_learning_events, public.finance_learning_runs, public.finance_learning_scopes FROM billie_rails_runtime;
GRANT UPDATE (heartbeat_at, status, completed_at, knowledge_version, cost_micros, usage_event_id,
              proposal_digest, published_rules, statistics) ON public.finance_learning_runs TO billie_rails_runtime;
GRANT UPDATE (last_successful_local_learning_at, last_successful_cloud_learning_at, last_successful_learning_at,
              next_cloud_learning_due_at, learning_interval_seconds, active_learning_run_id, active_learning_source,
              learning_lease_expires_at, retry_at, knowledge_version, last_processed_evidence_cursor, evidence_cursor,
              cloud_fallback_enabled, catalog_digest, published_rules, published_until, updated_at)
ON public.finance_learning_scopes TO billie_rails_runtime;
"""


def plan(target):
    environment, _, database, marker = TARGETS[target]
    # All literals are supplied by the deployment's fixed target manifest.
    return f"""BEGIN;
DO $guard$
BEGIN
  IF current_database() <> '{database}' OR NOT EXISTS (
    SELECT FROM billie_release.target WHERE singleton AND environment = '{environment}' AND target_id = '{marker}'
  ) THEN RAISE EXCEPTION 'Wrong learning grant target'; END IF;
END $guard$;
{GRANTS}
COMMIT;"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("environment", choices=TARGETS)
    print(plan(parser.parse_args().environment))
