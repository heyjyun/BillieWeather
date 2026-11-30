module Ai
  # Permission checks for one target, before any data leaves BillieWeather.
  module Policy
    module_function

    def check!(user, preference, target, proposed: nil, now: Time.current)
      if target.managed?
        raise Error, :blocked_by_policy unless preference.managed_ai_enabled
        raise Error, :blocked_by_policy if preference.local_only || !preference.allow_cloud
        raise Error, :not_configured unless Managed.configured?
      else
        connection = target.connection
        raise Error, :blocked_by_policy unless connection.user_id == user.id
        # Settings › Features & Sidebar › AI Connections is off: own connections are never used.
        raise Error, :blocked_by_policy unless preference.custom_connections_enabled?
        raise Error, :not_configured if connection.status != "active" || connection.revoked? || !connection.definition.connectable?
        raise Error, :not_configured if connection.definition.requires_secret && connection.api_key.blank?
        if connection.local?
          raise Error, :blocked_by_policy unless EndpointGuard.private_allowed?
        else
          raise Error, :blocked_by_policy if preference.local_only || !preference.allow_cloud
          raise Error, :consent_required unless connection.consented?
        end
      end
      Limits.check!(user, preference, proposed: proposed, now: now)
      Entitlements.check!(user, target, proposed: proposed, now: now) if target.managed?
      true
    end
  end
end
