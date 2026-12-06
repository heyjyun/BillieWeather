require "test_helper"

# Unit regressions for the general resolver defects found by the candidate entity corpus (dv_* cases).
class BillieCommandEntityResolverRegressionTest < ActiveSupport::TestCase
  Account = Struct.new(:id, :name, :custom_name, :bank_name, :last4, :currency, :account_type, keyword_init: true) do
    def display_name = custom_name.presence || name
    def archived? = false
  end
  Directory = Struct.new(:finance_bank_accounts)
  Ordered = Struct.new(:ordered)
  Context = Struct.new(:categories) do
    def account_for_ref(_) = nil
  end

  def resolver(accounts, categories: [])
    BillieCommand::Execution::EntityResolver.new(Directory.new(Ordered.new(accounts)), Context.new(categories))
  end

  def household
    [Account.new(id: 1, name: "招商银行储蓄卡", bank_name: "招商银行", last4: "6214", currency: "CNY", account_type: "savings"),
      Account.new(id: 2, name: "招商银行信用卡", bank_name: "招商银行", last4: "8848", currency: "CNY", account_type: "credit_card"),
      Account.new(id: 3, name: "Chase Sapphire", bank_name: "Chase", last4: "4417", currency: "USD", account_type: "credit_card"),
      Account.new(id: 4, name: "Chase Total Checking", bank_name: "Chase", last4: "0921", currency: "USD", account_type: "checking"),
      Account.new(id: 5, name: "Wise", bank_name: "Wise", last4: "", currency: "EUR", account_type: "checking"),
      Account.new(id: 6, name: "Wise", bank_name: "Wise", last4: "", currency: "GBP", account_type: "checking"),
      Account.new(id: 7, name: "Fidelity Brokerage", bank_name: "Fidelity", last4: "7731", currency: "USD", account_type: "investment")]
  end

  def resolve(text, **options)
    result = resolver(household).account(text, **options)
    [result.status, result.found? ? result.value.id : result.options.map { |o| o[:value].to_i }]
  end

  test "registry aliases of an account's institution find it" do
    assert_equal [:ambiguous, [1, 2]], resolve("招行")
    assert_equal [:ambiguous, [1, 2]], resolve("CMB")
    assert_equal [:ambiguous, [3, 4]], resolve("JPMorgan Chase")
  end

  test "immediately repeated words collapse" do
    assert_equal [:ambiguous, [1, 2]], resolve("招商银行银行")
    assert_equal [:found, 3], resolve("chase chase sapphire")
  end

  test "a stated account type narrows the matches and conflicts with other types" do
    assert_equal [:found, 2], resolve("招行信用卡")
    assert_equal [:found, 3], resolve("Chase credit card")
    assert_equal [:found, 4], resolve("chase debit card")
    assert_equal [:missing, household.map(&:id)], resolve("Fidelity credit card")
    assert_equal [:found, 7], resolve("my brokerage")
  end

  test "a currency named in the mention selects the account in that currency" do
    assert_equal [:found, 5], resolve("Wise €")
    assert_equal [:found, 6], resolve("Wise 英镑账户")
    assert_equal :missing, resolve("Wise yen").first
  end

  test "more ways of writing a card suffix, including a bare suffix after the name" do
    assert_equal [:found, 2], resolve("*8848")
    assert_equal [:found, 1], resolve("6214结尾的卡")
    assert_equal [:found, 1], resolve("卡号后四位6214")
    assert_equal [:found, 3], resolve("Chase 4417")
    assert_equal :missing, resolve("Fidelity 4417").first
  end

  test "a one-letter typo in a longer word is tolerated only when nothing else matches" do
    assert_equal [:found, 3], resolve("Chase Saphire")
  end

  test "typo tolerance never ignores a qualifier it cannot check and clarifies when several accounts fit" do
    assert_equal :missing, resolve("招商银行 Saphire").first
    assert_equal :missing, resolve("Chase Saphire 9999").first
    assert_equal :missing, resolve("Chase Saphire 招行").first
    assert_equal [:ambiguous, [3, 4]], resolve("Chasse")
    assert_equal :missing, resolve("Citibank").first
  end

  test "an account of another user is never offered, even for an exact name" do
    mine = [Account.new(id: 1, name: "Private", bank_name: "Chase", last4: "1111", currency: "USD", account_type: "checking")]
    assert_equal :missing, resolver(mine).account("Chase Sapphire 4417").status
    assert_equal :missing, resolver(mine).account("Fidelity").status
  end

  test "category labels: and/&, plurals, hierarchy paths, short Chinese prefixes and typos" do
    names = ["Food & dining", "Restaurants", "Groceries", "工作室房租", "工作室网费"]
    r = resolver([], categories: names)
    assert_equal "Food & dining", r.category_resolution("Food and dining").value
    assert_equal "Groceries", r.category_resolution("grocery").value
    assert_equal "Restaurants", r.category_resolution("Food & dining > Restaurants").value
    assert_equal ["工作室房租", "工作室网费"], r.category_resolution("工作室").options.pluck(:value)
    assert_equal "Restaurants", r.category_resolution("Resturants").value
    assert_equal :missing, r.category_resolution("房租").status
  end

  test "a multi-word transaction query matches every word that occurs in the person's transactions" do
    user = create(:onboarded_user)
    account = user.finance_bank_accounts.create!(manual: true, name: "Main", account_type: "checking", currency: "USD")
    trip = user.finance_transactions.create!(bank_account: account, entry_origin: "manual", kind: "expense", amount: "-18.40",
      booked_on: Date.current, description: "UBER *TRIP", category: Finance::Transaction::UNCATEGORIZED, category_source: "user")
    user.finance_transactions.create!(bank_account: account, entry_origin: "manual", kind: "expense", amount: "-31.00",
      booked_on: Date.current, description: "UBER *EATS", category: Finance::Transaction::UNCATEGORIZED, category_source: "user")
    r = BillieCommand::Execution::EntityResolver.new(user, nil)
    assert_equal [trip.id], r.transactions(query: "uber trip").map(&:id)
    assert_equal 1, r.transactions(query: "uber eats order").size
    assert_empty r.transactions(query: "lyft ride")
    # An unmatched word that is not generic changes what is meant: it is never ignored.
    assert_empty r.transactions(query: "uber refund")
  end

  test "recurring rules: generic words, repetitions and typos do not hide the named rule" do
    user = create(:onboarded_user)
    rule = ->(name, merchant) { user.finance_recurring_rules.create!(name: name, frequency: "monthly", interval: 1, start_on: Date.current, template: {"kind" => "expense", "merchant_name" => merchant}) }
    netflix = rule.call("Netflix", "Netflix")
    life = rule.call("Life insurance", "State Farm")
    rule.call("Car insurance", "GEICO")
    rent = rule.call("房租", "链家")
    handler = Class.new {
      include BillieCommand::Handlers::SingleRecurringRule

      attr_reader :user
      def initialize(user) = @user = user
    }.new(user)

    match = ->(text) { handler.send(:matching_rules, text).map(&:id) }
    assert_equal [netflix.id], match.call("netflix subscription")
    assert_equal [netflix.id], match.call("Netflix 订阅")
    assert_equal [netflix.id], match.call("netflix netflix")
    assert_equal [netflix.id], match.call("netflx")
    assert_equal [life.id], match.call("State Farm life insurance")
    assert_equal [rent.id], match.call("每月房租")
    assert_empty match.call("Hulu")
  end

  test "a fixed-asset name that matches nothing is unknown, not a choice among every asset" do
    user = create(:onboarded_user)
    %w[Tesla Honda].each { |name| Finance::FixedAsset.create!(user: user, name: name, category: "equipment", currency: "USD") }
    flat = Finance::FixedAsset.create!(user: user, name: "上海的房子", category: "equipment", currency: "USD")
    operations = Finance::FixedAssets::Operations.new(user, today: Date.current)
    assert_equal [nil, []], operations.find("Rivian")
    assert_equal [flat, []], operations.find("上海房子")
    assert_equal 3, operations.find("").last.size
  end

  test "account descriptions: amount currencies, curated institutions, CMB next to Chinese, institution-only mentions" do
    describe = lambda do |text, locale: "zh-CN", book: "CNY"|
      BillieCommand::Intelligence::AccountDescription.new(book_currency: book, locale: locale, today: "2026-12-01").call(text).first
    end
    assert_equal "HKD", describe.call("我有一个工商银行储蓄卡，余额5万港币").sole.dig("fields", "currency", "value")
    assert_equal "JPY", describe.call("我有一个储蓄卡，余额10万日元").sole.dig("fields", "currency", "value")
    assert_equal "CAD", describe.call("I have a savings account with C$800", locale: "en", book: "USD").sole.dig("fields", "currency", "value")
    assert_equal "Bank of America", describe.call("I also have a Bank of America savings account", locale: "en", book: "USD").sole.dig("fields", "institution", "value")
    assert_equal "招商银行", describe.call("我有一张CMB信用卡").sole.dig("fields", "institution", "value")
    alipay = describe.call("我有一个支付宝，余额300").sole
    assert_equal ["支付宝", "payment_app", "inferred"], [alipay.dig("fields", "institution", "value"), alipay.dig("fields", "account_type", "value"), alipay.dig("fields", "account_type", "state")]
    assert_equal "Venmo", describe.call("我有一个Venmo钱包，余额50美元").sole.dig("fields", "institution", "value")
    assert_empty describe.call("招商银行今天几点关门")
  end
end
