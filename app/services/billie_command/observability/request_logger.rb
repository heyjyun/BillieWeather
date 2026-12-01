module BillieCommand
  module Observability
    # Creates the CommandRequest row for a request id (idempotent per person) under the privacy policy:
    # a keyed digest and the length of the normalized input always; the text itself only when
    # BILLIE_COMMAND_RAW_RETENTION_DAYS is 1..30 (default 0 = never stored), encrypted, with an expiry.
    module RequestLogger
      MAX_RETENTION_DAYS = 30

      module_function

      def retention_days
        days = ENV.fetch("BILLIE_COMMAND_RAW_RETENTION_DAYS", "0").to_i
        days.clamp(0, MAX_RETENTION_DAYS)
      end

      # [record, created]
      def start(user, request, now: Time.current)
        existing = CommandRequest.find_by(user_id: user.id, request_id: request.request_id)
        return [existing, false] if existing
        days = retention_days
        record = CommandRequest.create!(user: user, request_id: request.request_id, schema_version: Registry::SCHEMA_VERSION, client: request.client,
          locale: request.locale, current_page: request.current_page, status: "received", input_length: request.normalized.length,
          input_digest: OpenSSL::HMAC.hexdigest("SHA256", Rails.application.secret_key_base, "billie-command-input:#{request.normalized.downcase}"),
          normalized_input: (request.normalized if days.positive?), raw_expires_at: (now + days.days if days.positive?))
        [record, true]
      rescue ActiveRecord::RecordNotUnique
        [CommandRequest.find_by!(user_id: user.id, request_id: request.request_id), false]
      end
    end
  end
end
