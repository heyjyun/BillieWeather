# This configuration file will be evaluated by Puma. The top-level methods that
# are invoked here are part of Puma's configuration DSL. For more information
# about methods provided by the DSL, see https://puma.io/puma/Puma/DSL.html.
#
# Puma starts a configurable number of processes (workers) and each process
# serves each request in a thread from an internal thread pool.
#
# You can control the number of workers using ENV["WEB_CONCURRENCY"]. You
# should only set this value when you want to run 2 or more workers. The
# default is already 1. You can set it to `auto` to automatically start a worker
# for each available processor.
#
# The ideal number of threads per worker depends both on how much time the
# application spends waiting for IO operations and on how much you wish to
# prioritize throughput over latency.
#
# As a rule of thumb, increasing the number of threads will increase how much
# traffic a given process can handle (throughput), but due to CRuby's
# Global VM Lock (GVL) it has diminishing returns and will degrade the
# response time (latency) of the application.
#
# The default is set to 3 threads as it's deemed a decent compromise between
# throughput and latency for the average Rails application.
#
# Any libraries that use a connection pool or another resource pool should
# be configured to provide at least as many connections as the number of
# threads. This includes Active Record's `pool` parameter in `database.yml`.
max_threads_count = ENV.fetch("RAILS_MAX_THREADS", 5)
min_threads_count = ENV.fetch("RAILS_MIN_THREADS", max_threads_count)
threads min_threads_count, max_threads_count

# Specifies the `worker_timeout` threshold that Puma will use to wait before
# terminating a worker in development environments.
#
worker_timeout 3600 if ENV.fetch("RAILS_ENV", "development") == "development"

# Specifies the `port` that Puma will listen on to receive requests; default is 3000.
port ENV.fetch("PORT", 3000), ENV["PUMA_HOST"]

# Specifies the `environment` that Puma will run in.
#
environment ENV.fetch("RAILS_ENV") { "development" }

# Specifies the number of `workers` to boot in clustered mode.
# Workers are forked web server processes. If using threads and workers together
# the concurrency of the application would be max `threads` * `workers`.
# Workers do not work on JRuby or Windows (both of which do not support
# processes).
#
workers ENV.fetch("WEB_CONCURRENCY", 0)

# Use the `preload_app!` method when specifying a `workers` number.
# This directive tells Puma to first boot the application and load code
# before forking the application. This takes advantage of Copy On Write
# process behavior so workers use less memory.
#
preload_app!

# Allow puma to be restarted by `bin/rails restart` command.
plugin :tmp_restart

# Run the Solid Queue supervisor inside of Puma for single-server deployments.
plugin :solid_queue if ENV["SOLID_QUEUE_IN_PUMA"]

# Specify the PID file. Defaults to tmp/pids/server.pid in development.
# In other environments, only set the PID file if requested.
pidfile ENV["PIDFILE"] if ENV["PIDFILE"]

# One elected synchronizer per shared database. Puma already runs in Development and on Render.
after_booted do
  # Never in a read-only or standby process (lib/billie_standby.rb), and, with BILLIE_JOB_LEASE_FILE set (local
  # Production), only while the Mac agent's lease file says this machine owns writes (lib/billie_job_guard.rb).
  if !ENV["K_SERVICE"] && defined?(Rails) && (Rails.env.development? || Rails.env.production?)
    require Rails.root.join("lib/billie_standby").to_s
    require Rails.root.join("lib/billie_job_guard").to_s
    background_ok = -> { BillieStandby.background_writes_allowed? && BillieJobGuard.lease_permits?(ENV) }
    Thread.new do
      BillieJobGuard.enforce_thread!(ENV) # the lease is also re-read before every commit and external side effect
      loop do
        delay = 60
        begin
          Rails.application.executor.wrap do
            next unless background_ok.call
            store = Finance::Fx::Store.new
            sync = Finance::Fx::Synchronizer.new(store: store)
            sync.sync_with_history
            deadline = store.health("latest")&.fetch("retry_after", nil)
            delay = (Time.iso8601(deadline) - Time.now).clamp(60, 3600) if deadline
          end
        rescue => error
          Rails.logger.warn("FX synchronization failed (#{error.class})")
        end
        sleep delay
      end
    end
    # Daily Fixed Assets valuation review (Finance::FixedAssets::ValuationReview.run_due!): marks due reviews so the
    # pages and Billie show the reminder. Database only: no outside request, no value created. A few minutes after
    # boot, then every 24 hours.
    Thread.new do
      BillieJobGuard.enforce_thread!(ENV)
      sleep 300
      loop do
        begin
          Rails.application.executor.wrap { Finance::FixedAssetValuationRefreshJob.perform_now if background_ok.call }
        rescue => error
          Rails.logger.warn("Fixed Assets valuation review failed (#{error.class})")
        end
        sleep 86_400
      end
    end
  end
end
