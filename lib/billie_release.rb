# What this deployment is, for Settings › Account Settings › About BillieWeather (web) and GET
# /api/client/v1/about (apps). Every value comes from build or runtime metadata, never from a constant typed
# into a document:
#   version          clients/universal/package.json, the one product version every surface ships
#   revision         BILLIE_SOURCE_REVISION (Cloud Run build arg), RENDER_GIT_COMMIT (Render), or the REVISION
#                    file ops/dev-update.sh writes into each Development snapshot. "unrecorded" otherwise.
#   api_contract     the client API namespace the apps call (/api/client/v1)
#   feature_catalog  packages/shared-types/schema/module-catalog.json version (sidebar and Feature Library)
# Developer diagnostics (Development deployments, developer accounts only) add the schema migration version, the
# knowledge engine/schema versions and each BAIE layer's model and enabled flag. Never credentials, hosts or URLs.
module BillieRelease
  API_CONTRACT = "client/v1"
  REVISION = /\A[0-9a-f]{7,40}\z/

  module_function

  def version
    @version ||= begin
      JSON.parse(File.read(Rails.root.join("clients/universal/package.json"))).fetch("version").to_s
    rescue SystemCallError, JSON::ParserError, KeyError
      "unknown"
    end
  end

  def revision(env = ENV, root = Rails.root)
    found = [env["BILLIE_SOURCE_REVISION"], env["RENDER_GIT_COMMIT"]].find { |value| REVISION.match?(value.to_s) }
    found ||= begin
      file = root.join("REVISION")
      value = file.file? ? file.read(64).to_s.strip : ""
      value if REVISION.match?(value)
    rescue SystemCallError
      nil
    end
    found || "unrecorded"
  end

  def environment
    return "test" if Rails.env.test?
    Ai::Managed.development_infrastructure? ? "development" : Rails.env.to_s
  end

  def feature_catalog = Finance::ModuleCatalog::SCHEMA.fetch("version")
  def settings_registry = Finance::SettingsRegistry::SCHEMA.fetch("version")

  def public_info
    {version: version, revision: revision, environment: environment, api_contract: API_CONTRACT,
     feature_catalog: feature_catalog, settings_registry: settings_registry}
  end

  def developer_diagnostics?(user)
    environment != "production" && user.respond_to?(:developer?) && user.developer?
  end

  def developer_info
    {
      schema_migration: ActiveRecord::Base.connection_pool.migration_context.current_version.to_s,
      knowledge_engine: Finance::Knowledge::ENGINE_VERSION, knowledge_schema: Finance::Knowledge::SCHEMA_VERSION,
      baie: Ai::LayerConfig.systems.map { |row| row.slice("tier", "family", "model", "enabled", "configured") }
    }
  rescue ActiveRecord::ActiveRecordError, Ai::Error
    {}
  end
end
