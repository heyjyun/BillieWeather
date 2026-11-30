module Finance
  # The AI Connections page (an optional feature: Settings › Features & Sidebar › AI Connections) with
  # Connected AI Accounts, AI Provider Preferences and AI Usage & Billing, plus the AI Permissions &
  # Privacy form in Settings › Privacy & Permissions and the AI response language in Settings ›
  # Language. Every lookup is scoped to current_user; secrets are write-only (never rendered back).
  #
  # While AI Connections is off, the page and every action that adds, changes or tests a connection or
  # its routing are refused; revoking and removing stay possible, and nothing is deleted automatically.
  class AiSettingsController < BaseController
    before_action :load_connection, only: [:update_connection, :verify_connection, :revoke_connection, :destroy_connection]
    before_action :require_ai_connections, only: [:show, :create_connection, :update_connection, :verify_connection]
    after_action { response.headers["Cache-Control"] = "no-store, private" }
    rate_limit to: 20, within: 1.minute, only: [:create_connection, :verify_connection], by: -> { current_user.id },
      with: -> { back(alert: t("billie.ai.errors.rate_limited")) }

    MAX_CONNECTIONS = 20
    MICROS = 1_000_000

    def show
      @ai = Ai::SettingsView.new(current_user)
    end

    # Settings › Features & Sidebar › AI Connections. `expected_revision` is the revision the page
    # showed; a newer choice made on another device wins and is shown instead of being overwritten.
    def update_features
      enabled = ActiveModel::Type::Boolean.new.cast(params[:enabled])
      return feature_response(:unprocessable_entity, alert: t("billie.ai.connections.invalid")) if enabled.nil?
      expected = Integer(params[:expected_revision].to_s, exception: false)
      return feature_response(:unprocessable_entity, alert: t("billie.ai.connections.invalid")) if expected.nil? || expected.negative?
      preference = Ai::Preference.set_custom_connections!(user: current_user, enabled: enabled, expected_revision: expected)
      @ai_connections_feature = preference
      feature_response(:ok, notice: t(enabled ? "billie.ai.connections.turned_on" : "billie.ai.connections.turned_off"))
    rescue Ai::Preference::StaleSwitch => error
      @ai_connections_feature = error.preference
      feature_response(:conflict, alert: t("billie.ai.connections.stale"))
    end

    # Settings › Language › AI responses. Blank follows the interface language.
    def update_language
      path = finance_settings_category_path("language", anchor: "settings-ai-language")
      preference = nil
      saved = current_user.with_lock do
        preference = Ai::Preference.for(current_user)
        preference.response_locale = params[:response_locale].presence
        preference.save
      end
      if saved
        redirect_to path, status: :see_other, notice: t("billie.ai.settings.saved")
      else
        redirect_to path, status: :see_other, alert: preference.errors.full_messages.to_sentence
      end
    end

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
        keep_derived_switch!
        @connection.revoke!
        remove_from_routing(@connection.id)
      end
      back(notice: t("billie.ai.settings.revoked", name: @connection.display_name))
    end

    def destroy_connection
      current_user.with_lock do
        keep_derived_switch!
        remove_from_routing(@connection.id)
        @connection.destroy!
      end
      back(notice: t("billie.ai.settings.removed"))
    end

    # Three forms, each applying only its own fields:
    # - section "privacy" (Privacy & Permissions): what AI may read and do; always allowed.
    # - section "official" (Features & Sidebar › BillieWeather AI, while AI Connections is off): whether
    #   tasks use BillieWeather AI, limits and scheduled review. Own connections in the routing are left
    #   as they are (kept for when AI Connections is turned on again).
    # - no section (AI Connections page): the full routing, only while AI Connections is on.
    def update_preferences
      raw = params.require(:ai_preference).permit(:default_target, :default_model, :managed_ai_enabled, :local_only, :allow_cloud, :agent_read_only, :review_cadence, :automatic_selection,
        :monthly_token_limit, :monthly_spend_limit, :section, task_overrides: {}, fallbacks: [])
      section = raw[:section].presence_in(%w[privacy official])
      return refuse_disabled if section.nil? && !ai_connections_enabled?
      saved, preference = current_user.with_lock do
        preference = Ai::Preference.for(current_user)
        case section
        when "privacy" then apply_privacy(preference, raw)
        when "official" then apply_official(preference, raw)
        else apply_routing(preference, raw)
        end
        [preference.save, preference]
      end
      anchor = {"privacy" => "settings-ai-privacy", "official" => "settings-official-ai"}.fetch(section, "settings-ai-preferences")
      if saved
        redirect_to (section == "official") ? finance_settings_category_path("features", anchor: anchor) : settings_anchor_path(anchor), status: :see_other, notice: t("billie.ai.settings.saved")
      else
        back(alert: preference.errors.full_messages.to_sentence, anchor: anchor)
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
      redirect_to settings_anchor_path(anchor), status: :see_other, **flash
    end

    def apply_review_cadence(preference, raw)
      return unless raw.key?(:review_cadence)
      preference.review_cadence = raw[:review_cadence].presence
      preference.last_review = nil if preference.review_cadence_changed?
    end

    def apply_limits(preference, raw)
      preference.monthly_token_limit = raw[:monthly_token_limit].presence&.to_i
      preference.monthly_spend_limit_micros = raw[:monthly_spend_limit].presence && (BigDecimal(raw[:monthly_spend_limit].to_s) * MICROS).to_i
    end

    def apply_privacy(preference, raw)
      preference.agent_read_only = raw[:agent_read_only] == "1" if raw.key?(:agent_read_only)
      preference.managed_ai_enabled = raw[:managed_ai_enabled] == "1"
      preference.local_only = raw[:local_only] == "1"
      preference.allow_cloud = raw[:allow_cloud] == "1"
    end

    # BillieWeather AI or no AI for the default; task overrides and fallbacks that name own connections stay.
    def apply_official(preference, raw)
      apply_review_cadence(preference, raw)
      apply_limits(preference, raw)
      return unless [Ai::Preference::MANAGED, Ai::Preference::DISABLED].include?(raw[:default_target])
      overrides = preference.task_overrides.except("default")
      overrides["default"] = Ai::Preference::DISABLED if raw[:default_target] == Ai::Preference::DISABLED
      preference.task_overrides = overrides
      if preference.default_connection_id
        preference.default_connection_id = nil
        preference.default_model = nil
      end
    end

    def apply_routing(preference, raw)
      apply_review_cadence(preference, raw)
      return unless raw.key?(:default_target)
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
      apply_limits(preference, raw)
    end

    # A person from before the switch existed has it on only because a usable connection exists. Before
    # that connection is revoked or removed, keep the switch on as their choice, so rotating a key never
    # hides the page they need to add the new one.
    def keep_derived_switch!
      preference = Ai::Preference.for(current_user)
      return if preference.custom_connections_explicit? || !preference.custom_connections_enabled?
      preference.custom_connections_enabled = true
      preference.custom_connections_changed_at = Time.current
      preference.custom_connections_revision += 1
      preference.save!
    end

    def require_ai_connections
      refuse_disabled unless ai_connections_enabled?
    end

    def refuse_disabled
      respond_to do |format|
        format.json { render json: {error: "ai_connections_disabled"}, status: :forbidden }
        format.any { redirect_to finance_settings_category_path("features", anchor: "settings-optional-features"), status: :see_other, alert: t("billie.ai.connections.disabled") }
      end
    end

    def feature_response(status, **flash)
      respond_to do |format|
        format.json { render json: {feature: Ai::FeatureState.as_json(ai_connections_feature), message: flash.values.first}, status: status }
        format.any { redirect_to finance_settings_category_path("features", anchor: "settings-optional-features"), status: :see_other, **flash }
      end
    end
  end
end
