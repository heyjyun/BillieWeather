module Ai
  # Operator-run data migration. Keep row identifiers for historical usage.
  module LegacyCredentialCleanup
    module_function

    def obsolete
      Connection.where.not(secret: nil).where("NOT (capabilities @> ?)", {CredentialRegistry::MARKER => true}.to_json)
    end

    def inventory
      {obsolete_ciphertexts: obsolete.count, registry_records: Connection.where("capabilities @> ?", {CredentialRegistry::MARKER => true}.to_json).count}
    end

    def apply!
      raise "Production cleanup requires a separate approved release" unless Rails.env.test? || Rails.env.development?
      scope = obsolete
      scope.update_all(secret: nil, status: "revoked", revoked_at: Time.current, updated_at: Time.current)
    end
  end
end
