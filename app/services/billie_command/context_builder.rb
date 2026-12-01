module BillieCommand
  # Trusted runtime context (prompt Layer C) and the minimum entity list (Layer D), built on the server
  # for the signed-in person. Accounts appear to the model only as opaque per-request refs with a name,
  # type and currency: no numbers, balances, institutions' account numbers or history.
  class ContextBuilder
    Context = Data.define(:today, :now, :time_zone, :locale, :base_currency, :current_page, :modules, :accounts, :categories, :account_refs) do
      def account_for_ref(ref) = account_refs[ref.to_s]
    end

    def initialize(user)
      @user = user
    end

    def build(locale:, current_page: nil, now: Time.current)
      accounts = @user.finance_bank_accounts.ordered.reject(&:archived?)
      refs = accounts.each_with_index.to_h { |account, index| ["acct_#{index + 1}", account] }
      Context.new(
        today: @user.finance_today(now),
        now: now,
        time_zone: @user.time_zone.presence || User::FINANCE_DEFAULT_TIME_ZONE,
        locale: locale || I18n.locale.to_s,
        base_currency: base_currency,
        current_page: Registry::PAGES.key?(current_page.to_s) ? current_page : nil,
        modules: Registry.available_for(@user).filter_map(&:module_id).uniq,
        accounts: refs.map { |ref, account| {ref: ref, name: account.display_name.to_s.first(60), type: account.account_type, currency: account.currency} },
        categories: Finance::Category.names_for(@user).first(150),
        account_refs: refs
      )
    end

    private

    def base_currency
      Finance::Fx::Preferences.new(@user).read[:base_currency]
    rescue
      @user.finance_profile&.currency || "USD"
    end
  end
end
