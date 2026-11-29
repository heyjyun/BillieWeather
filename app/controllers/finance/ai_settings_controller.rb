module Finance
  # Settings → Connected AI Accounts, AI Provider Preferences, AI Usage & Billing, AI Permissions &
  # Privacy. Every lookup is scoped to current_user; secrets are write-only (never rendered back).
  class AiSettingsController < BaseController
    before_action :load_connection, only: [:update_connection, :verify_connection, :revoke_connection, :destroy_connection]
    after_action { response.headers["Cache-Control"] = "no-store, private" }
    rate_limit to: 20, within: 1.minute, only: [:create_connection, :verify_connection], by: -> { current_user.id },
      with: -> { back(alert: t("billie.ai.errors.rate_limited")) }

    MAX_CONNECTIONS = 20
    MICROS = 1_000_000

    def create_connection
      return back(alert: t("billie.ai.settings.too_many")) if current_user.ai_connections.count >= MAX_CONNECTIONS
      attributes = connection_params
      definition = Ai::ProviderCatalog.key?(attributes[:provider]) ? Ai::ProviderCatalog.fetch(attributes[:provider]) : nil
      return back(alert: t("billie.ai.settings.unavailable")) unless definition&.connectable?
      connection = current_user.ai_connections.new(attributes.except(:consent))
      connection.data_sharing_consented_at = Time.current if attributes[:consent] == "1"
      if connection.save
        verify(connection)
        verification_result(connection)
      else
        back(alert: connection.errors.full_messages.to_sentence)
      end
    end

    def update_connection
      attributes = connection_params.except(:provider)
      consent = attributes.delete(:consent)
      attributes.delete(:secret) if attributes[:secret].blank?
      reconnect = false
      saved = @connection.with_lock do
        @connection.assign_attributes(attributes)
        if @connection.base_url_changed? && @connection.api_key.present? && !attributes.key?(:secret)
          @connection.errors.add(:secret, :blank)
          next false
        end
        @connection.data_sharing_consented_at = nil if @connection.base_url_changed?
        if consent
          @connection.data_sharing_consented_at = consent == "1" ? (@connection.data_sharing_consented_at || Time.current) : nil
        end
        reconnect = @connection.secret_changed? || @connection.base_url_changed? || @connection.model_changed?
        if reconnect
          @connection.status = "unverified"
          @connection.revoked_at = nil
          @connection.last_verified_at = nil
          @connection.last_error = nil
          @connection.capabilities = {}
        end
        @connection.save
      end
      if saved && reconnect
        verify(@connection)
        verification_result(@connection)
      elsif saved
        back(notice: t("billie.ai.settings.saved"))
      else
        back(alert: @connection.errors.full_messages.to_sentence)
      end
    end

    def verify_connection
      verify(@connection)
      verification_result(@connection)
    end

    # Deletes the stored credential at once; the connection stays listed (and unusable) as revoked.
    def revoke_connection
      current_user.with_lock do
        @connection.revoke!
        remove_from_routing(@connection.id)
      end
      back(notice: t("billie.ai.settings.revoked", name: @connection.display_name))
    end

    def destroy_connection
      current_user.with_lock do
        remove_from_routing(@connection.id)
        @connection.destroy!
      end
      back(notice: t("billie.ai.settings.removed"))
    end

    def update_preferences
      preference = Ai::Preference.for(current_user)
      raw = params.require(:ai_preference).permit(:default_target, :default_model, :managed_ai_enabled, :local_only, :allow_cloud, :agent_read_only, :review_cadence, :automatic_selection,
        :monthly_token_limit, :monthly_spend_limit, :section, task_overrides: {}, fallbacks: [])
      if raw.key?(:review_cadence)
        preference.review_cadence = raw[:review_cadence].presence
        preference.last_review = nil if preference.review_cadence_changed?
      end
      if raw.key?(:default_target)
        preference.default_connection_id = owned_id(raw[:default_target])
        preference.default_model = raw[:default_model].to_s.strip.presence
        preference.task_overrides = Ai::Tasks::ALL.each_with_object({}) do |task, result|
          value = raw.dig(:task_overrides, task).to_s
          result[task] = value if [Ai::Preference::MANAGED, Ai::Preference::DISABLED].include?(value) || owned_id(value)
        end
        if preference.default_connection_id.nil? && raw[:default_target] != Ai::Preference::MANAGED
          preference.task_overrides["default"] = Ai::Preference::DISABLED
        end
        preference.fallbacks = Array(raw[:fallbacks]).select { |value| value == Ai::Preference::MANAGED || owned_id(value) }.uniq.first(5)
        preference.automatic_selection = raw[:automatic_selection] == "1"
        preference.monthly_token_limit = raw[:monthly_token_limit].presence&.to_i
        preference.monthly_spend_limit_micros = raw[:monthly_spend_limit].presence && (BigDecimal(raw[:monthly_spend_limit].to_s) * MICROS).to_i
      end
      if raw[:section] == "privacy"
        preference.agent_read_only = raw[:agent_read_only] == "1" if raw.key?(:agent_read_only)
        preference.managed_ai_enabled = raw[:managed_ai_enabled] == "1"
        preference.local_only = raw[:local_only] == "1"
        preference.allow_cloud = raw[:allow_cloud] == "1"
      end
      if preference.save
        back(notice: t("billie.ai.settings.saved"), anchor: (raw[:section] == "privacy") ? "settings-ai-privacy" : "settings-ai-preferences")
      else
        back(alert: preference.errors.full_messages.to_sentence, anchor: "settings-ai-preferences")
      end
    rescue ArgumentError
      back(alert: t("billie.ai.settings.invalid_number"), anchor: "settings-ai-preferences")
    end

    # No billing provider is active, so subscribing never charges: it explains that plans are not on sale.
    def subscribe
      plan = Ai::Plan.find_by(key: params[:plan].to_s, active: true)
      return back(alert: t("billie.ai.settings.plan_unavailable"), anchor: "settings-ai-usage") unless plan
      Ai::Billing.provider.checkout(user: current_user, plan: plan)
    rescue Ai::Error
      back(alert: t("billie.ai.errors.billing_unavailable"), anchor: "settings-ai-usage")
    end

    def cancel_subscription
      subscription = current_user.ai_subscription
      return back(alert: t("billie.ai.settings.plan_unavailable"), anchor: "settings-ai-usage") unless subscription && Ai::Billing.provider.cancel(subscription: subscription)
      back(notice: t("billie.ai.settings.subscription_canceled"), anchor: "settings-ai-usage")
    end

    def resume_subscription
      return back(alert: t("billie.ai.settings.plan_unavailable"), anchor: "settings-ai-usage") unless current_user.ai_subscription&.resume!
      back(notice: t("billie.ai.settings.saved"), anchor: "settings-ai-usage")
    end

    private

    def load_connection
      @connection = current_user.ai_connections.find(params[:id])
    end

    def connection_params
      params.require(:ai_connection).permit(:provider, :label, :base_url, :model, :secret, :consent).to_h.symbolize_keys.transform_values { |value| value.is_a?(String) ? value.strip : value }
    end

    def owned_id(value)
      id = Integer(value.to_s, exception: false)
      id if id && current_user.ai_connections.usable.exists?(id: id)
    end

    def remove_from_routing(id)
      preference = Ai::Preference.for(current_user)
      return unless preference.persisted?
      if preference.default_connection_id == id
        preference.default_connection_id = nil
        preference.default_model = nil
        preference.task_overrides["default"] = Ai::Preference::DISABLED
      end
      preference.task_overrides.transform_values! { |target| target.to_s == id.to_s ? Ai::Preference::DISABLED : target }
      preference.fallbacks = preference.fallbacks.reject { |target| target.to_s == id.to_s }
      preference.save!
    end

    # Capability discovery: lists the endpoint's models. Sends no financial data.
    def verify(connection)
      return if connection.revoked?
      version = connection.updated_at
      attributes = begin
        models = connection.adapter.list_models
        raise Ai::Error, :invalid_result if !models.include?(connection.effective_model)
        {status: "active", last_verified_at: Time.current, last_error: nil,
         capabilities: {"models" => models.first(50), "features" => connection.definition.capability_list}}
      rescue Ai::Error => error
        {status: "error", last_error: error.message.first(200), capabilities: {}}
      end
      connection.with_lock do
        connection.update_columns(attributes.merge(updated_at: Time.current)) if connection.updated_at == version && !connection.revoked?
      end
    end

    def verification_result(connection)
      if connection.status == "active"
        back(notice: t("billie.ai.settings.verified", name: connection.display_name))
      else
        back(alert: t("billie.ai.settings.verify_failed", name: connection.display_name, reason: connection.last_error))
      end
    end

    def back(anchor: "settings-ai-accounts", **flash)
      redirect_to finance_settings_path(anchor: anchor), status: :see_other, **flash
    end
  end
end
