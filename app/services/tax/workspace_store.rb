module Tax
  # Loads and saves a person's Tax workspace (Tax::Workspace) as append-only revisions (Tax::WorkspaceRevision).
  #
  # - load: the newest revision, or a blank workspace (one individual subject) that is not saved until the
  #   person changes something, so visiting Tax never writes data.
  # - update: runs a block on the current workspace and saves the result as revision N+1, under a row lock on
  #   the person, so two tabs cannot both save revision N+1. A caller that read revision N and saves after
  #   someone else saved gets Conflict instead of silently overwriting (expected_revision).
  # - history: older revisions, newest first (each one restorable by reading it; nothing is ever rewritten).
  class WorkspaceStore
    class Conflict < StandardError; end

    KEEP_REVISIONS = 200

    def initialize(user)
      @user = user
    end

    def load
      row = revisions.latest_first.first
      row ? Workspace.new(row.content) : Workspace.blank
    end

    def update(action:, expected_revision: nil, now: Time.current)
      Tax::WorkspaceRevision.transaction do
        User.where(id: @user.id).lock.pick(:id)
        current = load
        raise Conflict if expected_revision && expected_revision.to_i != current.revision
        result = yield current
        current.data["revision"] = current.revision + 1
        current.data["meta"] = {"action" => action.to_s, "saved_at" => now.utc.iso8601}
        Tax::WorkspaceRevision.create!(user: @user, content: current.to_h, generated_at: now)
        prune!
        result.nil? ? current : result
      end
    end

    def history(limit: 30)
      revisions.latest_first.limit(limit).map { |row| {"revision" => row.revision, "action" => row.action, "saved_at" => row.generated_at, "id" => row.id} }
    end

    def revision(number)
      row = revisions.latest_first.find { |candidate| candidate.revision == number.to_i }
      row && Workspace.new(row.content)
    end

    private

    def revisions = Tax::WorkspaceRevision.where(user_id: @user.id)

    def prune!
      stale = revisions.latest_first.offset(KEEP_REVISIONS).pluck(:id)
      Tax::WorkspaceRevision.where(id: stale).delete_all if stale.any?
    end
  end
end
