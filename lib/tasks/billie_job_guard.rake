namespace :billie do
  namespace :job do
    desc "Refuse to continue unless this machine owns Production jobs (BILLIE_JOB_EPOCH + lease file or write fence)"
    task guard: :environment do
      require Rails.root.join("lib/billie_job_guard").to_s
      if BillieJobGuard.required?
        begin
          ActiveRecord::Base.with_connection do |connection|
            epoch = BillieJobGuard.check!(ENV, connection: connection)
            puts "Job ownership verified (epoch #{epoch})."
          end
        rescue BillieJobGuard::Refused, ActiveRecord::ActiveRecordError => error
          abort "Job refused: #{error.message}"
        end
      else
        puts "Job ownership guard not required for this runtime."
      end
    end
  end
end
