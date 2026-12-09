# Read-only standby, cloud write fence and process-wide read-only mode (lib/billie_standby.rb,
# lib/billie_write_fence.rb, docs/campaigns/local-first-production/APP_CHANGES.md). Inert unless BILLIE_STANDBY_MODE,
# BILLIE_STANDBY_ROLE or a trusted edge header asks for it. Named zz_ so it loads after zz_billie_origin_guard.rb.
require Rails.root.join("lib/billie_write_fence").to_s
require Rails.root.join("lib/billie_standby").to_s

Rails.application.config.middleware.insert_after BillieOriginGuard, BillieStandby

# A write refused by the standby or the fence is 503, not 500.
Rails.application.config.action_dispatch.rescue_responses.merge!(
  "ActiveRecord::ReadOnlyError" => :service_unavailable,
  "BillieWriteFence::Fenced" => :service_unavailable
)

ActiveSupport.on_load(:active_record_postgresqladapter) do
  prepend BillieWriteFence::Adapter

  # Defense in depth for a process that must never write: the session itself is read-only. Not behind a
  # transaction-mode pooler, where a session setting would leak to other clients of the same server connection.
  if BillieStandby.env_readonly?
    require Rails.root.join("lib/billie_database_pooling").to_s
    unless BillieDatabasePooling.pooled?(ENV["DATABASE_URL"])
      prepend(Module.new do
        private

        def configure_connection
          super
          internal_execute("SET default_transaction_read_only = on", "SCHEMA", allow_retry: false, materialize_transactions: false)
        end
      end)
    end
  end
end
