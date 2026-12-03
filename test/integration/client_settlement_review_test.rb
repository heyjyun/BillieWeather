require "test_helper"

class ClientSettlementReviewTest < ActionDispatch::IntegrationTest
  PATH = "/api/client/v1/finance/settlements"

  setup do
    @user = create(:onboarded_user)
    @account = Finance::BankAccount.create!(user: @user, manual: true, name: "Synthetic card", account_type: "credit_card", currency: "USD")
    @first, @second = %w[First Second].map do |name|
      Finance::Transaction.create!(user: @user, bank_account: @account, booked_on: Date.new(2026, 12, 1), description: name, amount: -10,
        source_currency: "EUR", original_amount: -10, original_currency: "EUR", kind: "expense", category: "Shopping", entry_origin: "manual",
        bank_posting_status: "pending", settlement_status: "unsettled")
    end
    @auth = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(@user).first}"}
  end

  def list
    get PATH, headers: @auth, as: :json
    assert_response :success
    response.parsed_body.fetch("entries").index_by { |entry| entry.fetch("id") }
  end

  def write(payload)
    post PATH, params: payload, headers: @auth, as: :json
  end

  test "partial posting, grouped completion and reversal preserve original entries and reject stale retries" do
    entries = list
    partial = {decision: "record", id: @first.id, revision: entries.fetch(@first.id)["revision"], amount: "-4.80", currency: "USD", on: "2026-12-02",
               partial: true, original_portion: "-4.00"}
    write(partial.merge(partial: "true"))
    assert_response :unprocessable_entity
    write(partial.merge(original_portion: "-4.001"))
    assert_response :unprocessable_entity
    write(partial)
    assert_response :success
    assert_equal "partially_settled", @first.reload.settlement_status
    write(partial)
    assert_response :conflict
    io = StringIO.new("Date,Description,Amount\n2026-12-03,Synthetic group evidence,-19.20\n")
    io.define_singleton_method(:original_filename) { "settlement.csv" }
    Finance::StatementImporter.new(user: @user, file: io, currency: "USD", bank_account: @account).call
    entries = list
    bank = entries.fetch(@first.id).fetch("bank_rows").find { |r| BigDecimal(r["amount"]) == BigDecimal("-19.20") }
    parts = [@first, @second].zip(["-7.20", "-12.00"]).map { |entry, amount| {id: entry.id, revision: entries.fetch(entry.id)["revision"], amount: amount} }
    write(decision: "group", parts: parts, currency: "USD", on: "2026-12-03", source: bank.fetch("id"), source_revision: bank.fetch("revision"))
    assert_response :success
    settlement = response.parsed_body.fetch("settlements").first
    assert_equal BigDecimal("-19.20"), BigDecimal(settlement.fetch("amount"))
    assert_equal BigDecimal("-12.00"), @first.reload.settled_amount
    assert_equal "settled", @second.reload.settlement_status
    assert_equal @first.id, @user.finance_transactions.find(bank.fetch("id")).settled_into_id
    write(decision: "reverse", id: settlement.fetch("id"), revision: settlement.fetch("revision"))
    assert_response :success
    assert_equal "partially_settled", @first.reload.settlement_status
    assert_equal BigDecimal("-4.80"), @first.settled_amount
    assert_equal "unsettled", @second.reload.settlement_status
    assert_equal BigDecimal("-10"), @second.original_amount
    assert_nil @user.finance_transactions.find(bank.fetch("id")).settled_into_id
  end

  test "server review requires its owner's session and rejects a group atomically" do
    get PATH
    assert_response :unauthorized
    entries = list
    base = {decision: "group", currency: "USD", on: "2026-12-03"}
    first = {id: @first.id, revision: entries.fetch(@first.id)["revision"], amount: "-5.00"}
    write(base.merge(parts: [first, first]))
    assert_response :unprocessable_entity
    other = create(:onboarded_user)
    @auth = {"Authorization" => "Bearer #{ClientApi::SessionToken.issue(other).first}"}
    write(first.merge(decision: "as_entered"))
    assert_response :not_found
    assert_equal "unsettled", @first.reload.settlement_status
  end

  test "bearer recurring review confirms a partial pair once and unlinks only the reviewed members" do
    path = "/api/client/v1/finance/recurring-matches"
    day = @user.finance_today
    @first.update_columns(booked_on: day, amount: -25, settlement_status: "not_required", bank_posting_status: "posted")
    @second.update_columns(booked_on: day, amount: -35, settlement_status: "not_required", bank_posting_status: "posted")
    rule = Finance::RecurringRule.create!(user: @user, name: "Synthetic bill", frequency: "monthly", interval: 1, start_on: day,
      template: {"kind" => "expense", "amount" => "60.00", "account_id" => @account.id.to_s, "amount_kind" => "fixed", "recording_method" => "smart_match"})
    get path, headers: @auth, as: :json
    assert_response :success
    pair = response.parsed_body.fetch("suggestions").find { |s| s["rule"] == rule.id }
    assert_equal [@first.id, @second.id].sort, [pair.fetch("primary"), *pair.fetch("companions")].sort
    command = pair.slice("rule", "on", "primary", "companions").merge("decision" => "confirm")
    post path, params: command, headers: @auth, as: :json
    assert_response :success
    linked = response.parsed_body.fetch("linked").first
    post path, params: command, headers: @auth, as: :json
    assert_response :success
    assert_equal 2, Finance::RecurringMatchMember.where(user_id: @user.id).count
    undo = linked.slice("rule", "on", "primary", "companions", "revision").merge("decision" => "unlink")
    post path, params: undo.merge("companions" => []), headers: @auth, as: :json
    assert_response :conflict
    post path, params: undo, headers: @auth, as: :json
    assert_response :success
    assert_empty Finance::RecurringMatchMember.where(user_id: @user.id)
  end
end
