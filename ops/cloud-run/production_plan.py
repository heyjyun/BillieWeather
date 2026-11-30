"""Print a review-only PostgreSQL transaction for the two existing Production runtime roles."""
from pathlib import Path

from dev_roles import rails_tables

tables = rails_tables()
print("""-- Owner review only. The existing Production release gates govern execution.
BEGIN;
DO $guard$
BEGIN
  IF current_database() <> 'neondb' OR current_user <> 'neondb_owner' OR
     NOT EXISTS (SELECT FROM billie_release.target WHERE singleton AND environment='production'
                 AND target_id='billieweather-production-sparkling-sun-34139417') THEN
    RAISE EXCEPTION 'Wrong Production release target';
  END IF;
END $guard$;
-- Narrow table-wide Identity access from the earlier release to the account columns below.
REVOKE SELECT, INSERT ON public.users, public.teams, public.memberships FROM billie_identity_runtime;
REVOKE DELETE ON identity.email_verifications FROM billie_identity_runtime;
-- Future privileges are reviewed with the migrations introducing the objects.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM billie_rails_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE USAGE, SELECT ON SEQUENCES FROM billie_rails_runtime;
REVOKE INSERT, UPDATE, DELETE ON public.schema_migrations, public.ar_internal_metadata FROM billie_rails_runtime;
""")
print((Path(__file__).parent / "runtime-grants.sql").read_text())
print("GRANT SELECT, INSERT, UPDATE, DELETE ON " + ", ".join("public." + name for name in tables) + " TO billie_rails_runtime;")
print("""-- Sequence USAGE is sufficient for nextval. Review existing delegated privileges separately.
SELECT format('GRANT USAGE ON SEQUENCE public.%I TO billie_rails_runtime', s.relname)
FROM pg_class s JOIN pg_depend d ON d.objid=s.oid JOIN pg_class t ON t.oid=d.refobjid
WHERE s.relkind='S' AND s.relnamespace='public'::regnamespace AND t.relnamespace=s.relnamespace
AND d.classid='pg_class'::regclass AND d.refclassid=d.classid AND d.deptype IN ('a','i')""")
print("AND t.relname IN (" + ", ".join("'" + name + "'" for name in tables) + ")")
print("\\gexec\nROLLBACK;")
