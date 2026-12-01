# Generates or imports (DemoStudio::LibraryImporter), and then evaluates, one Demo Data Studio workspace. Re-checks authorization when it runs, not
# only when it was enqueued: the operator must still be the authorized account and own the workspace.
class DemoStudioGenerateJob < ApplicationJob
  queue_as :default

  class Unauthorized < StandardError; end

  def perform(workspace_id, operator_id)
    operator = User.find_by(id: operator_id)
    raise Unauthorized unless operator && DemoStudio::Access.authorized?(operator)
    workspace = DemoStudio::Workspace.owned_by(operator).find_by(id: workspace_id) or raise Unauthorized
    (workspace.library? ? DemoStudio::LibraryImporter : DemoStudio::Generator).new(workspace).call
    DemoStudio::Evaluator.new(workspace.reload).call
  end
end
