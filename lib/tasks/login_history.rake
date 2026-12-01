namespace :billie do
  namespace :login_history do
    # docs/operations/LOGIN_HISTORY.md "Recovering earlier sign-ins". Dry run unless APPLY=1.
    #   EVIDENCE=<file from ops/login-history/export_cloud_logging.py>  (optional; without it, database evidence only)
    # Prints counts only: never an address, IP or time.
    desc "Recover sign-ins recorded before the login history existed (dry run unless APPLY=1)"
    task recover: :environment do
      evidence = ENV["EVIDENCE"].presence && JSON.parse(File.read(ENV["EVIDENCE"]))
      apply = ENV["APPLY"] == "1"
      report = LoginEvents::Recovery.new(evidence: evidence).call(dry_run: !apply)
      puts JSON.generate(report.merge(applied: apply, login_events_total: LoginEvent.count))
    end

    # The log windows to export: 20 s before to 3 s after each session row's creation (a sign-in request that
    # wrote the row was in flight then). Times only, no account data. OUT=<file> (written 0600).
    desc "Write the Cloud Logging windows for billie:login_history:recover"
    task windows: :environment do
      windows = UserSession.order(:created_at).pluck(:created_at).map do |at|
        {start: (at - 20.seconds).utc.iso8601(6), end: (at + 3.seconds).utc.iso8601(6)}
      end
      File.open(ENV.fetch("OUT"), File::WRONLY | File::CREAT | File::TRUNC, 0o600) { |f| f.write(JSON.generate(windows)) }
      puts JSON.generate(windows: windows.size)
    end
  end
end
