module Finance
  # Connect (Financial Data Hub §8.1/§8.3): the connection workspace's JSON API, for a frontend tab UI
  # built by a separate workstream (docs/architecture/financial-data-hub-connect-api.md documents the
  # exact request/response shapes that workstream integrates against). No real connection provider is
  # configured anywhere in this codebase today (§8.3): #create and #reauthorize answer
  # {status: "not_available"} rather than fabricate a success whenever the requested provider_key is
  # not in Finance::Connect::ProviderRegistry.registered_providers -- which is every provider, in every
  # environment, except "mock" inside this app's own tests (see that file's comment).
  #
  # Every action is scoped to current_user through current_user.finance_institution_connections; a
  # connection belonging to another account is a 404 (ActiveRecord::RecordNotFound, the same pattern
  # Finance::ReceiptsController#find_receipt uses), never a 403 that would confirm the id exists at all
  # -- test/controllers/finance/connections_controller_test.rb asserts this directly. No action here
  # ever initiates a payment or moves money (§8.4): there is no such endpoint in this controller.
  class ConnectionsController < BaseController
    before_action :find_connection, only: [:disconnect, :reauthorize]

    # §8.1 "existing connected accounts, last successful synchronization ... connection status":
    # empty-state safe -- a person with no connections gets `connections: []`, never an error.
    def index
      connections = current_user.finance_institution_connections.includes(:connected_accounts).order(created_at: :desc)
      render json: {connections: connections.map(&:as_json_summary)}
    end

    # §8.1 institution search: delegates to the existing registry (Finance::InstitutionSearch, already
    # used by Quick Add Account) rather than building a second one. Finance::InstitutionSearch::Result
    # already carries country and institution type, so the optional country/category filters are
    # applied here without any change to that shared service.
    def search
      results = InstitutionSearch.new(user: current_user, locale: I18n.locale).call(params[:q].to_s)
      results = results.select { |result| result.country == params[:country] } if params[:country].present?
      results = results.select { |result| result.type == params[:category] } if params[:category].present?
      render json: {results: results.map(&:to_h)}
    end

    # §8.2 initiate_consent, via POST /app/connections (the REST "create" action doubles as "initiate").
    # Honest by construction (§8.3): nothing is created, and no provider is called, unless provider_key
    # resolves through Finance::Connect::ProviderRegistry.
    def create
      provider_key = params[:provider_key].to_s
      adapter_class = Connect::ProviderRegistry.registered_providers[provider_key]
      return render_not_available(provider_key) unless adapter_class

      institution_ref = params[:institution_ref].to_s
      return render json: {error: "institution_ref_required"}, status: :unprocessable_entity if institution_ref.blank?

      connection = current_user.finance_institution_connections.create!(
        provider_key: provider_key, institution_ref: institution_ref, status: "pending",
        institution_name: params[:institution_name].presence, institution_country: params[:country].presence,
        institution_category: params[:category].presence
      )
      connection.record_event!(event_type: "initiate", actor: "user", metadata: {idempotency_key: idempotency_key_param})

      result = adapter_class.new.initiate_consent(user: current_user, institution_ref: institution_ref,
        redirect_uri: params[:redirect_uri].to_s, idempotency_key: idempotency_key_param)
      render json: {connection: connection.as_json_summary, provider: result}, status: :created
    rescue ActiveRecord::RecordInvalid => error
      render json: {error: "invalid", details: error.record.errors.full_messages}, status: :unprocessable_entity
    end

    # §8.2 handle_callback / §8.4 secure callback validation: verify_webhook always runs before
    # handle_callback sees the payload. Only reachable in practice when a provider is registered
    # (otherwise the connection itself could never have been created by #create above).
    def callback
      connection = current_user.finance_institution_connections.find(params[:connection_id] || params[:id])
      adapter_class = Connect::ProviderRegistry.registered_providers[connection.provider_key]
      return render_not_available(connection.provider_key) unless adapter_class
      adapter = adapter_class.new(connection: connection)

      secret = Rails.application.credentials.dig(:finance_connect, connection.provider_key.to_sym, :webhook_secret).to_s
      unless adapter.verify_webhook(raw_body: request.raw_post, headers: request.headers.to_h, secret: secret)
        connection.record_event!(event_type: "error", actor: "provider", metadata: {reason: "webhook_verification_failed"})
        return render json: {error: "invalid_signature"}, status: :unauthorized
      end

      result = adapter.handle_callback(params: params.to_unsafe_h, idempotency_key: idempotency_key_param)
      if result[:status] == "connected"
        connection.connect!(external_item_id: result[:external_item_id], access_token: result[:access_token],
          refresh_token: result[:refresh_token], actor: "provider")
        accounts = adapter.discover_accounts(external_item_id: connection.external_item_id, access_token: connection.access_token)
        connection.replace_connected_accounts!(accounts)
      else
        connection.mark_error!(error: result[:error] || "callback_failed", actor: "provider")
      end
      render json: {connection: connection.as_json_summary}
    end

    # §8.4 revocation: the person disconnecting an institution. Calls the provider's own #revoke so a
    # future real provider's grant is actually ended, not just forgotten locally; idempotent either way.
    def disconnect
      @connection.revoke!(actor: "user")
      if (adapter_class = Connect::ProviderRegistry.registered_providers[@connection.provider_key])
        adapter_class.new(connection: @connection).revoke(external_item_id: @connection.external_item_id, access_token: @connection.access_token)
      end
      render json: {connection: @connection.as_json_summary}
    end

    # §8.2 reauthorize: same honesty rule as #create -- "not_available" rather than a fabricated
    # redirect when no provider is registered for this connection.
    def reauthorize
      adapter_class = Connect::ProviderRegistry.registered_providers[@connection.provider_key]
      return render_not_available(@connection.provider_key) unless adapter_class
      result = adapter_class.new(connection: @connection).reauthorize(user: current_user, external_item_id: @connection.external_item_id,
        redirect_uri: params[:redirect_uri].to_s, idempotency_key: idempotency_key_param)
      @connection.reauthorize!(actor: "user")
      render json: {connection: @connection.as_json_summary, provider: result}
    end

    private

    def find_connection
      @connection = current_user.finance_institution_connections.find(params[:id])
    end

    def idempotency_key_param = params[:idempotency_key].presence || SecureRandom.uuid

    def render_not_available(provider_key)
      render json: {status: "not_available",
                    reason: "No financial connection provider is configured for \"#{provider_key}\" in this environment."}, status: :ok
    end
  end
end
