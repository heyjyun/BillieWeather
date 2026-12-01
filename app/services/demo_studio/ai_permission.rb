module DemoStudio
  # Whose AI permission decisions apply to a Demo workspace (docs/architecture/demo-data-studio.md › Workspace switcher).
  #
  # Inside a Demo workspace the finance product's data owner is the workspace's synthetic user, which nobody can
  # sign in as, so nobody could ever give it BillieWeather AI consent or answer Ask Billie's data permission. The
  # decisions therefore belong to the person actually using it: the workspace's operator (an authorized Demo
  # Data Studio administrator). Only the permission decisions move: the data read is still the workspace's own
  # (financial tools are scoped to the synthetic user), and plan limits, personal limits and the usage meter stay
  # the workspace's, so Demo AI usage is metered and capped per workspace as before.
  module AiPermission
    module_function

    # The authorized operator of a synthetic workspace user, else nil.
    def operator_for(user)
      return nil unless user.is_a?(User) && user.persisted? && Workspaces.synthetic?(user)
      operator = Workspace.find_by(workspace_user_id: user.id)&.owner
      operator if operator && operator.id != user.id && Access.authorized?(operator)
    end

    # The account whose AI consent, AI switches and Ask Billie permission apply to this data owner.
    def decider(user) = operator_for(user) || user
  end
end
