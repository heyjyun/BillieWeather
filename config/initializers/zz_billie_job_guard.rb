# Job lease enforcement (lib/billie_job_guard.rb, docs/campaigns/local-first-production/APP_CHANGES.md §4). The adapter hooks
# do nothing unless a job process or thread has switched enforcement on (BillieJobGuard.enforce! / with_enforcement).
require Rails.root.join("lib/billie_job_guard").to_s

ActiveSupport.on_load(:active_record_postgresqladapter) do
  prepend BillieJobGuard::Adapter
  set_callback :checkout, :after, :billie_job_sync_session
end
