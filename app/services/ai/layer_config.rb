module Ai
  module LayerConfig
    SYSTEMS = {
      "S1" => ["gemini_decisions", "BAIE_S1_GEMINI_API_KEY", %w[decision]],
      "S2" => ["gemini", "BAIE_S2_GEMINI_API_KEY", %w[flash-lite]],
      "S3" => ["gemini", "BAIE_S3_GEMINI_API_KEY", %w[flash pro]]
    }.freeze
    MODELS = {"decision" => "gemini-decision-1", "flash-lite" => "gemini-3.1-flash-lite",
              "flash" => "gemini-3.6-flash", "pro" => "gemini-3.1-pro-preview"}.freeze
    LIMITS = %w[monthly_requests monthly_tokens monthly_cost_micros].freeze

    module_function

    def environment
      return "test" if Rails.env.test?
      Managed.development_infrastructure? ? "development" : Rails.env.to_s
    end

    def definition(tier) = SYSTEMS.fetch(tier) { raise Error, :unsupported }
    def reference(tier) = definition(tier)[1]
    def provider(tier) = definition(tier).first
    def local_store? = Rails.env.development? || Rails.env.test?

    def vault
      if Rails.env.test?
        # Test suites can inject a disposable vault. Never read the installed Mac's vault.
        root = Rails.root.join("tmp", "baie-test-#{Process.pid}")
        return LayerVault.new(root: root.join("data"), key_path: root.join("keys/master"))
      end
      LayerVault.new(root: File.expand_path("~/.billieweather-dev/baie"),
        key_path: File.expand_path("~/.config/billieweather/development/baie/master.key"))
    end

    def defaults(tier)
      family = definition(tier).last.first
      # 0 means "no limit": rate and budget limits are optional administrative settings, not product restrictions.
      {"family" => family, "model" => MODELS.fetch(family), "enabled" => false, "project" => "", "requests_per_minute" => 0,
       **LIMITS.index_with { 0 }}
    end

    # External secrets are supplied under the deployment's namespace. A Secret Manager
    # volume can expose its latest version; reopen it on each resolution to support rotation.
    def external(tier)
      namespace = "BILLIE_#{environment.upcase}_"
      prefix = "#{namespace}BAIE_#{tier}_"
      binding = namespace + reference(tier)
      file = ENV["#{binding}_FILE"].presence
      raw = ENV[binding].presence
      return if !file && !raw && !ENV.key?("#{prefix}MODEL") && !ENV.key?("#{prefix}ENABLED")
      secret = if file
        return defaults(tier).merge("source" => "deployment") if raw
        File.binread(file, Ai::Connection::MAX_SECRET + 2).chomp
      else
        raw
      end
      row = defaults(tier).merge("secret" => secret, "source" => "deployment",
        "generation" => ENV["#{prefix}GENERATION"], "model" => ENV["#{prefix}MODEL"].presence || MODELS[ENV["#{prefix}FAMILY"].presence || defaults(tier)["family"]], "family" => ENV["#{prefix}FAMILY"].presence || defaults(tier)["family"],
        "project" => ENV["#{prefix}PROJECT"].to_s, "enabled" => ENV["#{prefix}ENABLED"] == "1")
      row["requests_per_minute"] = Integer(ENV[prefix + "REQUESTS_PER_MINUTE"].presence || "0", exception: false)
      LIMITS.each { |k| row[k] = Integer(ENV[prefix + k.upcase].presence || "0", exception: false) }
      row
    rescue SystemCallError
      defaults(tier).merge("source" => "deployment")
    end

    # The cloud worker mounts only S2. This shared, operator-controlled manifest lets every
    # process enforce the same unique key assignments without reading unrelated credentials.
    def attest!(rows, manifest)
      return false unless manifest.is_a?(Hash) && manifest["environment"] == environment
      bindings = manifest["bindings"]
      return false unless bindings.is_a?(Hash) && (bindings.keys - SYSTEMS.keys).empty?
      fingerprints = bindings.values.map { |entry| entry["sha256"] if entry.is_a?(Hash) }
      return false unless fingerprints.all? { |v| v.is_a?(String) && /\A[0-9a-f]{64}\z/.match?(v) } &&
        fingerprints.uniq.size == fingerprints.size
      rows.each do |tier, row|
        next unless valid_key?(row["secret"])
        binding = bindings[tier]
        digest = Digest::SHA256.hexdigest("BAIE:#{environment}:" + row["secret"])
        if binding && binding["generation"].is_a?(String) && /\A[0-9a-f-]{36}\z/.match?(binding["generation"]) &&
            ActiveSupport::SecurityUtils.secure_compare(binding["sha256"], digest)
          row["generation"] = binding["generation"]
        else
          row.delete("secret")
        end
      end
      true
    end

    def cloud_manifest
      path = ENV["BILLIE_#{environment.upcase}_BAIE_KEY_REGISTRY_FILE"].presence
      JSON.parse(File.binread(path, 8193)) if path
    rescue SystemCallError, JSON::ParserError
      nil
    end

    def entries(local = nil)
      local ||= local_store? ? vault.read : {}
      rows = SYSTEMS.keys.index_with { |tier| external(tier) || defaults(tier).merge(local.fetch(tier, {}), "source" => "backend") }
      rows.each_value { |row| row["model"] = MODELS[row["family"]] if row["model"].blank? && !row["enabled"] }
      if !local_store? && rows.values.any? { |row| row["secret"].present? } && !attest!(rows, cloud_manifest)
        rows.each_value { |row| row.delete("secret") }
      end
      rows
    end

    def valid_model?(tier, family, model)
      return false unless definition(tier).last.include?(family) && model.is_a?(String) &&
        /\A[a-z0-9][a-z0-9._-]{0,119}\z/.match?(model) && !Finance::ProviderPrivacy.sensitive?(model)
      return false unless model.start_with?("gemini-")
      return /\Agemini-decision(?:-[a-z0-9.]+)*\z/.match?(model) if tier == "S1"
      tokens = model.split("-")
      case family
      when "flash-lite" then model.include?("-flash-lite") && tokens.include?("lite") && !tokens.include?("pro")
      when "flash" then tokens.include?("flash") && (tokens & %w[lite pro]).empty?
      when "pro" then tokens.include?("pro") && (tokens & %w[flash lite]).empty?
      end
    end

    def valid_key?(secret)
      secret.is_a?(String) && secret.bytesize.between?(1, Ai::Connection::MAX_SECRET) && !secret.match?(/[[:space:][:cntrl:]]/)
    end

    def valid_limits?(row)
      row["requests_per_minute"].is_a?(Integer) && row["requests_per_minute"].between?(0, 1_000_000) &&
        LIMITS.all? { |k| row[k].is_a?(Integer) && row[k].between?(0, 2_147_483_647) }
    end

    def distinct?(rows, tier)
      key = rows.fetch(tier)["secret"]
      valid_key?(key) && rows.none? { |other, row| other != tier && row["secret"] == key }
    end

    def safe_project?(tier, value)
      value.is_a?(String) && /\A(?:[a-z][a-z0-9-]{3,61}[a-z0-9])?\z/.match?(value) &&
        !Finance::ProviderPrivacy.sensitive?(value)
    end

    def contains_key?(value, rows)
      rows.values.any? { |other| valid_key?(other["secret"]) && value.include?(other["secret"]) }
    end

    def metadata(tier, rows = entries)
      row = rows.fetch(tier)
      fields = row.slice("source", "enabled", "requests_per_minute", *LIMITS)
      family = definition(tier).last.include?(row["family"]) ? row["family"] : defaults(tier)["family"]
      model = row["model"]
      project = row["project"]
      defaults(tier).merge(fields).merge("tier" => tier, "provider" => provider(tier), "capabilities" => Managed.provider(provider(tier)).capability_manifest, "family" => family,
        "model" => (valid_model?(tier, family, model) && !contains_key?(model, rows)) ? model : "",
        "project" => (safe_project?(tier, project) && !contains_key?(project, rows)) ? project : "",
        "reference" => reference(tier), "configured" => distinct?(rows, tier))
    end

    def credential_in?(texts)
      rows = entries
      texts.any? { |text| contains_key?(text.to_s, rows) }
    end

    def systems
      rows = entries
      SYSTEMS.keys.map { |tier| metadata(tier, rows) }
    end

    def update(tier, input)
      definition(tier)
      raise Error, :blocked_by_policy unless local_store? && !external(tier)
      vault.update do |local|
        previous = local.fetch(tier, {})
        row = defaults(tier).merge(previous).merge(input.slice("model", "family", "project", "enabled", "requests_per_minute", *LIMITS))
        key = input["secret"]
        row["secret"] = key unless key.nil? || key == ""
        valid = [true, false].include?(row["enabled"]) && valid_limits?(row) &&
          definition(tier).last.include?(row["family"]) && row["model"].is_a?(String) &&
          (row["model"].empty? || valid_model?(tier, row["family"], row["model"])) &&
          safe_project?(tier, row["project"])
        raise Error, :invalid_result unless valid
        row["generation"] = SecureRandom.uuid if row != previous || key.present?
        local[tier] = row
        rows = entries(local)
        raise Error, :invalid_result if row["secret"] && !distinct?(rows, tier)
        raise Error, :invalid_result if rows.values.any? { |v| [v["model"], v["project"]].any? { |text| contains_key?(text, rows) } }
        raise Error, :not_configured if row["enabled"] && (row["secret"].blank? || row["model"].blank?)
      end
    end

    def remove(tier)
      definition(tier)
      raise Error, :blocked_by_policy unless local_store? && !external(tier)
      vault.update do |rows|
        next unless rows.key?(tier)
        rows[tier].delete("secret")
        rows[tier]["enabled"] = false
        rows[tier]["generation"] = SecureRandom.uuid
      end
    end

    # Return only a revision token to the router and learning engine. Adapter construction
    # checks it again so a consented target cannot follow a concurrent key/model rotation.
    def resolve(tier)
      rows = entries
      row = rows.fetch(tier)
      # Limits are optional (0 = no limit); a layer needs only its key and a valid model to run.
      return unless row["enabled"] && distinct?(rows, tier) && valid_limits?(row) && valid_model?(tier, row["family"], row["model"])
      return if contains_key?(row["model"], rows) || !safe_project?(tier, row["project"]) || contains_key?(row["project"], rows)
      revision = OpenSSL::HMAC.hexdigest("SHA256", Rails.application.secret_key_base,
        JSON.generate([environment, tier, reference(tier), row.values_at("model", "family", "project", "generation", "secret", "requests_per_minute", *LIMITS)]))
      yield row, revision
    end

    def target(tier)
      return unless SYSTEMS.key?(tier)
      resolve(tier) { |row, revision| Router::Target.new(processor: provider(tier), model: row.fetch("model"), tier: tier, revision: revision) }
    rescue Error
      nil
    end

    def adapter(target)
      adapter = resolve(target.tier) do |row, revision|
        raise Error, :not_configured unless revision == target.revision && target.processor == provider(target.tier) && target.model == row["model"]
        spec = Managed.provider(target.processor)
        spec.adapter_class.new(provider: spec.key, base_url: spec.base_url, api_key: row.fetch("secret"),
          model: target.model, allow_private: false, retries: 0)
      end
      adapter || raise(Error, :not_configured)
    end

    private_class_method :vault, :external, :entries, :resolve, :attest!, :cloud_manifest
  end
end
