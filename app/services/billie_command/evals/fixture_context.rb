module BillieCommand
  module Evals
    # A fixed, synthetic person for evaluations: four accounts, one confirmed alias, the default categories and a
    # fixed "today". Evaluations never read a real person's data and never write financial records.
    module FixtureContext
      TODAY = Date.new(2026, 12, 1)
      Account = Struct.new(:id, :display_name, :custom_name, :name, :bank_name, :last4, :currency, :account_type, keyword_init: true)
      ACCOUNTS = {
        "acct_1" => Account.new(id: 1, display_name: "Chase Sapphire", name: "Chase Sapphire", bank_name: "Chase", last4: "1234", currency: "USD", account_type: "credit_card"),
        "acct_2" => Account.new(id: 2, display_name: "BofA Checking", name: "BofA Checking", bank_name: "Bank of America", last4: "5678", currency: "USD", account_type: "checking"),
        "acct_3" => Account.new(id: 3, display_name: "Alipay", name: "Alipay", bank_name: "支付宝", last4: "", currency: "CNY", account_type: "payment_app"),
        "acct_4" => Account.new(id: 4, display_name: "Home Mortgage", name: "Home Mortgage", bank_name: "Wells Fargo", last4: "9012", currency: "USD", account_type: "loan")
      }.freeze
      ACCOUNT_IDS = ACCOUNTS.values.map { |a| a.id.to_s }.freeze
      ALIASES = {"小蓝卡" => 1, "工资卡" => 2}.freeze

      # Stands in for SystemOne::Personalization (confirmed aliases only; nothing is recorded).
      class Personalization
        def account_aliases = ALIASES
        def category_aliases = {"宵夜" => "Restaurants"}
        def touch_used!(*) = nil
      end

      module_function

      def context(locale: "zh-CN")
        ContextBuilder::Context.new(today: TODAY, now: TODAY.to_time, time_zone: "America/Chicago", locale: locale, base_currency: "USD", current_page: nil,
          modules: [], accounts: [], categories: Finance::DefaultCategories::ALL.map(&:name), account_refs: ACCOUNTS)
      end

      def parser(rules: nil, locale: "zh-CN", semantic_fallback: true)
        SystemOne::Parser.new(user: nil, context: context(locale: locale), personalization: Personalization.new, rules: rules, semantic_fallback: semantic_fallback)
      end
    end
  end
end
