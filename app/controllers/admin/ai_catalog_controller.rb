module Admin
  # Admin → BillieWeather AI: plans (names, prices, allowances, rate limits, allowed models, routing)
  # and model prices. Changes apply to the next request; no client update is needed. Nothing here
  # charges anyone: prices are display values until a billing provider is authorized (Ai::Billing).
  class AiCatalogController < BaseController
    def index
      Ai::Plan.ensure_defaults!
      Ai::PricingRegistry.ensure_synced!
      @unpriced = Ai::PricingRegistry.unpriced_usage
      @plans = Ai::Plan.ordered.to_a
      @prices = Ai::ModelPrice.order(:provider, :model).to_a
      @billing = Ai::Billing.provider
      @managed_configured = Ai::Managed.configured?
      @usage = Ai::UsageReport.new(environment: Ai::LayerConfig.environment)
    end

    def update_plan
      plan = Ai::Plan.find_by!(key: params[:key])
      attributes = params.require(:plan).permit(:name, :active, :price_cents, :currency, :monthly_token_allowance, :monthly_request_allowance,
        :monthly_cost_cap_micros, :requests_per_minute, :allowed_models)
      numbers = %i[price_cents monthly_token_allowance monthly_request_allowance monthly_cost_cap_micros requests_per_minute]
      numbers.each { |name| attributes[name] = attributes[name].presence&.to_i if attributes.key?(name) }
      attributes[:active] = attributes[:active] == "1" if attributes.key?(:active)
      attributes[:allowed_models] = attributes[:allowed_models].to_s.split(/[\s,]+/).reject(&:blank?).first(30) if attributes.key?(:allowed_models)
      if plan.update(attributes)
        back(notice: t("billie.ai.admin.saved"))
      else
        back(alert: plan.errors.full_messages.to_sentence)
      end
    end

    def upsert_price
      attributes = params.require(:price).permit(:provider, :model, :input_micros_per_mtok, :output_micros_per_mtok, :micros_per_unit, :managed, :active)
      price = Ai::ModelPrice.find_or_initialize_by(provider: attributes[:provider].to_s.strip, model: attributes[:model].to_s.strip)
      price.assign_attributes(input_micros_per_mtok: attributes[:input_micros_per_mtok].to_i, output_micros_per_mtok: attributes[:output_micros_per_mtok].to_i,
        managed: attributes[:managed] == "1", active: attributes[:active] != "0")
      if attributes.key?(:micros_per_unit)
        rate = attributes[:micros_per_unit].presence
        if rate && (!/\A\d{1,10}\z/.match?(rate.to_s) || rate.to_i > 2_147_483_647)
          return back(alert: t("errors.messages.invalid"))
        end
        price.assign_attributes(billing_unit: rate && "decisions", micros_per_unit: rate&.to_i)
      end
      if price.save
        back(notice: t("billie.ai.admin.saved"))
      else
        back(alert: price.errors.full_messages.to_sentence)
      end
    end

    # Assigns a plan by hand (support, testing). Never charges: billing_provider "manual".
    def grant_plan
      user = User.find(params[:user_id])
      plan = Ai::Plan.find_by!(key: params[:plan_key])
      subscription = Ai::Subscription.find_or_initialize_by(user: user)
      subscription.update!(plan_key: plan.key, status: "active", billing_provider: "manual", cancel_at_period_end: false, canceled_at: nil,
        current_period_start: Time.current, current_period_end: (plan.key == Ai::Plan::FREE) ? nil : 1.month.from_now)
      back(notice: t("billie.ai.admin.saved"))
    rescue ActiveRecord::RecordNotFound
      back(alert: t("billie.ai.admin.not_found"))
    end

    private

    def back(**flash) = redirect_to(admin_ai_catalog_path, status: :see_other, **flash)
  end
end
