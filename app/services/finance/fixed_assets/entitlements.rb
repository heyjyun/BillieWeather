module Finance
  module FixedAssets
    # Feature Entitlements for Fixed Assets capabilities (future product editions). One of five separate layers:
    #
    #   Feature Flags      — is the code switched on at all (Finance::ModuleCatalog availability, release flags)
    #   Entitlements       — may this account use a capability (this module)
    #   User Preferences   — what the person chose to see (Display Options, sidebar)
    #   Contextual Display — whether a module applies to this asset (e.g. no Accounting tab without accounting data)
    #   Authorization      — may this person touch this record (current_user scoping, composite foreign keys)
    #
    # Today every generally released capability is granted to every authorized account: there are no plans,
    # editions, paywalls, lock icons or upgrade prompts. A future edition changes GRANTS (or a later data source)
    # only; it never deletes or hides data: an asset, valuation, loan, accounting record, document or preference
    # stays stored and exportable whatever the entitlements say. Edition names are deliberately not defined here.
    module Entitlements
      CAPABILITIES = %w[
        fixed_assets.portfolio fixed_assets.quick_add fixed_assets.billie_actions fixed_assets.valuation_engine
        fixed_assets.automatic_valuation fixed_assets.display_options fixed_assets.additional_details
        fixed_assets.accounting_details fixed_assets.accounting_engine fixed_assets.register fixed_assets.register_export
        fixed_assets.disposal financing.engine financing.simulation financing.loan_management financing.scenarios
      ].freeze
      ALL_AUTHORIZED = :all_authorized_users
      # capability => who is granted. Only ALL_AUTHORIZED exists today.
      GRANTS = CAPABILITIES.index_with { ALL_AUTHORIZED }.freeze

      module_function

      def granted?(user, capability)
        raise ArgumentError, "unknown capability #{capability}" unless CAPABILITIES.include?(capability.to_s)
        return false if user.nil?
        GRANTS.fetch(capability.to_s) == ALL_AUTHORIZED
      end

      def granted_capabilities(user) = CAPABILITIES.select { |capability| granted?(user, capability) }
    end
  end
end
