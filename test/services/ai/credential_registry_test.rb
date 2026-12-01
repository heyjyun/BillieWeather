require "test_helper"

class Ai::CredentialRegistryTest < ActiveSupport::TestCase
  test "test transport refuses external sockets even if a provider is configured" do
    adapter = Ai::Adapters::GeminiDecision.new(provider: "gemini_decisions", model: "gemini-decision-fixture", base_url: "https://example.invalid", api_key: "synthetic")
    connection = adapter.send(:connection, URI("https://example.invalid"), 1)
    assert_equal :blocked_by_policy, assert_raises(Ai::Error) { connection.send(:connect) }.code
  end

  test "the three reserved managed references belong to different layers" do
    assert_equal %w[BAIE_S1_GEMINI_API_KEY BAIE_S2_GEMINI_API_KEY BAIE_S3_GEMINI_API_KEY],
      Ai::CredentialRegistry::TIERS.map { |tier| Ai::LayerConfig.reference(tier) }
    assert_raises(Ai::Error) { Ai::LayerConfig.reference("S0") }
  end
end
