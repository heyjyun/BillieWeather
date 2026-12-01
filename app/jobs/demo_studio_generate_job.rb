# Generates or imports (DemoStudio::LibraryImporter), and then evaluates, one Demo Data Studio workspace, to
# the end, through a DemoStudio::ImportRun (the same committed, resumable steps the Studio page runs request by
# request). For the console and tests; Production queues the run and lets the page drive it, because Active Job
# runs inline there and a whole large import must not depend on one request. Re-checks authorization when it
# runs, not only when it was enqueued: the operator must still be the authorized account and own the workspace
# (ImportRun checks it again at every step).
class DemoStudioGenerateJob < ApplicationJob
  queue_as :default

  class Unauthorized < StandardError; end

  def perform(workspace_id, operator_id)
    operator = User.find_by(id: operator_id)
    raise Unauthorized unless operator && DemoStudio::Access.authorized?(operator)
    workspace = DemoStudio::Workspace.owned_by(operator).find_by(id: workspace_id) or raise Unauthorized
    result = DemoStudio::ImportRun.enqueue!(workspace, operator: operator).work!(budget: nil)
    return result if result.dig("import", "state") == "succeeded"
    raise DemoStudio::Generator::Failed, result.dig("import", "error").presence || "the import did not finish (#{result.dig("import", "state")})"
  end
end
