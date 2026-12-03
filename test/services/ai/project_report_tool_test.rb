require "test_helper"

class AiProjectReportToolTest < ActiveSupport::TestCase
  test "registered period report matches the ledger page, nets refunds, and qualifies missing rates" do
    owner = create(:onboarded_user, usage_region: "US")
    other = create(:onboarded_user, usage_region: "US")
    day = Date.new(1999, 2, 3)
    period = {"start_date" => day.iso8601, "end_date" => day.iso8601}
    project = owner.finance_projects.create!(name: "Office")
    account = add_account(owner, "USD")
    add_entry(owner, account, project, day, "expense", "-18.75")
    add_entry(owner, account, project, day, "refund", "3.25")
    add_entry(owner, account, nil, day, "income", "12.01")
    add_entry(owner, account, project, day.prev_day, "expense", "-14")
    add_entry(owner, account, project, day, "expense", "-13", excluded: true)
    add_entry(other, add_account(other, "USD"), other.finance_projects.create!(name: "Office"), day, "expense", "-999")
    tools = Ai::Tools.new(user: owner, executor: Finance::SmartCommand::Executor.new(user: owner, urls: {},
      money: ->(a) { a.to_s }, category_label: ->(n) { n }), skill: "billie-report", read_only: true)
    assert_includes tools.definitions.pluck(:name), "billie_project_report"
    report = -> { tools.call("billie_project_report", period).fetch(:data) }
    data = report.call
    assert data[:valuation_complete]
    assert_equal({income: "12.01", spending: "15.5"}, data[:known_totals])
    page = Finance::LedgerReport.new(user: owner, start_date: day, end_date: day).by("project")
    assert_equal page.map { |name, row| [name, row[:income].to_s("F"), row[:expense].to_s("F")] },
      data[:groups].map { |row| row.values_at(:project, :income, :spending) }
    add_entry(owner, add_account(owner, "EUR"), project, day, "expense", "-24")
    partial = report.call
    refute partial[:valuation_complete]
    assert_equal 1, partial[:missing_valuations]
    assert_equal data[:known_totals], partial[:known_totals]
    assert_equal({error: "invalid_arguments"}, tools.call("billie_project_report", {}))
    assert_equal({error: "invalid_arguments"}, tools.call("billie_project_report", period.merge("user_id" => other.id)))
    assert_empty tools.proposals
  end

  test "redacted project labels and omitted rows do not change known totals" do
    owner = create(:onboarded_user, usage_region: "US")
    day = Date.new(1999, 2, 3)
    usd = add_account(owner, "USD")
    period = {"start_date" => day.iso8601, "end_date" => day.iso8601}
    reads = Ai::FinancialReads.new(owner)
    project = owner.finance_projects.create!(name: "Synthetic 1234567890123456")
    add_entry(owner, add_account(owner, "EUR"), project, day, "expense", "-8")
    unavailable = reads.call("billie_project_report", period).fetch(:data)
    assert_nil unavailable[:known_totals]
    assert_empty unavailable[:groups]
    add_entry(owner, usd, project, day, "expense", "-90")
    25.times do |i|
      add_entry(owner, usd, owner.finance_projects.create!(name: "Project #{i}"), day, "expense", "-1")
    end
    result = reads.call("billie_project_report", period).fetch(:data)
    assert_equal 25, result[:groups].size
    assert_equal 1, result[:omitted_valued_groups]
    assert_equal "115.0", result.dig(:known_totals, :spending)
    assert_equal "[redacted]", result[:groups].first[:project]
    refute_includes result.to_json, "1234567890123456"
  end

  private

  def add_account(user, currency)
    user.finance_bank_accounts.create!(manual: true, name: currency, account_type: "checking", currency: currency)
  end

  def add_entry(user, account, project, day, kind, amount, excluded: false)
    user.finance_transactions.create!(bank_account: account, project: project, booked_on: day, description: "Synthetic",
      original_description: "Synthetic", category: "Uncategorized", amount: amount, kind: kind, excluded: excluded, entry_origin: "manual")
  end
end
