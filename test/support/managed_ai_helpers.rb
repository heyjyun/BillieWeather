require_relative "billie_method_stub"

# Configure the same independent tier bindings that the gateway reads in a deployment.
# Prices, keys and identifiers here are synthetic. The test runtime rejects real Net::HTTP transports.
module ManagedAiHelpers
  MODELS = {"S1" => "jev-fixture", "S2" => "gemini-fixture-flash-lite", "S3" => "gemini-fixture-flash"}.freeze

  def with_managed(s1: MODELS["S1"], s2: MODELS["S2"], s3: MODELS["S3"], &block)
    values = {}
    {"S1" => s1, "S2" => s2, "S3" => s3}.each do |tier, model|
      provider, ref, families = Ai::LayerConfig::SYSTEMS.fetch(tier)
      prefix = "BILLIE_TEST_BAIE_#{tier}_"
      values["BILLIE_TEST_#{ref}"] = model.present? ? "synthetic-credential-#{tier}" : nil
      values["BILLIE_TEST_#{ref}_FILE"] = nil
      settings = {"MODEL" => model, "ENABLED" => model.present? ? "1" : "0", "FAMILY" => families.first, "PROJECT" => nil,
                  "REQUESTS_PER_MINUTE" => "60", "MONTHLY_REQUESTS" => "1000", "MONTHLY_TOKENS" => "10000000", "MONTHLY_COST_MICROS" => "1000000"}
      settings.each { |name, value| values[prefix + name] = value }
      next unless model.present?
      Ai::ModelPrice.find_or_create_by!(provider: provider, model: model) do |price|
        price.assign_attributes(active: true, input_micros_per_mtok: 1000, output_micros_per_mtok: 2000)
        price.assign_attributes(billing_unit: "decisions", micros_per_unit: 2) if tier == "S1"
      end
    end
    with_managed_env(values, &block)
  end

  private

  def with_managed_env(values)
    previous = values.keys.to_h { |key| [key, ENV[key]] }
    values.each { |key, value| ENV[key] = value }
    yield
  ensure
    previous.each { |key, value| ENV[key] = value }
  end
end
