module DemoStudio
  # A durable, resumable import of one workspace (a library profile, DemoStudio::LibraryImporter, or a
  # simulated one, DemoStudio::Generator), followed by its evaluation. It replaces running the whole import
  # inside the request that asked for it, which Cloud Run cuts off at 300 seconds.
  #
  # State lives in PostgreSQL on the workspace row: summary["import"] holds the run (id, state, stage,
  # checkpoint, attempts, lease, timestamps, error) and `status` follows it (pending while queued,
  # generating while it runs, ready only after the last import step committed, failed). Every step is one
  # database transaction that also saves the checkpoint it reached, so a step is either fully written and
  # recorded or not at all; an interrupted run continues from its last committed step.
  #
  # Execution: Production runs on Cloud Run with CPU throttled outside requests and Active Job inline, so
  # no thread or queue may run after a response. Work therefore happens inside a request: #work! runs
  # steps for up to BUDGET seconds (far below the 300 s limit) under a lease, and the Studio page asks for
  # more until the run is finished. If nobody asks (the page was closed), the run waits, durable, and the
  # next request resumes it; `bin/rails demo_studio:imports:work` drains runs from a shell. Only one worker
  # holds a run at a time (row lock + lease), so a double click or two tabs never import twice.
  #
  # States: queued -> running -> succeeded | failed | cancelled. A failing step rolls back, is retried up to
  # MAX_ATTEMPTS times (the error is kept), then the run fails; #retry! continues a failed run from its
  # checkpoint. #cancel! stops it between steps; Reset removes whatever a cancelled or failed run wrote.
  # A workspace left "pending"/"generating" by the old synchronous import (no run) is reported as
  # interrupted and failed, never as complete: its request was cut off and its single transaction rolled back.
  class ImportRun
    BUDGET = 100 # seconds of work per request
    LEASE = BUDGET + 60
    MAX_ATTEMPTS = 3
    ACTIVE = %w[queued running].freeze
    FINAL = %w[succeeded failed cancelled].freeze

    class Busy < StandardError; end

    attr_reader :workspace

    # Queues a run for a workspace whose synthetic user is provisioned. Idempotent: an active run is returned
    # as it is. Refuses a workspace that already holds data (Reset provisions a new synthetic user first).
    def self.enqueue!(workspace, operator:)
      workspace.with_lock do
        run = workspace.summary.to_h["import"]
        return new(workspace) if run && ACTIVE.include?(run["state"])
        user = workspace.workspace_user or raise Generator::Failed, "workspace has no synthetic user"
        if workspace.ready? || Workspaces.populated?(user)
          raise Generator::Failed, "workspace already holds imported data; use Reset to import again"
        end
        now = Time.current.utc.iso8601(3)
        record = {"id" => SecureRandom.uuid, "kind" => workspace.library? ? "library" : "simulated", "state" => "queued", "stage" => "queued",
                  "checkpoint" => nil, "attempts" => 0, "operator_user_id" => operator.id, "queued_at" => now, "updated_at" => now}
        workspace.update!(status: "pending", error: nil, summary: workspace.summary.to_h.merge("import" => record))
      end
      new(workspace)
    end

    # Every workspace with an active run whose lease is free, oldest first (for the rake task).
    def self.pending(scope = Workspace.all)
      scope.where(status: %w[pending generating]).order(:updated_at).select { |workspace| new(workspace).workable? }
    end

    def initialize(workspace)
      @workspace = workspace
    end

    def record = @workspace.summary.to_h["import"]

    def state
      return record["state"] if record
      # The old synchronous import: a request cut off at 300 s rolled its single transaction back.
      %w[pending generating].include?(@workspace.status) ? "interrupted" : nil
    end

    def active? = ACTIVE.include?(state)

    def workable?
      active? && !leased?
    end

    def leased?
      until_at = record&.dig("lease_until")
      until_at.present? && Time.iso8601(until_at) > Time.current
    end

    # Status for the Studio page and the JSON API (DemoStudio::WorkspacesController#import).
    def status
      reconcile_interrupted!
      run = record || {}
      progress = run["progress"] || {}
      {"workspace" => {"id" => @workspace.to_param, "status" => @workspace.status, "ready" => @workspace.ready?},
       "import" => {"id" => run["id"], "kind" => run["kind"], "state" => state, "stage" => run["stage"],
                    "stage_index" => progress["stage_index"], "stages" => progress["stages"], "done" => progress["done"], "total" => progress["total"],
                    "attempts" => run["attempts"].to_i, "max_attempts" => MAX_ATTEMPTS, "error" => run["error"] || @workspace.error.presence,
                    "queued_at" => run["queued_at"], "started_at" => run["started_at"], "heartbeat_at" => run["heartbeat_at"],
                    "finished_at" => run["finished_at"], "cancel_requested" => run["cancel_requested_at"].present?,
                    "complete" => run["state"] == "succeeded" && @workspace.ready?, "workable" => workable?}}
    end

    # Runs steps for up to `budget` seconds (nil: until finished). Returns #status. Raises Busy when another
    # worker holds the lease.
    def work!(budget: BUDGET, operator: nil)
      reconcile_interrupted!
      return status unless active?
      token = acquire!
      deadline = budget && monotonic + budget
      begin
        loop do
          step!(token)
          run = record
          # Finished, failed for good, cancelled, or the lease was lost: stop. A failed attempt that may
          # be retried goes round again (the error is kept on the run).
          break unless run && ACTIVE.include?(run["state"]) && run["lease_token"] == token
          break if deadline && monotonic >= deadline
        end
      ensure
        release!(token)
      end
      status
    end

    def cancel!
      @workspace.with_lock do
        run = record
        next unless run && ACTIVE.include?(run["state"])
        if leased?
          save!(run.merge("cancel_requested_at" => now))
        else
          finish!(run, "cancelled", error: "Cancelled by the operator. Reset removes anything this import wrote.")
        end
      end
      status
    end

    # Continues a failed run from its last checkpoint.
    def retry!
      @workspace.with_lock do
        run = record
        next unless run && run["state"] == "failed"
        save!(run.merge("state" => "queued", "attempts" => 0, "error" => nil, "finished_at" => nil), status: run["checkpoint"] ? "generating" : "pending")
      end
      status
    end

    private

    def now = Time.current.utc.iso8601(3)

    def monotonic = Process.clock_gettime(Process::CLOCK_MONOTONIC)

    # Only rows the old import left behind: a workspace being created or reset right now is queued within
    # the same request, so a row that has stayed pending or generating without a run for minutes is stale.
    def reconcile_interrupted!
      return unless record.nil? && state == "interrupted" && @workspace.updated_at < 10.minutes.ago
      @workspace.with_lock do
        next unless @workspace.summary.to_h["import"].nil? && %w[pending generating].include?(@workspace.status)
        message = "Interrupted: an earlier import ran inside one request and was cut off before it finished, so it wrote nothing. Reset imports again."
        @workspace.update!(status: "failed", error: message,
          summary: @workspace.summary.to_h.merge("import" => {"id" => nil, "kind" => @workspace.library? ? "library" : "simulated", "state" => "failed",
                                                              "stage" => "interrupted", "attempts" => 0, "error" => message, "finished_at" => now}))
      end
    end

    def acquire!
      token = SecureRandom.hex(8)
      @workspace.with_lock do
        run = record
        raise Busy, "another request is running this import" if leased?
        save!(run.merge("lease_token" => token, "lease_until" => (Time.current + LEASE).utc.iso8601(3), "heartbeat_at" => now))
      end
      token
    end

    def release!(token)
      @workspace.with_lock do
        run = record
        next unless run && run["lease_token"] == token
        save!(run.merge("lease_token" => nil, "lease_until" => nil))
      end
    rescue => error
      Rails.logger.error("[demo_studio] import lease release failed for workspace #{@workspace.id}: #{error.class}")
    end

    # One committed step (or one failed attempt, recorded on the run).
    def step!(token)
      run = @workspace.reload.summary.to_h["import"]
      return unless run && run["lease_token"] == token && ACTIVE.include?(run["state"])
      if run["cancel_requested_at"]
        @workspace.with_lock { finish!(record, "cancelled", error: "Cancelled by the operator. Reset removes anything this import wrote.") }
        return
      end
      authorize!(run)
      checkpoint = run["checkpoint"]
      ActiveRecord::Base.transaction do
        @workspace.lock!
        run = record
        if checkpoint.nil?
          checkpoint = start
          run = run.merge("state" => "running", "started_at" => run["started_at"] || now)
        elsif checkpoint["stage"] == "evaluate"
          Evaluator.new(@workspace).call
          @workspace.reload
          checkpoint = checkpoint.merge("stage" => "done")
        else
          checkpoint = importer.step!(checkpoint)
          checkpoint = checkpoint.merge("stage" => "evaluate") if checkpoint["stage"] == "done"
          @workspace.reload
        end
        run = run.merge("checkpoint" => checkpoint, "stage" => checkpoint["stage"], "attempts" => 0, "error" => nil,
          "heartbeat_at" => now, "lease_until" => (Time.current + LEASE).utc.iso8601(3), "progress" => progress(checkpoint))
        if checkpoint["stage"] == "done"
          finish!(run, "succeeded")
        else
          save!(run, status: (checkpoint["stage"] == "evaluate") ? @workspace.status : "generating")
        end
      end
    rescue => error
      failed_step!(token, error)
    end

    # The first step: the checks the importer makes before writing anything.
    def start
      if @workspace.library?
        importer.start!
      else
        # Simulated workspaces are small: generated in one step (one transaction), as before.
        Generator.new(@workspace).call
        {"stage" => "evaluate"}
      end
    end

    def importer = @importer ||= LibraryImporter.new(@workspace)

    def progress(checkpoint)
      return {"stage" => checkpoint["stage"]} unless @workspace.library? && LibraryImporter::STAGES.include?(checkpoint["stage"])
      importer.progress(checkpoint)
    end

    # The operator must still be the authorized account and own the workspace, at every step.
    def authorize!(run)
      operator = User.find_by(id: run["operator_user_id"])
      unless operator && Access.authorized?(operator) && Workspace.owned_by(operator).exists?(id: @workspace.id)
        raise DemoStudioGenerateJob::Unauthorized, "the operator is no longer authorized for this workspace"
      end
    end

    def failed_step!(token, error)
      message = "#{error.class}: #{error.message}".first(2000)
      Rails.logger.error("[demo_studio] import step failed for workspace #{@workspace.id}: #{error.class}: #{error.message.to_s.lines.first.to_s.strip.first(200)}")
      @workspace.reload.with_lock do
        run = record
        next unless run
        attempts = run["attempts"].to_i + 1
        permanent = error.is_a?(Generator::Failed) || error.is_a?(DemoStudioGenerateJob::Unauthorized) || attempts >= MAX_ATTEMPTS
        if permanent
          finish!(run.merge("attempts" => attempts), "failed", error: message)
        else
          save!(run.merge("attempts" => attempts, "error" => message, "heartbeat_at" => now))
        end
      end
    end

    def finish!(run, final, error: nil)
      status = case final
      when "succeeded" then @workspace.status # ready, set by the last import step
      else (@workspace.status == "ready") ? "ready" : "failed"
      end
      save!(run.merge("state" => final, "finished_at" => now, "lease_token" => nil, "lease_until" => nil, "error" => error), status: status,
        error: (final == "succeeded" || status == "ready") ? @workspace.error : error)
    end

    def save!(run, status: @workspace.status, error: @workspace.error)
      run = run.merge("updated_at" => now)
      @workspace.update_columns(summary: @workspace.summary.to_h.merge("import" => run), status: status, error: error, updated_at: Time.current)
    end
  end
end
