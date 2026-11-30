require "test_helper"

class Ai::LegacyCredentialCleanupTest < ActiveSupport::TestCase
  test "erases only obsolete ciphertext, preserves history and supports repetition" do
    owner = create(:onboarded_user)
    old = Ai::Connection.create!(user: owner, provider: "openai", secret: "obsolete-synthetic-value")
    kept = Ai::Connection.create!(user: owner, provider: "gemini", secret: "current-synthetic-value",
      capabilities: {Ai::CredentialRegistry::MARKER => true})
    historical = owner.ai_usage_events.create!(route: "own", provider: "openai", task: "chat", model: "fixture",
      status: "ok", connection_id: old.id, created_at: Time.current)
    assert_equal 1, Ai::LegacyCredentialCleanup.inventory[:obsolete_ciphertexts]
    assert_equal 1, Ai::LegacyCredentialCleanup.apply!
    assert_nil old.reload.secret_before_type_cast
    assert_equal "revoked", old.status
    assert_equal old.id, historical.reload.connection_id
    assert_equal "current-synthetic-value", kept.reload.api_key
    assert_equal 0, Ai::LegacyCredentialCleanup.apply!
  end
end
