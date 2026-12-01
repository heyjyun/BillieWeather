module DemoStudio
  # The workspace data context (docs/architecture/demo-data-studio.md › Workspace switcher).
  #
  # The operator stays signed in as themself the whole time. The browser session only records which of the
  # operator's workspaces is selected; every finance request then reads and writes that workspace's synthetic
  # user (the data owner) instead of the operator's own records. Authentication, permissions, account settings
  # and Demo Data Studio itself keep using the signed-in operator.
  #
  # The selection is re-validated on every request and never trusted on its own: it must name this exact
  # operator (id and immutable finance_owner_uid), the operator must still be authorized (DemoStudio::Access),
  # and the workspace must be owned by that operator, ready, and backed by a synthetic user. Anything else
  # (another account signed in on this browser, a deleted or resetting workspace, revoked access) resolves to
  # no context: the person's own Personal Workspace.
  module Context
    SESSION_KEY = "demo_studio_context"

    Selection = Data.define(:workspace, :user)

    module_function

    def payload(operator, workspace)
      {"operator_id" => operator.id, "operator_uid" => operator.finance_owner_uid, "workspace_id" => workspace.id}
    end

    def resolve(operator, raw)
      return nil unless raw.is_a?(Hash) && operator.is_a?(User) && operator.persisted?
      return nil unless raw["operator_id"] == operator.id && raw["operator_uid"].present? && raw["operator_uid"] == operator.finance_owner_uid
      return nil unless Access.authorized?(operator)
      workspace = Workspace.owned_by(operator).find_by(id: raw["workspace_id"])
      return nil unless workspace&.ready? && workspace.workspace_user_id.present?
      user = workspace.workspace_user
      return nil unless user && user.id != operator.id && Workspaces.synthetic?(user) && !Access.eligible?(user)
      Selection.new(workspace: workspace, user: user)
    end

    # Workspaces the operator can switch to: ready ones, library profiles (D1–D7) first in library order.
    def choices(operator)
      Workspace.owned_by(operator).where(status: "ready").where.not(workspace_user_id: nil).to_a
        .sort_by { |workspace| [workspace.library? ? 0 : 1, workspace.library? ? workspace.profile_key : "", -workspace.created_at.to_f] }
    end

    # Short label for the sidebar avatar: the library id (D1–D7) or "S" for a simulated workspace.
    def badge(workspace) = workspace.library? ? workspace.profile_key.delete_prefix(Library::PREFIX).first(3) : "S"

    # Library profiles not imported yet (offered as "Import in Demo Data Studio").
    def missing_library(operator)
      imported = Workspace.owned_by(operator).pluck(:profile_key)
      Library.all.values.reject { |profile| imported.include?(profile.key) }
    end
  end
end
