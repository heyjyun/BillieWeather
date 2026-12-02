module Tax
  # Loads and saves a person's Tax workspace (Tax::Workspace) in the dedicated Tax tables:
  # tax_workspaces (current document) and tax_workspace_revisions (append-only, hash-chained history).
  #
  # - load: the current document, or a blank workspace (one individual subject) that is not saved until the
  #   person changes something, so visiting Tax never writes data.
  # - update: runs a block on the current workspace and saves the result as revision N+1, under a row lock on
  #   the person, so two tabs cannot both save revision N+1. A caller that read revision N and saves after
  #   someone else saved gets Conflict instead of silently overwriting (expected_revision).
  # - history / revision(n): older revisions, newest first; restore!(n) saves an older document as a new revision
  #   (nothing is ever rewritten).
  # - verify: recomputes every kept revision's digest and the hash chain (tamper and gap detection).
  #
  # The interim storage (finance_insights kind "tax_workspace", before 2026-12-02) is copied by migration
  # 20261203120000 and only read again by bin/rails tax:storage:reconcile.
  class WorkspaceStore
    class Conflict < StandardError; end

    KEEP_REVISIONS = 500

    Verification = Data.define(:ok, :revisions, :problems)

    def initialize(user)
      @user = user
    end

    def load
      record = WorkspaceRecord.find_by(user_id: @user.id)
      record ? Workspace.new(record.document) : Workspace.blank
    end

    def update(action:, expected_revision: nil, now: Time.current, origin: "app")
      WorkspaceRecord.transaction do
        User.where(id: @user.id).lock.pick(:id)
        record = WorkspaceRecord.find_by(user_id: @user.id)
        current = record ? Workspace.new(record.document) : Workspace.blank(now: now)
        raise Conflict if expected_revision.present? && expected_revision.to_i != current.revision
        result = yield current
        save!(record, current, action: action, origin: origin, now: now)
        result.nil? ? current : result
      end
    end

    def history(limit: 30)
      revisions.latest_first.limit(limit).pluck(:id, :revision, :action, :origin, :created_at).map do |id, number, action, origin, at|
        {"id" => id, "revision" => number, "action" => action, "origin" => origin, "saved_at" => at}
      end
    end

    def revision(number)
      row = revisions.find_by(revision: number.to_i)
      row && Workspace.new(row.document)
    end

    # Saves the document of an older revision as a new revision (origin "restore"); the current one stays in history.
    def restore!(number, expected_revision: nil, now: Time.current)
      older = revision(number) or raise ActiveRecord::RecordNotFound
      update(action: "restored", expected_revision: expected_revision, now: now, origin: "restore") do |workspace|
        workspace.data.replace(older.to_h.merge("revision" => workspace.revision))
        workspace.audit!("restored", {"revision" => number.to_i}, now: now)
        nil
      end
    end

    def verify
      problems = []
      parent = nil
      previous = nil
      rows = revisions.order(:revision).to_a
      rows.each_with_index do |row, index|
        problems << "gap before #{row.revision}" if previous && row.revision != previous + 1
        digest = WorkspaceRecord.digest(row.document)
        problems << "digest #{row.revision}" if digest != row.document_digest || row.document["revision"].to_i != row.revision
        # The oldest kept revision may have been preceded by pruned ones: its parent is taken as recorded.
        parent = row.parent_chain_digest if index.zero?
        problems << "chain #{row.revision}" if row.parent_chain_digest != parent || WorkspaceRecord.chain(parent, row.document_digest) != row.chain_digest
        parent = row.chain_digest
        previous = row.revision
      end
      record = WorkspaceRecord.find_by(user_id: @user.id)
      if record
        last = rows.last
        problems << "current" unless last && record.revision == last.revision && record.chain_digest == last.chain_digest &&
          record.document_digest == WorkspaceRecord.digest(record.document)
      elsif rows.any?
        problems << "current missing"
      end
      Verification.new(ok: problems.empty?, revisions: rows.size, problems: problems)
    end

    private

    def revisions = WorkspaceRevision.where(user_id: @user.id)

    def save!(record, workspace, action:, origin:, now:)
      number = workspace.revision + 1
      workspace.data["revision"] = number
      workspace.data["meta"] = {"action" => action.to_s, "saved_at" => now.utc.iso8601}
      document = workspace.to_h
      digest = WorkspaceRecord.digest(document)
      parent = record&.chain_digest
      chain = WorkspaceRecord.chain(parent, digest)
      record ||= WorkspaceRecord.new(user: @user, created_at: now)
      record.update!(format: Workspace::FORMAT, revision: number, document: document, document_digest: digest, chain_digest: chain, updated_at: now)
      WorkspaceRevision.create!(workspace: record, user: @user, revision: number, format: Workspace::FORMAT, action: action.to_s.first(60),
        origin: origin, document: document, document_digest: digest, parent_chain_digest: parent, chain_digest: chain, created_at: now)
      prune!
    end

    def prune!
      stale = revisions.latest_first.offset(KEEP_REVISIONS).pluck(:id)
      WorkspaceRevision.where(id: stale).delete_all if stale.any?
    end
  end
end
