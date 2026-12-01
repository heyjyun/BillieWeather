module DemoStudio
  # The workspace switcher (DemoStudio::Context): selects which dataset the finance product shows for the
  # signed-in operator. Never signs anyone in or out. Only the authorized operator (BaseController) may switch;
  # everyone else gets 404. Switching back to the Personal Workspace is always allowed for a signed-in person,
  # so a stale selection can always be cleared.
  class ContextsController < BaseController
    skip_before_action :require_operator, only: :personal

    # POST /demo-studio/context {workspace_id}
    def create
      workspace = Workspace.owned_by(current_user).find(params.require(:workspace_id))
      user = workspace.workspace_user
      unless workspace.ready? && user && Workspaces.synthetic?(user)
        return redirect_back_or_to(demo_studio_root_path, alert: t("billie.demo_studio.workspace.not_ready"), status: :see_other)
      end
      Workspaces.activate!(workspace)
      session[Context::SESSION_KEY] = Context.payload(current_user, workspace)
      redirect_to switch_destination, notice: t("billie.demo_studio.context.switched", name: workspace.name), status: :see_other
    end

    # DELETE /demo-studio/context
    def personal
      return not_found unless user_signed_in?
      session.delete(Context::SESSION_KEY)
      redirect_to switch_destination, notice: t("billie.demo_studio.context.personal"), status: :see_other
    end

    private

    # Stay on the same product page in the new context (a same-origin finance path), else the Overview.
    def switch_destination
      path = params[:return_to].to_s
      return finance_dashboard_path unless path.start_with?("/") && !path.start_with?("//")
      recognized = Rails.application.routes.recognize_path(path, method: :get)
      recognized[:controller].to_s.start_with?("finance/", "demo_studio/") ? path : finance_dashboard_path
    rescue ActionController::RoutingError
      finance_dashboard_path
    end
  end
end
