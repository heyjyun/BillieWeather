module BillieCommand
  module Handlers
    # Shared by the tax.* commands (docs/architecture/tax-department.md, "Billie in Tax"). They act on the person's Tax
    # workspace through Tax::WorkspaceStore and Tax::Assistant / Tax::Proposals only, for the active tax subject and the
    # requested (default: current) tax year. Every change is a new workspace revision; undo restores the revision that
    # was current before, and only while nothing else has changed since (otherwise Conflict).
    module TaxSupport
      def undo(payload)
        current = tax_store.load.revision
        raise Base::Conflict unless current == payload["after"].to_i
        before = payload["before"].to_i
        if before.zero?
          tax_store.update(action: "billie_undo", expected_revision: current) do |workspace|
            workspace.data.replace(Tax::Workspace.blank.to_h.merge("revision" => workspace.revision))
            nil
          end
        else
          tax_store.restore!(before, expected_revision: current)
        end
        {type: "undone", count: 1}
      rescue Tax::WorkspaceStore::Conflict, ActiveRecord::RecordNotFound
        raise Base::Conflict
      end

      private

      def tax_store = @tax_store ||= Tax::WorkspaceStore.new(user)

      # A link to a Tax page, or nil when the surface's URL builder does not offer that destination (each surface
      # allowlists its destinations; a missing link must never fail the command).
      def tax_url(name, **params)
        url(name, **params)
      rescue ArgumentError, NoMethodError
        nil
      end

      def tax_year_for(step)
        year = step.params["tax_year"].to_i
        ((today.year - 4)..(today.year + 1)).cover?(year) ? year : today.year
      end

      def tax_subject_id = tax_store.load.active_subject["id"]

      def tax_assistant(step) = Tax::Assistant.new(user: user, store: tax_store, subject_id: tax_subject_id, tax_year: tax_year_for(step), today: today)

      def tax_version = {"tax_workspace" => tax_store.load.revision.to_s}

      def tax_undo_payload(before) = {"before" => before, "after" => tax_store.load.revision}
    end
  end
end
