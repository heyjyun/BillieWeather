require "openssl"
require "base64"

module OfficialAccountSync
  class Archive
    MAX_BYTES = 12.megabytes
    # Format 3 includes the settlement allocations' final flag and pre-settlement lifecycle.
    # Raise the number whenever missing fields would change the meaning of a row.
    VERSION = 3
    ENVIRONMENTS = %w[development production].freeze
    EMAILS = %w[admin support hello noreply].map { |name| "#{name}@billieweather.com" }.freeze
    def self.environment
      environment = ENV["BILLIE_DB_ENV"]
      raise Refused, "Account Sync requires a verified release database." unless ENVIRONMENTS.include?(environment)
      marker = ActiveRecord::Base.connection.select_one("SELECT environment, target_id FROM billie_release.target WHERE singleton")
      unless marker && marker["environment"] == environment && marker["target_id"].present? && marker["target_id"] == ENV["BILLIE_DB_TARGET_ID"]
        raise Refused, "The database identity did not match this environment."
      end
      environment
    end

    def self.peer(environment) = (ENVIRONMENTS - [environment]).sole

    def self.canonical(value)
      case value
      when Hash then value.keys.sort.to_h { |key| [key, canonical(value.fetch(key))] }
      when Array then value.map { |item| canonical(item) }
      else value
      end
    end

    def self.digest(value) = Digest::SHA256.hexdigest(JSON.generate(canonical(value)))

    def self.eligible!(source, email, records)
      return unless source == "production"
      fingerprint = digest([email, records])
      unless ENV.fetch("BILLIE_SYNC_SYNTHETIC_DIGESTS", "").split(",").map(&:strip).include?(fingerprint)
        raise Refused, "Production export requires an exact match to a separately reviewed synthetic dataset."
      end
    end

    def self.key(name, private_key:)
      pem = ENV[name]
      raise Refused, "Environment transfer keys are not configured." unless pem.present?
      key = OpenSSL::PKey::RSA.new(pem)
      raise Refused, "Invalid environment transfer key." unless key.n.num_bits >= 3072 && key.private? == private_key
      key
    end

    def self.keys
      own = key("BILLIE_SYNC_PRIVATE_KEY", private_key: true)
      other = key("BILLIE_SYNC_PEER_PUBLIC_KEY", private_key: false)
      raise Refused, "The environments require independent keys." if own.n == other.n
      [own, other]
    end

    def self.pack(email, records, source: environment)
      eligible!(source, email, records)
      payload = {version: VERSION, source: source, destination: peer(source), email: email, records: records,
                 generated_at: Time.current.to_i, nonce: SecureRandom.uuid}
      own, other = keys
      secret = SecureRandom.random_bytes(32)
      cipher = ActiveSupport::MessageEncryptor.new(secret, cipher: "aes-256-gcm", serializer: JSON)
      encrypted = cipher.encrypt_and_sign(payload, purpose: "official-business-transfer")
      wrapped = Base64.strict_encode64(other.public_encrypt(secret, OpenSSL::PKey::RSA::PKCS1_OAEP_PADDING))
      signed = [wrapped, encrypted].join(".")
      blob = JSON.generate([wrapped, encrypted, Base64.strict_encode64(own.sign("SHA256", signed))])
      raise Refused, "Archive exceeds size limit." if blob.bytesize > MAX_BYTES
      blob
    end

    def self.unpack(blob, destination: environment)
      raise Refused, "Archive exceeds size limit." if blob.bytesize > MAX_BYTES
      own, other = keys
      envelope = JSON.parse(blob)
      raise Refused, "Invalid archive." unless envelope.is_a?(Array) && envelope.size == 3 && envelope.all?(String)
      wrapped, encrypted, signature = envelope
      raise Refused, "Invalid source signature." unless other.verify("SHA256", Base64.strict_decode64(signature), [wrapped, encrypted].join("."))
      secret = own.private_decrypt(Base64.strict_decode64(wrapped), OpenSSL::PKey::RSA::PKCS1_OAEP_PADDING)
      cipher = ActiveSupport::MessageEncryptor.new(secret, cipher: "aes-256-gcm", serializer: JSON)
      payload = cipher.decrypt_and_verify(encrypted, purpose: "official-business-transfer")
      raise Refused, "Invalid archive." unless payload.is_a?(Hash)
      unless payload["version"] == VERSION
        raise Refused, "This archive is in transfer format #{payload["version"].inspect}; this release reads format #{VERSION} only. " \
          "Earlier formats do not carry the complete transaction and settlement lifecycle. " \
          "Export the account again from a source running the same release."
      end
      unless payload["source"] == peer(destination) && payload["destination"] == destination &&
          EMAILS.include?(payload["email"]) && payload["generated_at"].is_a?(Integer) &&
          payload["generated_at"].between?(24.hours.ago.to_i, 1.minute.from_now.to_i) && payload["records"].is_a?(Hash)
        raise Refused, "Archive is expired or for another environment."
      end
      Catalog.selection(payload["records"].keys)
      payload
    rescue JSON::ParserError, OpenSSL::OpenSSLError, ArgumentError, ActiveSupport::MessageEncryptor::InvalidMessage
      raise Refused, "Invalid transfer archive."
    end
  end
end
