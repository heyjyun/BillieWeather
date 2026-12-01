module DemoStudio
  # Switching into a workspace and back. Opening signs this browser in to the workspace's synthetic user so
  # every product page works on synthetic data only; the operator's own records are never shown or touched
  # there. Returning signs the operator back in, only when this browser's session holds the return ticket
  # issued by #open (server-side session, 12 hours) for this exact workspace user, and the operator is still
  # authorized.
  class SessionsController < BaseController
    TICKET_LIFETIME = 12.hours

    skip_before_action :require_operator, only: :return_to_studio

    def return_to_studio
      ticket = session[:demo_studio_return]
      return not_found unless user_signed_in? && Workspaces.synthetic?(current_user) && ticket.is_a?(Hash)
      operator = User.find_by(id: ticket["operator_id"])
      workspace = Workspace.find_by(id: ticket["workspace_id"])
      valid = operator && workspace && Time.at(ticket["issued_at"].to_i) > TICKET_LIFETIME.ago &&
        operator.finance_owner_uid == ticket["operator_uid"] && Access.authorized?(operator) &&
        workspace.owner_user_id == operator.id && workspace.owner_finance_uid == operator.finance_owner_uid &&
        workspace.workspace_user_id == current_user.id
      session.delete(:demo_studio_return)
      return not_found unless valid
      sign_in(:user, operator)
      redirect_to demo_studio_workspace_path(workspace), notice: t("billie.demo_studio.workspace.returned")
    end

    def self.ticket_for(operator, workspace)
      {"operator_id" => operator.id, "operator_uid" => operator.finance_owner_uid, "workspace_id" => workspace.id, "issued_at" => Time.current.to_i}
    end
  end
end
