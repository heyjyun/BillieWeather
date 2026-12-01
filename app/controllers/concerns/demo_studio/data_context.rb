module DemoStudio
  # Workspace data context for Demo Data Studio's operator (DemoStudio::Context).
  #
  # Two identities per request:
  # - authenticated_user: who is signed in (Warden/Devise). Never changes when switching workspaces; used for
  #   permissions, account settings, sign-in history, Demo Data Studio and Support Admin.
  # - current_user: inside the finance product (controller paths finance/*: every module, Ask Billie, the command
  #   bar, Billie Command, AI Insight, imports, exports) it is the data owner: the selected workspace's synthetic
  #   user while a Demo workspace is selected, otherwise the signed-in person. Every existing query, cache key,
  #   calculation, AI call and write that is scoped to current_user therefore follows the selected workspace
  #   without any change to those pipelines, and stays confined to that workspace's own user_id.
  #
  # Account-level finance actions (password, sessions, nickname, region, language, subscription) always act on the
  # signed-in account, and device/credential links (local devices, capture tokens, account capture, cloud database
  # name) are refused while a Demo workspace is selected: they must never be attached to a synthetic user.
  module DataContext
    extend ActiveSupport::Concern

    IDENTITY_ACTIONS = {
      "finance/settings" => %w[update nickname dismiss_nickname_prompt password sessions password_reset supporter_recognition],
      "finance/ai_settings" => %w[update_language subscribe cancel_subscription resume_subscription]
    }.freeze
    # Settings tabs that only hold account-level sections (Account, Language).
    IDENTITY_SETTINGS_CATEGORIES = %w[account language].freeze
    REFUSED_ACTIONS = {
      "finance/local_devices" => :all, "finance/capture_tokens" => :all, "finance/account_captures" => :all,
      "finance/settings" => %w[database_name]
    }.freeze

    included do
      helper_method :authenticated_user, :demo_data_context, :demo_data_identity_request?
      before_action :refuse_in_demo_data_context
      after_action :keep_concurrent_workspace_switch, if: :demo_data_read_request?
    end

    # Devise's current_user is the signed-in person; inside the finance product it becomes the data owner.
    def current_user
      demo_data_owner || super
    end

    private

    def authenticated_user
      return @authenticated_user if defined?(@authenticated_user)
      @authenticated_user = warden.authenticate(scope: :user)
    end

    # The selected Demo workspace (DemoStudio::Context::Selection) or nil for the Personal Workspace. A stored
    # selection that no longer validates is dropped from the session.
    def demo_data_context
      return @demo_data_context if defined?(@demo_data_context)
      raw = session[Context::SESSION_KEY]
      @demo_data_context = (raw.present? && authenticated_user) ? Context.resolve(authenticated_user, raw) : nil
      session.delete(Context::SESSION_KEY) if raw.present? && @demo_data_context.nil?
      @demo_data_context
    end

    def demo_data_owner
      return nil unless demo_data_scoped_request?
      demo_data_context&.user
    end

    def demo_data_scoped_request?
      controller_path.to_s.start_with?("finance/") && !demo_data_identity_request?
    end

    def demo_data_identity_request?
      return true if IDENTITY_ACTIONS.fetch(controller_path, []).include?(action_name)
      controller_path == "finance/settings" && action_name == "show" && IDENTITY_SETTINGS_CATEGORIES.include?(params[:category].to_s)
    end

    def demo_data_refused_request?
      refused = REFUSED_ACTIONS[controller_path]
      refused == :all || Array(refused).include?(action_name)
    end

    # The selection lives in the cookie session, and Rack writes the session cookie back after every request
    # that read it. A read (e.g. the Overview's async /app.json sections) that started before a switch and
    # finished after it would write the old selection back and silently undo the switch (or a return to the
    # Personal Workspace). So for the operator, a GET/HEAD whose session is exactly what the browser sent (compared
    # with the decoded session cookie, so a sign-in or any other change made anywhere in the request is still
    # saved; no flash either) skips the cookie write: it has nothing to save, and the browser keeps the newest
    # selection.
    def demo_data_read_request? = request.get? || request.head?

    def keep_concurrent_workspace_switch
      return unless authenticated_user && Access.authorized?(authenticated_user)
      return if session.key?("flash") || !flash.empty?
      sent = request.cookie_jar.signed_or_encrypted[request.session_options[:key] || Rails.application.config.session_options[:key]]
      request.session_options[:skip] = true if sent.is_a?(Hash) && sent == session.to_hash
    end

    def refuse_in_demo_data_context
      return unless controller_path.to_s.start_with?("finance/") && demo_data_refused_request? && demo_data_context
      message = I18n.t("billie.demo_studio.context.refused")
      respond_to do |format|
        format.json { render json: {error: "demo_workspace_refused"}, status: :forbidden }
        format.any { redirect_to finance_dashboard_path, alert: message, status: :see_other }
      end
    end
  end
end
