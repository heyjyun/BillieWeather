module DemoStudio
  # Imports library profiles (D1–D7) for the Demo Data Studio operator from a shell, through exactly the steps the
  # Studio page uses (Workspaces.build / provision_user!, ImportRun.enqueue! and work!), with no request timeout.
  # Used for authorized Production preparation (lib/tasks/demo_studio_library.rake).
  #
  # Per profile: a ready workspace is kept as it is (unless reset: true); a workspace that is not ready (failed, or
  # left "generating" by the old synchronous import) is Reset like the Studio's Reset button (its synthetic user
  # and every record it owns are deleted, then a new one is provisioned); a missing one is created. Only the
  # operator's own workspaces and their synthetic users are ever touched.
  class LibraryBatch
    Result = Data.define(:profile_key, :workspace_id, :action, :state, :error, :counts)

    def initialize(operator, reset: false, log: nil)
      raise ArgumentError, "the operator must be an authorized Demo Data Studio administrator" unless Access.authorized?(operator)
      @operator = operator
      @reset = reset
      @log = log
    end

    def import!(profile_keys)
      profile_keys.map { |key| import_one(key) }
    end

    def self.counts(workspace)
      user_id = workspace.workspace_user_id
      return {} unless user_id
      {accounts: Finance::BankAccount.where(user_id: user_id).count, transactions: Finance::Transaction.where(user_id: user_id).count,
       invoices: Finance::ReceivableInvoice.where(user_id: user_id).count, recurring: Finance::RecurringRule.where(user_id: user_id).count,
       budgets: Finance::Budget.where(user_id: user_id).count, fixed_assets: Finance::FixedAsset.where(user_id: user_id).count}
    end

    private

    def import_one(key)
      key = key.to_s.start_with?(Library::PREFIX) ? key.to_s : "#{Library::PREFIX}#{key}"
      raise ArgumentError, "unknown library profile #{key}" unless Library.key?(key)
      workspace = Workspace.owned_by(@operator).find_by(profile_key: key)
      action = if workspace.nil?
        workspace = create(key)
        "created"
      elsif workspace.ready? && !@reset
        return result(workspace, "kept")
      elsif ImportRun.new(workspace).active? && !@reset && ImportRun.new(workspace).workable?
        "continued"
      else
        reset(workspace)
        "reset"
      end
      say "#{key}: #{action} workspace #{workspace.id}, importing…"
      ImportRun.enqueue!(workspace.reload, operator: @operator) unless ImportRun.new(workspace).active?
      ImportRun.new(workspace.reload).work!(budget: nil, operator: @operator)
      result(workspace.reload, action)
    end

    def create(key)
      workspace = Workspaces.build(owner: @operator, params: {profile_key: key})
      raise ArgumentError, workspace.errors.full_messages.to_sentence unless workspace.errors.empty? && workspace.save
      Workspaces.provision_user!(workspace, owner: @operator)
      Workspaces.activate!(workspace) if Workspace.owned_by(@operator).where(active: true).none?
      workspace
    end

    # The Studio's Reset (DemoStudio::WorkspacesController#reset).
    def reset(workspace)
      raise ImportRun::Busy if ImportRun.new(workspace).leased?
      Workspaces.destroy_user!(workspace.workspace_user) if workspace.workspace_user
      workspace.update!(status: "pending", workspace_user_id: nil, summary: workspace.summary.to_h.slice("history_months"), ground_truth: {},
        evaluation: {}, consistency: {}, error: nil, generated_at: nil, evaluated_at: nil)
      Workspaces.provision_user!(workspace, owner: @operator)
    end

    def result(workspace, action)
      run = workspace.summary.to_h["import"].to_h
      outcome = Result.new(profile_key: workspace.profile_key, workspace_id: workspace.id, action: action,
        state: workspace.ready? ? "ready" : (run["state"] || workspace.status), error: workspace.error.presence || run["error"], counts: self.class.counts(workspace))
      say "#{outcome.profile_key}: #{outcome.action} → #{outcome.state} #{outcome.counts.to_json} #{outcome.error}".strip
      outcome
    end

    def say(line) = @log&.call(line)
  end
end
