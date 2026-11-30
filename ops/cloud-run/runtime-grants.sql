-- Apply within the owner's reviewed transaction after the database marker is verified.
-- Rails table/sequence grants are derived from the release's db/schema.rb by dev_roles.py.
GRANT USAGE ON SCHEMA public, billie_release TO billie_rails_runtime, billie_identity_runtime;
GRANT SELECT ON billie_release.target TO billie_rails_runtime, billie_identity_runtime;
GRANT SELECT ON public.schema_migrations, public.ar_internal_metadata TO billie_rails_runtime;
GRANT USAGE ON SCHEMA identity TO billie_identity_runtime;
GRANT SELECT ON identity.schema_migrations TO billie_identity_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON identity.pending_registrations, identity.oauth_flows TO billie_identity_runtime;
GRANT SELECT, INSERT, UPDATE ON identity.email_verifications TO billie_identity_runtime;

-- accounts.py reads login state and inserts Devise-compatible accounts, teams and memberships.
GRANT SELECT (id, finance_owner_uid, email, encrypted_password, google_uid, otp_required_for_login,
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
