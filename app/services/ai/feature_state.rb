module Ai
  # The AI Connections switch as every client sees it (website JSON, GET/PATCH /api/client/v1/ai).
  # `explicit` is false while the account never chose and the value is derived from its connections;
  # `revision` is what a device sends back as `expected_revision`, so a stale device cannot overwrite a
  # newer choice. Contains no connection, key or model.
  module FeatureState
    module_function

    def as_json(preference)
      {id: "ai_connections", enabled: preference.custom_connections_enabled?, explicit: preference.custom_connections_explicit?,
       revision: preference.custom_connections_revision.to_i, changed_at: preference.custom_connections_changed_at&.utc&.iso8601(3)}
    end
  end
end
