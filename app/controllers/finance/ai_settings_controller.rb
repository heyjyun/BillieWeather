module Finance
  # The website's BillieWeather AI settings: AI Permissions & Privacy (Settings › Privacy & Permissions),
  # BillieWeather AI's limits and scheduled review, and its plan (Settings › Features & Sidebar), and the
  # AI response language (Settings › Language). Every lookup is scoped to current_user.
  #
  # The website has no AI Connections: there is no page, switch, provider choice, key, endpoint or
  # fallback a person can configure (docs/architecture/ai-architecture-v2.md §2). Every request uses
  # BillieWeather AI (Ai::Router).
  class AiSettingsController < BaseController
    after_action { response.headers["Cache-Control"] = "no-store, private" }

    MICROS = 1_000_000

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

    # Two forms, each applying only its own fields:
    # - section "privacy" (Privacy & Permissions): whether BillieWeather AI may be used, and whether
    #   Ask Billie is limited to read-only tools.
    # - section "official" (Features & Sidebar › BillieWeather AI): personal monthly limits and the
    #   scheduled financial review.
    # Anything else (the retired provider-routing form) is refused.
    def update_preferences
      raw = params.require(:ai_preference).permit(:managed_ai_enabled, :agent_read_only, :review_cadence, :monthly_token_limit, :monthly_spend_limit, :learning_receipt, :section)
      section = raw[:section].presence_in(%w[privacy official])
      return head(:not_found) if section.nil?
      saved, preference = current_user.with_lock do
        preference = Ai::Preference.for(current_user)
        (section == "privacy") ? apply_privacy(preference, raw) : apply_official(preference, raw)
        saved = preference.save
        if saved && section == "privacy"
          current_user.update!(managed_ai_consented_at: (Time.current if preference.managed_ai_enabled))
        end
        if saved && section == "official" && raw.key?(:learning_receipt)
          CloudLearning.configure!(current_user, preference, raw[:learning_receipt])
        elsif saved && !preference.managed_ai_allowed?
          CloudLearning.configure!(current_user, preference, nil)
        end
        [saved, preference]
      end
      anchor = (section == "privacy") ? "settings-ai-privacy" : "settings-official-ai"
      if saved
        path = (section == "privacy") ? settings_anchor_path(anchor) : finance_settings_category_path("features", anchor: anchor)
        redirect_to path, status: :see_other, notice: t("billie.ai.settings.saved")
      else
        back(alert: preference.errors.full_messages.to_sentence, anchor: anchor)
      end
    rescue ArgumentError
      back(alert: t("billie.ai.settings.invalid_number"), anchor: "settings-official-ai")
    end

    # No billing provider is active, so subscribing never charges: it explains that plans are not on sale.
    def subscribe
      plan = Ai::Plan.find_by(key: params[:plan].to_s, active: true)
      return back(alert: t("billie.ai.settings.plan_unavailable")) unless plan
      Ai::Billing.provider.checkout(user: current_user, plan: plan)
    rescue Ai::Error
      back(alert: t("billie.ai.errors.billing_unavailable"))
    end

    def cancel_subscription
      subscription = current_user.ai_subscription
      return back(alert: t("billie.ai.settings.plan_unavailable")) unless subscription && Ai::Billing.provider.cancel(subscription: subscription)
      back(notice: t("billie.ai.settings.subscription_canceled"))
    end

    def resume_subscription
      return back(alert: t("billie.ai.settings.plan_unavailable")) unless current_user.ai_subscription&.resume!
      back(notice: t("billie.ai.settings.saved"))
    end

    private

    def back(anchor: "settings-ai-usage", **flash)
      path = (anchor == "settings-official-ai") ? finance_settings_category_path("features", anchor: anchor) : settings_anchor_path(anchor)
      redirect_to path, status: :see_other, **flash
    end

    # Allowing BillieWeather AI also clears the retired "local only" and "no cloud AI" switches, which
    # would otherwise keep blocking it with no control left to change them.
    def apply_privacy(preference, raw)
      preference.agent_read_only = raw[:agent_read_only] == "1" if raw.key?(:agent_read_only)
      preference.managed_ai_enabled = raw[:managed_ai_enabled] == "1"
      if preference.managed_ai_enabled
        preference.local_only = false
        preference.allow_cloud = true
      end
    end

    def apply_official(preference, raw)
      if raw.key?(:review_cadence)
        preference.review_cadence = raw[:review_cadence].presence
        preference.last_review = nil if preference.review_cadence_changed?
      end
      preference.monthly_token_limit = raw[:monthly_token_limit].presence&.to_i
      preference.monthly_spend_limit_micros = raw[:monthly_spend_limit].presence && (BigDecimal(raw[:monthly_spend_limit].to_s) * MICROS).to_i
    end
  end
end
