module Finance
  # Explore Demo: every visitor gets a fresh, isolated account filled with synthetic data, so the real product pages
  # work unchanged and no visitor can see or change another's data. A demo account:
  # - has an address on the reserved .invalid domain (RFC 2606), so it can never receive mail, sign up for real or be
  #   confused with a person; and a random password nobody knows, so it can only be reached through the browser
  #   session that created it (no app token, no Google link, no password sign-in);
  # - is never a developer (no owner id), never an official account, and gets no BillieWeather AI (Ai::Policy);
  # - cannot upload statements or receipts, capture accounts, change email/password or sync (Finance::BaseController);
  # - expires after LIFETIME and is deleted with all its data by `bin/rails billie:demo:cleanup`.
  module DemoAccount
    DOMAIN = "demo.billieweather.invalid"
    LIFETIME = 24.hours
    MAX_ACTIVE = Integer(ENV.fetch("BILLIE_DEMO_MAX_ACTIVE", "500"))
    MODULES = %w[overview ai_assistant transactions accounts reports forecast].freeze

    class Unavailable < StandardError; end

    module_function

    def demo?(user) = user.respond_to?(:email) && user.email.to_s.end_with?("@#{DOMAIN}")

    def scope = User.where("email LIKE ?", "%@#{DOMAIN}")

    def expired(now: Time.current) = scope.where(created_at: ...(now - LIFETIME))

    def create!(locale: I18n.default_locale, now: Time.current)
      raise Unavailable, "too many active demos" if scope.where(created_at: (now - LIFETIME)..).count >= MAX_ACTIVE
      password = SecureRandom.base58(40)
      user = nil
      ActiveRecord::Base.transaction do
        user = User.create!(email: "guest-#{SecureRandom.uuid}@#{DOMAIN}", password: password, password_confirmation: password,
          nickname: "Guest", usage_region: "US", locale: locale.to_s, time_zone: "Central Time (US & Canada)")
        user.create_default_team
        Profile.find_or_create_by!(user: user)
        MODULES.each { |key| ModulePreference.set!(user: user, module_key: key, sidebar_visible: true, now: now) }
        seed!(user, today: user.finance_today(now))
      end
      user
    end

    # About three months of plausible household activity. Every name and amount is invented.
    def seed!(user, today:)
      accounts = {
        checking: account(user, "Everyday Checking", "checking", "3200", 1),
        savings: account(user, "Rainy Day Savings", "savings", "8500", 2),
        card: account(user, "Travel Card", "credit_card", "0", 3),
        brokerage: account(user, "Index Fund Brokerage", "investment", "15000", 4)
      }
      ledger = Ledger.new(user)
      start = (today << 3).beginning_of_month
      month = start
      while month <= today
        entries_for(month, accounts).each do |entry|
          next if entry[:booked_on] > today
          ledger.create(entry.merge(booked_on: entry[:booked_on].iso8601), actor: "user", origin: "manual")
        end
        month = month.next_month
      end
    end

    def account(user, name, type, opening, order)
      user.finance_bank_accounts.create!(custom_name: name, name: name, account_type: type, opening_balance: opening,
        include_in_net_worth: true, manual: true, currency: "USD", sort_order: order)
    end

    def entries_for(month, accounts)
      checking = accounts[:checking].id
      card = accounts[:card].id
      day = ->(n) { month + [n, month.end_of_month.day].min - 1 }
      [
        {kind: "income", amount: "3150", booked_on: day.call(1), account_id: checking, category: "Income", merchant_name: "Northwind Payroll"},
        {kind: "income", amount: "3150", booked_on: day.call(15), account_id: checking, category: "Income", merchant_name: "Northwind Payroll"},
        {kind: "expense", amount: "1650", booked_on: day.call(2), account_id: checking, category: "Housing", merchant_name: "Maple Court Apartments"},
        {kind: "expense", amount: "96.40", booked_on: day.call(6), account_id: checking, category: "Utilities", merchant_name: "Riverside Power & Water"},
        {kind: "expense", amount: "64.99", booked_on: day.call(9), account_id: checking, category: "Utilities", merchant_name: "Lumen Fiber Internet"},
        {kind: "expense", amount: "142.18", booked_on: day.call(4), account_id: card, category: "Food & dining", merchant_name: "Green Basket Market"},
        {kind: "expense", amount: "118.62", booked_on: day.call(18), account_id: card, category: "Food & dining", merchant_name: "Green Basket Market"},
        {kind: "expense", amount: "38.75", booked_on: day.call(11), account_id: card, category: "Food & dining", merchant_name: "Corner Noodle House"},
        {kind: "expense", amount: "52.30", booked_on: day.call(13), account_id: card, category: "Transport", merchant_name: "Metro Transit Pass"},
        {kind: "expense", amount: "44.10", booked_on: day.call(21), account_id: card, category: "Transport", merchant_name: "Harbor Fuel Stop"},
        {kind: "expense", amount: "15.99", booked_on: day.call(7), account_id: card, category: "Entertainment", merchant_name: "Cloudstream Video"},
        {kind: "expense", amount: "89.00", booked_on: day.call(24), account_id: card, category: "Shopping", merchant_name: "Pine & Thread Outfitters"},
        {kind: "expense", amount: "32.50", booked_on: day.call(26), account_id: checking, category: "Health", merchant_name: "Sunrise Pharmacy"},
        {kind: "transfer", amount: "400", booked_on: day.call(16), account_id: checking, to_account_id: accounts[:savings].id},
        {kind: "transfer", amount: "250", booked_on: day.call(17), account_id: checking, to_account_id: accounts[:brokerage].id}
      ]
    end

    # Deletes expired demo accounts with all their data, through the same steps as account deletion.
    def cleanup!(now: Time.current)
      expired(now: now).find_each.count do |user|
        ActiveRecord::Base.transaction do
          DataDeletion.new(user: user).delete_records!
          Membership.where(user_id: user.id).pluck(:team_id).uniq.each do |team_id|
            Membership.where(team_id: team_id).update_all(invitation_id: nil)
            Invitation.where(team_id: team_id).delete_all
            Team.find_by(id: team_id)&.destroy!
          end
          user.reload.destroy!
        end
        DataDeletion.clear_cached_forecasts(user.id)
        true
      end
    end
  end
end
