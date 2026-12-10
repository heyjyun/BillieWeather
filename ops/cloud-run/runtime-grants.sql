-- Apply within the owner's reviewed transaction after the database marker is verified.
-- dev_roles.py grants the reviewed Rails table inventory and its owned sequences first.
-- The two immutable audit models allow erasure with the user's data. FX stores preserve history.
REVOKE UPDATE ON public.finance_knowledge_revisions FROM billie_rails_runtime;
REVOKE UPDATE ON public.finance_audit_events, public.finance_local_database_audits FROM billie_rails_runtime;
REVOKE UPDATE, DELETE ON public.finance_fx_snapshots FROM billie_rails_runtime;
REVOKE DELETE ON public.finance_fx_sync_states FROM billie_rails_runtime;
REVOKE UPDATE ON public.finance_classification_outcomes FROM billie_rails_runtime;
GRANT UPDATE (correct, reviewed_at, current_prediction) ON public.finance_classification_outcomes TO billie_rails_runtime;
REVOKE UPDATE ON public.ai_usage_events FROM billie_rails_runtime;
GRANT UPDATE (status, error_code, model, reserved_until, input_tokens, output_tokens, cost_micros,
              usage_reported, provider_attempts, duration_ms, accounted_tokens, accounted_cost_micros, tool_calls, estimated_cost_micros, actual_cost_micros,
              billing_quantity, billing_unit, decision_confidence)
ON public.ai_usage_events TO billie_rails_runtime;
GRANT USAGE ON SCHEMA public, billie_release TO billie_rails_runtime, billie_identity_runtime;
GRANT SELECT ON billie_release.target TO billie_rails_runtime, billie_identity_runtime;
GRANT SELECT ON public.schema_migrations, public.ar_internal_metadata TO billie_rails_runtime;
GRANT USAGE ON SCHEMA identity TO billie_identity_runtime;
GRANT SELECT ON identity.schema_migrations TO billie_identity_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON identity.pending_registrations, identity.oauth_flows TO billie_identity_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON identity.email_verifications TO billie_identity_runtime;
-- Shared rate-limit windows (Identity migrations 0003/0004): upsert, read and bounded cleanup.
GRANT SELECT, INSERT, UPDATE, DELETE ON identity.rate_limit_windows TO billie_identity_runtime;

-- accounts.py reads login state and inserts Devise-compatible accounts, teams and memberships.
-- Identity never reads OTP state: otp_required_for_login moved to legacy_authentication_states in migration
-- 20261203200000, so neither that column nor that table is granted.
GRANT SELECT (id, finance_owner_uid, email, encrypted_password, google_uid,
              locked_at, failed_attempts, platform_agent_of_id),
      INSERT (email, encrypted_password, nickname, usage_region, usage_region_pending, locale,
              google_uid, ability_cache, created_at, updated_at),
      UPDATE (current_team_id, failed_attempts, google_uid, updated_at)
ON public.users TO billie_identity_runtime;
GRANT SELECT (id), INSERT (name, time_zone, created_at, updated_at)
ON public.teams TO billie_identity_runtime;
GRANT INSERT (user_id, team_id, user_email, role_ids, created_at, updated_at)
ON public.memberships TO billie_identity_runtime;
GRANT USAGE ON SEQUENCE public.users_id_seq, public.teams_id_seq, public.memberships_id_seq TO billie_identity_runtime;
