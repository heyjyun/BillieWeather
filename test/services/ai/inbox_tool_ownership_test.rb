require "test_helper"

class AiInboxToolOwnershipTest < ActiveSupport::TestCase
  test "registered inbox read counts only the caller's active drafts and receipts needing a decision" do
    owner = create(:onboarded_user)
    other = create(:onboarded_user)
    tools = inbox_tools(owner)
    other_tools = inbox_tools(other)
    assert_includes tools.definitions.pluck(:name), "billie_inbox"

    create_draft(other, "other", 20.minutes.from_now)
    create_receipt(other, "needs_review")
    assert_equal({statement_drafts: 0, receipts: 0}, inbox(tools))

    create_draft(owner, "review", 20.minutes.from_now)
    create_draft(owner, "short-lived", 5.minutes.from_now)
    original = create_receipt(owner, "needs_review")
    create_receipt(owner, "possible_duplicate", duplicate_of: original)
    create_receipt(owner, "dismissed")

    assert_equal({statement_drafts: 2, receipts: 2}, inbox(tools))
    travel 10.minutes do
      assert_equal({statement_drafts: 1, receipts: 2}, inbox(tools))
      assert_equal({statement_drafts: 1, receipts: 1}, inbox(other_tools))
    end
    assert_empty tools.proposals
  end

  test "statement assignment count is an optional owner-scoped read on the existing inbox capability" do
    owner, other = %w[owner other].map { |label| create(:onboarded_user, email: "#{label}-#{SecureRandom.uuid}@example.com") }
    account = owner.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", currency: "USD", account_type: "checking")
    create_statement(owner, account: account)
    create_statement(other)
    tools = inbox_tools(owner)
    schema = tools.definitions.find { |tool| tool[:name] == "billie_inbox" }.fetch(:parameters).deep_stringify_keys
    assert_equal "boolean", schema.dig("properties", "include_statement_assignments", "type")
    refute_includes Array(schema["required"]), "include_statement_assignments"
    assert_equal false, schema.fetch("additionalProperties")
    option = {"include_statement_assignments" => true}
    assert_equal 0, tools.call("billie_inbox", option).dig(:data, :unassigned_statements)

    create_statement(owner)
    create_draft(owner, "pending", 5.minutes.from_now)
    default = {statement_drafts: 1, receipts: 0}
    ActiveRecord::Base.while_preventing_writes do
      assert_equal default, inbox(tools)
      assert_equal default, tools.call("billie_inbox", {"include_statement_assignments" => false}).fetch(:data)
      assert_equal default.merge(unassigned_statements: 1), tools.call("billie_inbox", option).fetch(:data)
      [nil, "true", 1].each do |invalid|
        assert_equal "invalid_arguments", tools.call("billie_inbox", {"include_statement_assignments" => invalid})[:error]
      end
      assert_equal "invalid_arguments", tools.call("billie_inbox", option.merge("unknown" => true))[:error]
    end
    restricted = inbox_tools(owner, skill: "billie-tax")
    refute_includes restricted.definitions.pluck(:name), "billie_inbox"
    assert_equal "unknown_tool", restricted.call("billie_inbox", option)[:error]
    assert_empty tools.proposals
  end

  private

  def create_statement(owner, account: nil)
    owner.finance_statements.create!(bank_account: account, filename: "fixture.csv", currency: "USD", sha256: SecureRandom.hex(32), transaction_count: 1)
  end

  def inbox_tools(user, skill: nil)
    executor = Finance::SmartCommand::Executor.new(user: user, urls: {}, money: ->(amount) { amount.to_s },
      category_label: ->(name) { name })
    Ai::Tools.new(user: user, executor: executor, read_only: true, skill: skill)
  end

  def inbox(tools) = tools.call("billie_inbox", {}).fetch(:data)

  def create_draft(user, label, expires)
    user.finance_statement_drafts.create!(filename: "#{label}.pdf", sha256: Digest::SHA256.hexdigest(label), currency: "USD",
      rows: [{"description" => label, "booked_on" => Date.current.iso8601, "amount" => "-2.00"}], expires_at: expires)
  end

  def create_receipt(user, status, duplicate_of: nil)
    Finance::Receipt.create!(user: user, source: "manual", status: status, duplicate_of: duplicate_of, merchant_name: "Synthetic shop", total: "2.00", currency: "USD")
  end
end
