require "test_helper"

# Shared with packages/finance-core/test/budgetScopes.test.ts (budget-scopes.json) plus the SQL path over a
# real ledger: compound filters, category subtrees, refunds, transfers and the no-double-counting rules (§8).
class Finance::BudgetScopesTest < ActiveSupport::TestCase
  FIXTURE = JSON.parse(File.read(Rails.root.join("packages/finance-core/fixtures/budget-scopes.json")))
  S = Finance::BudgetScopes

  def subtree
    tree = FIXTURE["tree"]
    children = tree.group_by { |_, parent| parent }.transform_values { |pairs| pairs.map(&:first) }
    ->(category) {
      found = [category]
      queue = [category]
      while (current = queue.shift)
        (children[current] || []).each { |child|
          found << child
          queue << child
        }
      end
      found
    }
  end

  def window = {from: FIXTURE.dig("window", "from"), to: FIXTURE.dig("window", "to")}

  test "fixture cases match TypeScript line for line" do
    FIXTURE["cases"].each do |c|
      result = S.summarize(S.match(FIXTURE["transactions"], c["scope"], subtree: subtree, window: window))
      assert_equal c["spentMinor"], result[:spent_minor], c["name"]
      assert_equal c["refundsMinor"], result[:refunds_minor], c["name"]
      assert_equal c["transactionIds"], result[:transaction_ids].sort_by(&:to_i), c["name"]
    end
    c = FIXTURE["consolidated"]
    independent = c["scopes"].sum { |scope| S.summarize(S.match(FIXTURE["transactions"], scope, subtree: subtree, window: window))[:spent_minor] }
    assert_equal c["sumOfIndependentMinor"], independent
    assert_equal c["spentMinor"], S.consolidated(FIXTURE["transactions"], c["scopes"], subtree: subtree, window: window)[:spent_minor]
  end

  test "validation codes and legacy mapping" do
    assert_equal [], S.problems({match: "all", include: {tags: [1]}})
    assert_equal ["match_invalid"], S.problems({match: "some"})
    assert_equal ["filter_value_invalid"], S.problems({include: {categories: [""]}})
    assert_equal ["transaction_both_included_and_excluded"], S.problems({"includeTransactions" => [1], "excludeTransactions" => ["1"]})
    assert S.whole?(S.from_legacy)
    assert_equal({"match" => "all", "include" => {"projects" => [5]}, "exclude" => {}}, S.from_legacy(project_id: 5))
  end

  class LedgerTest < ActiveSupport::TestCase
    setup do
      @user = create(:onboarded_user, usage_region: "US", time_zone: "UTC")
      @card = @user.finance_bank_accounts.create!(name: "Card", custom_name: "Card", account_type: "credit_card", currency: "USD",
        opening_balance: 0, opening_balance_on: Date.new(2026, 1, 1), include_in_net_worth: true, manual: true)
      @cash = @user.finance_bank_accounts.create!(name: "Cash", custom_name: "Cash", account_type: "checking", currency: "USD",
        opening_balance: 0, opening_balance_on: Date.new(2026, 1, 1), include_in_net_worth: true, manual: true)
      Finance::Category.create_for!(@user, name: "Groceries", parent: "Food & dining") unless Finance::CategoryTree.new(@user).include?("Groceries")
      @trip = @user.finance_projects.create!(name: "Japan trip")
      @tag = Finance::Tag.create!(user: @user, name: "Travel")
      @other = create(:onboarded_user, usage_region: "US")
      add(-50, "Groceries", account: @cash)
      add(-25, "Food & dining", account: @card, project: @trip, tag: true)
      add(10, "Groceries", kind: "refund", account: @cash)
      add(-300, "Transfers", kind: "transfer", account: @cash)
      add(-80, "Shopping", account: @card, project: @trip, tag: true)
      add(-40, "Food & dining", account: @card, excluded: true)
      add(-999, "Groceries", account: @cash, booked_on: Date.new(2026, 11, 30))
      Finance::Transaction.create!(user: @other, entry_origin: "manual", kind: "expense", amount: -500, booked_on: Date.new(2026, 12, 5),
        description: "Someone else", original_description: "Someone else", category: "Food & dining", category_source: "user")
      @scopes = S.new(@user)
      @window = {from: Date.new(2026, 12, 1), to: Date.new(2026, 12, 31)}
    end

    def add(amount, category, account:, kind: "expense", project: nil, tag: false, excluded: false, booked_on: Date.new(2026, 12, 5))
      row = Finance::Transaction.create!(user: @user, bank_account: account, entry_origin: "manual", kind: kind, amount: amount, booked_on: booked_on,
        description: "Synthetic #{category}", original_description: "Synthetic #{category}", category: category, category_source: "user", project: project, excluded: excluded)
      row.tags << @tag if tag
      row
    end

    def spent(scope) = @scopes.spending(scope, currency: "USD", window: @window)[:spent]

    test "all spending nets refunds and ignores transfers, excluded rows, other periods and other users" do
      assert_equal 145.to_d, spent({})
    end

    test "a category covers its subtree once, even when parent and child are both selected" do
      assert_equal 65.to_d, spent({include: {categories: ["Food & dining"]}})
      assert_equal 65.to_d, spent({include: {categories: ["Food & dining", "Groceries"]}})
      assert_equal 25.to_d, spent({include: {categories: ["Food & dining"], include_descendants: false}})
    end

    test "AND / OR across dimensions, excludes and explicit transaction choices" do
      assert_equal 25.to_d, spent({match: "all", include: {projects: [@trip.id], categories: ["Food & dining"]}})
      assert_equal 145.to_d, spent({match: "any", include: {projects: [@trip.id], accounts: [@cash.id]}})
      assert_equal 80.to_d, spent({include: {tags: [@tag.id]}, exclude: {categories: ["Food & dining"]}})
      groceries = Finance::Transaction.find_by(user: @user, amount: -50)
      assert_equal 130.to_d, spent({include: {tags: [@tag.id]}, includeTransactions: [groceries.id], excludeTransactions: [Finance::Transaction.find_by(user: @user, amount: -25).id]})
      transfer = Finance::Transaction.find_by(user: @user, kind: "transfer")
      assert_equal 105.to_d, spent({include: {tags: [@tag.id]}, include_transactions: [transfer.id]})
    end

    test "consolidated totals count each transaction once across overlapping budgets" do
      scopes = [{}, {include: {projects: [@trip.id]}}, {include: {tags: [@tag.id]}}]
      independent = scopes.sum { |scope| spent(scope) }
      assert_equal 145.to_d + 105 + 105, independent
      assert_equal 145.to_d, @scopes.consolidated_spending(scopes, currency: "USD", window: @window)[:spent]
    end

    test "another user's ids never match" do
      foreign = Finance::Transaction.find_by(user: @other)
      assert_equal 0.to_d, spent({include: {categories: ["Nonexistent"]}, include_transactions: [foreign.id]})
      assert_equal 4, @scopes.preview({}, window: @window).size
    end

    test "activity follows the default book" do
      assert_equal 145.to_d, spent({include: {activity: ["personal"]}})
      assert_equal 0.to_d, spent({include: {activity: ["business"]}})
    end
  end
end
