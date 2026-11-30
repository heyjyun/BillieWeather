module ClientApi
  module V1
    # Routes exist only in Development. Only an operator-granted developer identity
    # can manage its own records. No action ever returns the stored secret.
    class CredentialRegistryController < BaseController
      before_action :authenticate_client!
      before_action do
        head :not_found unless Rails.env.development? && current_user.developer? && (request.ssl? || request.local?)
      end
      rate_limit to: 30, within: 1.minute, by: -> { current_user.id }
      rescue_from Ai::Error, ActiveRecord::RecordInvalid, ArgumentError do
        render json: {error: "configuration_refused"}, status: :unprocessable_entity
      end
      rescue_from ActiveRecord::RecordNotFound do
        head :not_found
      end

      def show
        render json: {records: Ai::CredentialRegistry.records(current_user).order(:id).map { |row| Ai::CredentialRegistry.metadata(row) },
          layers: Ai::Preference.for(current_user).baie_layers.slice(*Ai::CredentialRegistry::TIERS),
          provider_caps: Ai::Preference.for(current_user).baie_layers.fetch("provider_caps", {}), live_enabled: Ai::CredentialRegistry.live_enabled?}
      end

      def save
        return head :payload_too_large if request.raw_post.bytesize > 8.kilobytes
        Ai::CredentialRegistry.save(current_user, id: params[:id], provider: params[:provider], secret: params[:secret],
          endpoint: params[:endpoint], monthly_requests: params[:monthly_requests])
        show
      end

      def destroy
        Ai::CredentialRegistry.remove(current_user, params[:id])
        show
      end

      def assign
        Ai::CredentialRegistry.assign(current_user, params[:tier], ref: params[:ref], model: params[:model], enabled: params[:enabled],
          monthly_requests: params[:monthly_requests], monthly_tokens: params[:monthly_tokens], monthly_cost_micros: params[:monthly_cost_micros])
        show
      end

      def verify
        tier = params[:tier]
        raise Ai::Error, :consent_required unless params[:consent] == true && Ai::CredentialRegistry::TIERS.include?(tier)
        task = {"S1" => Ai::Tasks::CATEGORIZE, "S2" => Ai::Tasks::INSIGHTS, "S3" => Ai::Tasks::ADVANCED_INSIGHTS}.fetch(tier)
        target = Ai::CredentialRegistry.override(current_user, task)&.first
        return head :unprocessable_entity unless target && target.connection.updated_at.iso8601(6) == params[:revision] &&
          target.connection.id == params[:ref] && target.model == params[:model]
        decision = target.processor == "gemini" && target.model == "gemini-decision-1"
        content = if decision
          JSON.generate(categories: %w[Shopping Uncategorized], items: [{key: "test", text: "synthetic shop", direction: "out"}])
        else
          "Reply with the single word OK."
        end
        request = Ai::Request.new(task: task, instructions: "Synthetic connection test. Return OK or answer the typed decision.", messages: [{role: "user", content: content}],
          max_output_tokens: 32, timeout: 10)
        response = Ai::Gateway.complete(user: current_user, request: request, target: target).response
        valid = if decision
          response.json["assignments"]&.any? { |entry| entry["key"] == "test" && %w[Shopping Uncategorized].include?(entry["category"]) }
        else
          response.text.to_s.strip.casecmp?("OK")
        end
        raise Ai::Error, :invalid_result unless response.completed? && valid
        current_user.with_lock do
          current = Ai::CredentialRegistry.override(current_user, task)&.first
          return head :conflict unless current && current.same_connection?(target)
          current.connection.update_columns(last_verified_at: Time.current, status: "active")
        end
        render json: {status: "live_verified", verified_at: Time.current.iso8601}
      end
    end
  end
end
