module DemoStudio
  # Isolated synthetic workspaces. Each workspace's records belong to its own synthetic user:
  # - an address on the reserved .invalid domain (RFC 2606): it can never receive mail, register,
  #   pass email verification or be mistaken for a person;
  # - a random password nobody knows, no Google link, no app token: it is reachable only through
  #   DemoStudio::SessionsController#open, by the authorized operator, for a workspace that operator owns;
  # - never a developer, never eligible for Demo Data Studio itself (DemoStudio::Access).
  # Creating, switching, resetting or deleting a workspace touches only that synthetic user's rows.
  module Workspaces
    DOMAIN = "studio.billieweather.invalid"
    MAX_PER_OWNER = 12

    class LimitReached < StandardError; end

    module_function

    def synthetic?(user) = user.respond_to?(:email) && user.email.to_s.end_with?("@#{DOMAIN}")

    def scope = User.where("email LIKE ?", "%@#{DOMAIN}")

    def build(owner:, params:)
      raise LimitReached if Workspace.owned_by(owner).count >= MAX_PER_OWNER
      profile_key = params[:profile_key].to_s
      return build_library(owner, profile_key, params) if Library.key?(profile_key)
      profile = Profiles::ALL[profile_key]
      base = params[:base_currency].presence || profile&.dig(:base_currency) || "USD"
      Workspace.new(owner_user_id: owner.id, owner_finance_uid: owner.finance_owner_uid, profile_key: profile_key,
        name: params[:name].to_s.squish.first(60).presence || "#{profile&.dig(:label) || "Workspace"} ##{SecureRandom.random_number(900) + 100}",
        seed: params[:seed].presence ? Integer(params[:seed].to_s, 10) : SecureRandom.random_number(1_000_000),
        months: Integer((params[:months].presence || 12).to_s, 10), base_currency: base,
        currencies: Array(params[:currencies]).compact_blank.map(&:to_s).uniq - [base], status: "pending")
    rescue ArgumentError
      Workspace.new(owner_user_id: owner.id, owner_finance_uid: owner.finance_owner_uid, status: "pending").tap { |workspace| workspace.errors.add(:base, :invalid) }
    end

    # A workspace that loads a synthetic-library profile: currencies and seed come from its manifest;
    # only the history window (1-24 months up to the library's as_of) is chosen.
    def build_library(owner, profile_key, params)
      library = Library.fetch(profile_key)
      Workspace.new(owner_user_id: owner.id, owner_finance_uid: owner.finance_owner_uid, profile_key: profile_key,
        name: params[:name].to_s.squish.first(60).presence || "#{library.id} library ##{SecureRandom.random_number(900) + 100}",
        seed: library.seed, months: Integer((params[:months].presence || 24).to_s, 10), base_currency: library.currency,
        currencies: library.foreign_currencies, status: "pending")
    end

    # A fresh synthetic user for the workspace (replacing any previous one).
    def provision_user!(workspace, owner:)
      password = SecureRandom.base58(40)
      user = User.create!(email: "ws-#{SecureRandom.uuid}@#{DOMAIN}", password: password, password_confirmation: password,
        nickname: workspace.name.first(40), usage_region: owner.usage_region.presence || "US", locale: owner.locale.presence || I18n.default_locale.to_s,
        time_zone: owner.time_zone.presence || "UTC")
      user.create_default_team
      Finance::Profile.find_or_create_by!(user: user)
      Finance::ModuleCatalog.enabled_modules.each do |definition|
        Finance::ModulePreference.set!(user: user, module_key: definition.id, sidebar_visible: true, now: Time.current)
      end
      workspace.update!(workspace_user_id: user.id)
      user
    end

    # Deletes a synthetic user and every record it owns, through the same steps as Explore Demo cleanup.
    def destroy_user!(user)
      raise ArgumentError, "not a synthetic workspace user" unless synthetic?(user)
      ActiveRecord::Base.transaction do
        Finance::DataDeletion.new(user: user).delete_records!
        Membership.where(user_id: user.id).pluck(:team_id).uniq.each do |team_id|
          Membership.where(team_id: team_id).update_all(invitation_id: nil)
          Invitation.where(team_id: team_id).delete_all
          Team.find_by(id: team_id)&.destroy!
        end
        user.reload.destroy!
      end
      Finance::DataDeletion.clear_cached_forecasts(user.id)
    end

    def delete!(workspace)
      user = workspace.workspace_user
      destroy_user!(user) if user
      workspace.destroy!
    end

    # Only one workspace is "active" (the one previewed by default) per owner.
    def activate!(workspace)
      Workspace.transaction do
        Workspace.where(owner_finance_uid: workspace.owner_finance_uid).where.not(id: workspace.id).update_all(active: false)
        workspace.update!(active: true)
      end
    end

    # Synthetic users with no workspace row, or whose operator account was deleted. Safe to run any time.
    def cleanup_orphans!
      orphan_rows = Workspace.where(owner_user_id: nil)
      count = 0
      orphan_rows.find_each do |workspace|
        delete!(workspace)
        count += 1
      end
      linked = Workspace.where.not(workspace_user_id: nil).select(:workspace_user_id)
      scope.where.not(id: linked).find_each do |user|
        destroy_user!(user)
        count += 1
      end
      count
    end
  end
end
