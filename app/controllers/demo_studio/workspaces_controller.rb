module DemoStudio
  # Demo Data Studio: generate, preview, switch, open, reset, evaluate and delete synthetic workspaces.
  # Generation and import run as a DemoStudio::ImportRun: durable, committed steps. Create and Reset queue the
  # run and work on it for at most INLINE_BUDGET seconds (a simulated workspace or a short window finishes
  # there); the workspace page then continues it through `work` until it is finished, and reads `import`
  # (JSON) for its progress. Nothing depends on one request staying open for the whole import.
  class WorkspacesController < BaseController
    INLINE_BUDGET = 20
    # The sidebar entry opens this page for the eligible address before it is confirmed: it then shows only
    # the confirmation step. Everyone else still gets 404.
    skip_before_action :require_operator, only: :index
    before_action -> { not_found unless user_signed_in? && Access.eligible?(current_user) }, only: :index

    def index
      return render("demo_studio/verifications/prompt") unless Access.authorized?(current_user)
      @workspaces = Workspace.owned_by(current_user).order(active: :desc, created_at: :desc).to_a
      @active = @workspaces.find(&:active?)
      @library = Library.all.values
      @form = Workspace.new(profile_key: Profiles.keys.first, months: 12, base_currency: Profiles.fetch(Profiles.keys.first)[:base_currency])
    end

    def show
      @user = workspace.workspace_user
      return unless @user && workspace.ready?
      @accounts = Finance::BankAccount.where(user_id: @user.id).order(:sort_order).to_a
      @recent = Finance::Transaction.live.where(user_id: @user.id).order(booked_on: :desc, id: :desc).limit(25).to_a
      @counts = {invoices: Finance::ReceivableInvoice.where(user_id: @user.id).group(:status).count,
                 statements: Finance::Statement.where(user_id: @user.id).count, receipts: Finance::Receipt.where(user_id: @user.id).group(:status).count}
    end

    def create
      # One workspace per library profile: importing it again opens the existing one (Reset re-imports),
      # so a double click or a retried request never creates a second copy.
      if Library.key?(workspace_params[:profile_key]) && (existing = Workspace.owned_by(current_user).find_by(profile_key: workspace_params[:profile_key].to_s))
        return redirect_to(demo_studio_workspace_path(existing), notice: t("billie.demo_studio.library.exists", name: existing.name))
      end
      @form = Workspaces.build(owner: current_user, params: workspace_params)
      unless @form.errors.empty? && @form.save
        @workspaces = Workspace.owned_by(current_user).order(created_at: :desc).to_a
        @library = Library.all.values
        flash.now[:alert] = t("billie.demo_studio.workspace.invalid", errors: @form.errors.full_messages.to_sentence)
        return render(:index, status: :unprocessable_entity)
      end
      Workspaces.provision_user!(@form, owner: current_user)
      Workspaces.activate!(@form) if Workspace.owned_by(current_user).where(active: true).none?
      run_generation(@form)
    rescue Workspaces::LimitReached
      redirect_to demo_studio_root_path, alert: t("billie.demo_studio.workspace.limit", count: Workspaces::MAX_PER_OWNER)
    end

    # Deletes every synthetic record of the workspace and generates it again (same seed unless a new one
    # is given), with today's date as the new as_of.
    def reset
      return import_busy if ImportRun.new(workspace).leased?
      if (user = workspace.workspace_user)
        Workspaces.destroy_user!(user)
      end
      seed = !workspace.library? && params[:seed].presence && Integer(params[:seed].to_s, 10, exception: false)
      workspace.update!(seed: seed || workspace.seed, status: "pending", workspace_user_id: nil, summary: workspace.summary.to_h.slice("history_months"), ground_truth: {}, evaluation: {}, consistency: {}, error: nil,
        generated_at: nil, evaluated_at: nil)
      Workspaces.provision_user!(workspace, owner: current_user)
      run_generation(workspace)
    end

    def activate
      Workspaces.activate!(workspace)
      redirect_back_or_to demo_studio_root_path, notice: t("billie.demo_studio.workspace.activated", name: workspace.name)
    end

    def evaluate
      return redirect_to(demo_studio_workspace_path(workspace), alert: t("billie.demo_studio.workspace.not_ready")) unless workspace.ready?
      Evaluator.new(workspace, ai: params[:ai] == "1").call
      redirect_to demo_studio_workspace_path(workspace, anchor: "evaluation"), notice: t("billie.demo_studio.workspace.evaluated")
    end

    # Shows the workspace in the real product: selects it as this browser's data context (DemoStudio::Context).
    # The operator stays signed in as themself; every finance page then shows only the workspace's synthetic data.
    def open
      user = workspace.workspace_user
      return redirect_to(demo_studio_workspace_path(workspace), alert: t("billie.demo_studio.workspace.not_ready")) unless workspace.ready? && user && Workspaces.synthetic?(user)
      Workspaces.activate!(workspace)
      session[Context::SESSION_KEY] = Context.payload(current_user, workspace)
      redirect_to finance_dashboard_path, notice: t("billie.demo_studio.context.switched", name: workspace.name)
    end

    # The import status (JSON), the same for every client: {"workspace" => {...}, "import" => {...}}.
    def import
      render json: ImportRun.new(workspace).status
    end

    # Runs the import for up to ImportRun::BUDGET seconds and answers its status. 409 while another request
    # holds it (the page waits and asks again).
    def work
      render json: ImportRun.new(workspace).work!
    rescue ImportRun::Busy
      render json: ImportRun.new(workspace.reload).status, status: :conflict
    end

    def cancel_import
      status = ImportRun.new(workspace).cancel!
      respond_to do |format|
        format.json { render json: status }
        format.html { redirect_to demo_studio_workspace_path(workspace), notice: t("billie.demo_studio.import.cancelled") }
      end
    end

    # Continues a failed run from its last committed step.
    def retry_import
      ImportRun.new(workspace).retry!
      redirect_to demo_studio_workspace_path(workspace), notice: t("billie.demo_studio.import.retrying")
    end

    def ground_truth
      payload = {"workspace" => workspace.slice(:id, :name, :profile_key, :seed, :months, :base_currency, :currencies, :as_of, :generated_at),
                 "ground_truth" => workspace.ground_truth}
      send_data JSON.pretty_generate(payload), filename: "demo-studio-#{workspace.id}-ground-truth-#{workspace.as_of}.json", type: "application/json"
    end

    def destroy
      return import_busy if ImportRun.new(workspace).leased?
      name = workspace.name
      Workspaces.delete!(workspace)
      redirect_to demo_studio_root_path, notice: t("billie.demo_studio.workspace.deleted", name: name)
    end

    private

    def workspace_params
      params.fetch(:workspace, {}).permit(:name, :profile_key, :months, :seed, :base_currency, currencies: [])
    end

    # A request is writing this workspace's import right now: Reset and Delete wait (or Cancel first).
    def import_busy
      redirect_to demo_studio_workspace_path(workspace), alert: t("billie.demo_studio.import.busy")
    end

    def run_generation(target)
      ImportRun.enqueue!(target, operator: current_user)
      status = ImportRun.new(target.reload).work!(budget: INLINE_BUDGET)
      case status.dig("import", "state")
      when "succeeded" then redirect_to demo_studio_workspace_path(target), notice: t("billie.demo_studio.workspace.generated", name: target.name)
      when *ImportRun::ACTIVE then redirect_to demo_studio_workspace_path(target), notice: t("billie.demo_studio.import.started", name: target.name)
      else redirect_to demo_studio_workspace_path(target), alert: t("billie.demo_studio.workspace.failed")
      end
    rescue ImportRun::Busy
      redirect_to demo_studio_workspace_path(target), notice: t("billie.demo_studio.import.started", name: target.name)
    rescue => error
      Rails.logger.error("[demo_studio] generation failed for workspace #{target.id}: #{error.class}: #{error.message}")
      redirect_to demo_studio_workspace_path(target), alert: t("billie.demo_studio.workspace.failed")
    end
  end
end
