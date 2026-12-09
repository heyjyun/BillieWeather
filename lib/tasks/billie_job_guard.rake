namespace :billie do
  namespace :job do
    desc "Refuse to continue unless this machine owns Production jobs (BILLIE_JOB_EPOCH + signed lease file or write fence); keeps checking before every commit"
    task guard: :environment do
      require Rails.root.join("lib/billie_job_guard").to_s
      if BillieJobGuard.required?
        begin
          ActiveRecord::Base.with_connection do |connection|
            epoch = BillieJobGuard.check!(ENV, connection: connection)
            puts "Job ownership verified (epoch #{epoch})."
          end
          # From here on the lease is re-read before every COMMIT and external side effect (an expiry mid-job aborts
          # without committing); in Cloud fence mode every transaction also re-reads the fence row FOR SHARE.
          BillieJobGuard.enforce!(ENV)
        rescue BillieJobGuard::Refused, ActiveRecord::ActiveRecordError => error
          if BillieJobGuard.fence_mode?(ENV)
            # Cloud Run Job: this environment does not own writes (or the fence is unreachable): nothing to do, no retry.
            puts "Job skipped, no side effects: #{error.message}"
            exit 0
          end
          abort "Job refused: #{error.message}"
        end
      else
        puts "Job ownership guard not required for this runtime."
      end
    end
  end
end
