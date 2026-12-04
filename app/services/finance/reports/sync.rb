module Finance
  module Reports
    # Desktop ↔ cloud sync of saved report definitions and personal templates (Finance::ReportDefinition;
    # local SQLite report_definitions, migration 0035). Last-writer never silently wins:
    #   - every change carries the revision (cloud lock_version) the device last saw;
    #   - a change whose baseRevision is stale is refused as a CONFLICT and the server copy is returned, so the
    #     app keeps the person's version as a separate copy instead of overwriting either one;
    #   - deletes are tombstones (deleted_at) and travel like any other change.
    # Snapshots and export history stay on the device that made them (they are immutable artifacts, and a
    # snapshot's result can be large); only definitions and templates sync.
    class Sync
      MAX_CHANGES = 200
      KEYS = %w[uuid kind status title origin templateKey templateVersion definition].freeze
      UUID = /\A\h{8}-\h{4}-\h{4}-\h{4}-\h{12}\z/

      def initialize(user)
        @user = user
      end

      def pull(since: nil)
        scope = ReportDefinition.for_user(@user).order(:updated_at, :id)
        scope = scope.where("updated_at > ?", since) if since
        {"definitions" => scope.limit(1000).map { |row| self.class.json(row) }, "serverTime" => Time.current.utc.iso8601(6)}
      end

      def push(changes)
        raise ArgumentError, "too many changes" if !changes.is_a?(Array) || changes.size > MAX_CHANGES
        applied = []
        conflicts = []
        rejected = []
        changes.each do |change|
          next rejected << {"uuid" => change.is_a?(Hash) ? change["uuid"].to_s.first(36) : nil, "error" => "invalid"} unless change.is_a?(Hash) && change["uuid"].to_s.match?(UUID)
          ReportDefinition.transaction do
            row = ReportDefinition.for_user(@user).lock.find_by(uuid: change["uuid"])
            base = change["baseRevision"]
            if row && (base.nil? || base.to_i != row.lock_version)
              conflicts << {"uuid" => row.uuid, "server" => self.class.json(row)}
              next
            end
            if change["deleted"]
              row&.update!(deleted_at: Time.current) unless row&.deleted_at
              applied << {"uuid" => change["uuid"], "revision" => row&.lock_version, "deleted" => true}
              next
            end
            definition = change["definition"]
            unless definition.is_a?(Hash) && DefinitionValidator.call(definition).ok?
              rejected << {"uuid" => change["uuid"], "error" => "invalid_definition"}
              next
            end
            attrs = {kind: change["kind"].presence || "report", status: change["status"].presence || "saved", title: change["title"].to_s.first(160),
                     origin: change["origin"].presence || "manual", template_key: change["templateKey"].presence&.to_s&.first(64),
                     template_version: change["templateVersion"], definition: definition, schema_version: ReportDefinition::SCHEMA_VERSION, deleted_at: nil}
            row ||= ReportDefinition.new(user: @user, uuid: change["uuid"])
            row.assign_attributes(attrs)
            row.save!
            applied << {"uuid" => row.uuid, "revision" => row.lock_version}
          rescue ActiveRecord::RecordInvalid, ActiveRecord::StaleObjectError
            rejected << {"uuid" => change["uuid"], "error" => "invalid"}
          end
        end
        {"applied" => applied, "conflicts" => conflicts, "rejected" => rejected, "serverTime" => Time.current.utc.iso8601(6)}
      end

      def self.json(row)
        {"uuid" => row.uuid, "kind" => row.kind, "status" => row.status, "title" => row.title, "origin" => row.origin,
         "templateKey" => row.template_key, "templateVersion" => row.template_version, "definition" => row.definition,
         "revision" => row.lock_version, "updatedAt" => row.updated_at.utc.iso8601(6), "deletedAt" => row.deleted_at&.utc&.iso8601(6)}
      end
    end
  end
end
