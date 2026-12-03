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

  private

  def inbox_tools(user)
    executor = Finance::SmartCommand::Executor.new(user: user, urls: {}, money: ->(amount) { amount.to_s },
      category_label: ->(name) { name })
    Ai::Tools.new(user: user, executor: executor, read_only: true)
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
