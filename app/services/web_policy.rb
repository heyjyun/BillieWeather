require "commonmarker"
require "digest"

module WebPolicy
  FILES = {"privacy" => "PRIVACY_POLICY.md", "terms" => "TERMS_OF_SERVICE.md"}.freeze

  def self.version
    ENV["BILLIE_WEB_POLICY_VERSION"].presence
  end

  def self.document(key)
    return unless version&.match?(/\A[0-9a-f]{64}\z/)
    texts = FILES.transform_values { |name| Rails.root.join("docs/legal", name).read }
    texts.fetch(key) if Digest::SHA256.hexdigest(texts.values.join("\0")) == version
  end
end
