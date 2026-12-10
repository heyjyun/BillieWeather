require "test_helper"

class Finance::ProviderPrivacyTest < ActiveSupport::TestCase
  # A SHA-256 hex digest (the FX snapshot_id) with a 13-digit run that the card-number test would flag.
  DIGEST = ("ab" + "1234567890123" + "cdef0123456789" * 4)[0, 64].freeze

  test "fixture digest is 64 hex characters with a long digit run" do
    assert_equal 64, DIGEST.length
    assert_match(/\A[0-9a-f]{64}\z/, DIGEST)
    assert_match(/\d{13}/, DIGEST)
  end

  test "an FX snapshot digest is not mistaken for a card number" do
    assert_not Finance::ProviderPrivacy.sensitive?("convert 5 USD to EUR, snapshot_id #{DIGEST}")
    assert_not Finance::ProviderPrivacy.sensitive?("snapshot_id=#{DIGEST.upcase}")
  end

  test "a real card number is still sensitive, also next to a digest" do
    assert Finance::ProviderPrivacy.sensitive?("my card 4111 1111 1111 1111")
    assert Finance::ProviderPrivacy.sensitive?("snapshot #{DIGEST} card 4111-1111-1111-1111")
  end
end
