require "test_helper"

class AiReconciliationScopeTest < ActiveSupport::TestCase
  test "amount mismatch count describes the source cutoff even when the only discrepancy falls outside it" do
    owner = create(:onboarded_user)
    executor = Finance::SmartCommand::Executor.new(user: owner, urls: {}, money: ->(a) { a.to_s }, category_label: ->(n) { n })
    tools = Ai::Tools.new(user: owner, executor: executor, read_only: true)
    receipt_attrs = {user_id: owner.id, source: "manual", status: "matched", total: 5, currency: "USD"}
    discrepancy = Finance::Receipt.create!(receipt_attrs)
    account = owner.finance_bank_accounts.create!(manual: true, name: "Checking", account_type: "checking", currency: "USD")
    entry = owner.finance_transactions.create!(bank_account: account, booked_on: owner.finance_today, description: "Test", original_description: "Test",
      category: "Uncategorized", amount: -6, kind: "expense", entry_origin: "manual")
    discrepancy.matches.create!(user: owner, finance_transaction: entry, status: "confirmed", level: "manual", decided_by: "user", decided_at: Time.current, score: 100)
    assert_equal "amount_mismatch", discrepancy.reload.verification
    Finance::Receipt.insert_all!(Array.new(Finance::ReconciliationReport::LIMIT) { receipt_attrs.merge(updated_at: 1.hour.from_now) })
    data = tools.call("billie_reconcile", {}).fetch(:data)
    assert_equal 0, data.fetch(:review_counts).fetch(:amount_mismatch)
    assert_equal "review_list", data[:count_basis]
    assert_equal data[:review_counts].keys.sort, data[:review_scopes].keys.sort
    assert_equal Finance::ReconciliationReport::LIMIT, data.dig(:review_scopes, :amount_mismatch, :scan_limit)
    assert_equal "statement_interval", data.dig(:review_scopes, :balance, :unit)
    assert_equal (owner.finance_today - 400).iso8601, data.dig(:review_scopes, :duplicate_charges, :date_window, :from)
    discrepancy.update_columns(updated_at: 2.hours.from_now)
    assert_equal 1, tools.call("billie_reconcile", {}).dig(:data, :review_counts, :amount_mismatch)
    assert_empty tools.proposals
  end
end
