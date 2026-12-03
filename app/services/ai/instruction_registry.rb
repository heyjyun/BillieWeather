module Ai
  # Deployment-versioned instructions. Only repository assets may supply text.
  # Older releases are retained by id and version. Normal callers can only select active entries.
  module InstructionRegistry
    Entry = Data.define(:id, :version, :status, :scope, :requires, :provenance, :evaluations, :text)
    STATES = %w[candidate testing approved active rejected revoked].freeze
    IDENTIFIER = /\A[a-z][a-z0-9_]{0,63}\z/
    VERSION = /\A[a-z0-9][a-z0-9.-]{0,63}\z/

    module_function

    def load(root)
      versions = {}
      JSON.parse(root.join("registry.json").read, freeze: true).each do |record|
        id, version, state = record.values_at("id", "version", "status")
        raise ArgumentError, "invalid instruction manifest" unless IDENTIFIER.match?(id) && VERSION.match?(version) && STATES.include?(state)
        key = [id, version].freeze
        raise ArgumentError, "duplicate instruction revision" if versions.key?(key)
        text = root.join(id, "#{version}.txt").read.freeze
        raise ArgumentError, "instruction integrity" unless text.bytesize.between?(1, 8192) && Digest::SHA256.hexdigest(text) == record.fetch("sha256")
        versions[key] = Entry.new(id:, version:, status: state, scope: record.fetch("scope"), requires: record.fetch("requires"),
          provenance: record.fetch("provenance"), evaluations: record.fetch("evaluations"), text:)
      end
      versions.values.group_by(&:id).each_value do |entries|
        raise ArgumentError, "multiple active instruction revisions" if entries.count { |e| e.status == "active" } > 1
      end
      versions.freeze
    end

    REVISIONS = load(Rails.root.join("config/baie_instructions"))
    ACTIVE = REVISIONS.values.select { |entry| entry.status == "active" }.index_by(&:id).freeze

    def active(id) = ACTIVE.fetch(id)
  end
end
