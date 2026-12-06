require "test_helper"

class ProjectBudgetFxTest < ActiveSupport::TestCase
  test "last month's project spending requires FX on each booking date before it can set a budget" do
    user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    project = user.finance_projects.create!(name: "Studio build")
    context = BillieCommand::ContextBuilder.new(user).build(locale: "en", now: Time.utc(2001, 3, 15, 18))
    assert_equal "USD", context.base_currency
    validator = BillieCommand::Execution::Validator.new(user: user, context: context)
    step = validator.step({"intent" => "budget.update", "parameters" => {"project" => project.id.to_s,
                                                                         "base" => "last_month_spending", "change_direction" => "decrease", "change_percent" => "10"},
      "missing_fields" => [], "ambiguities" => []})
    assert_empty step.issues
    handler = BillieCommand::Handlers::BudgetSet.new(user: user, context: context,
      resolver: BillieCommand::Execution::EntityResolver.new(user, context), urls: ->(name, **) { "/#{name}" })

    usd, eur = %w[USD EUR].map do |currency|
      user.finance_bank_accounts.create!(manual: true, account_type: "checking", name: currency, currency: currency)
    end
    first = Date.new(2001, 2, 2)
    last = Date.new(2001, 2, 20)
    [[usd, first, "-10.00"], [eur, first, "-10.00"], [eur, last, "-8.00"]].each do |account, date, amount|
      user.finance_transactions.create!(bank_account: account, project: project, booked_on: date, amount: amount,
        kind: "expense", entry_origin: "manual", description: "Studio materials", category: Finance::Transaction::UNCATEGORIZED, category_source: "user")
    end

    save_quote(first, "0.5")
    save_quote(last + 1, "0.1")
    incomplete = handler.prepare(step)
    assert_equal ["amount", "amount_missing"], incomplete.clarifications.sole.values_at(:field, :code)
    assert_empty incomplete.operations
    assert_nil incomplete.card

    save_quote(last, "0.8")
    preview = handler.prepare(step)
    assert_empty preview.clarifications
    # USD 10 + EUR 10 / 0.5 + EUR 8 / 0.8 = USD 40. The later 0.1 quote never applies.
    assert_equal ["USD", "40.00"], preview.card.fetch(:basis).values_at(:currency, :amount)
    assert_equal "36.00", preview.operations.sole.fetch(:after).fetch(:amount)
    assert_empty user.finance_budgets
  end

  private

  def save_quote(on, eur_per_usd)
    fetched = Time.utc(on.year, on.month, on.day, 18)
    quote = Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "EUR" => eur_per_usd},
      effective_on: on, provider: "Test", fetched_at: fetched.iso8601)
    Finance::Fx::Store.new.save(quote, synchronized_at: fetched)
  end
end
