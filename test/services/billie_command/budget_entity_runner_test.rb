require "test_helper"

class BillieCommandBudgetEntityRunnerTest < ActiveSupport::TestCase
  Runner = BillieCommand::Evals::BudgetEntityRunner
  KNOWN_OPEN = %w[].freeze

  test "budget previews distinguish missing categories, missing budgets and selectable periods within an owner" do
    books = JSON.parse(Runner::ROOT.join("books.json").read).transform_values do |spec|
      user = create(:onboarded_user)
      Finance::Category.ensure_seeded!(user)
      spec.fetch("categories").each { |name| Finance::Category.create_for!(user, name: name, kind: "expense") }
      ids = spec.fetch("budgets").to_h do |ref, (category, period)|
        budget = user.finance_budgets.create!(category: category, period: period, amount: 100)
        [ref, budget.id.to_s]
      end
      Runner::Book.new(user: user, context: BillieCommand::ContextBuilder.new(user).build(locale: "en"), ids_by_ref: ids)
    end
    report = Runner.run(books: books)
    assert_equal Runner::ROOT.join("candidate.jsonl").each_line.count, report[:cases]
    assert_operator report[:cases], :>=, 24
    assert_empty report[:failures] - KNOWN_OPEN, "new budget entity failures"
    assert_equal report[:cases] - report[:failures].size, report[:correct]
  end
end
