require "test_helper"

# Ask Billie's writes go through the trusted Billie Command pipeline (Ai::CommandTools → BillieCommand::Gateway#propose):
# registry-generated tools, validation, the shared handlers, a preview the PERSON confirms with a one-time token, then
# audit and undo. No provider is called here: tools are invoked directly, as the agent loop would.
class AiCommandToolsTest < ActiveSupport::TestCase
  REGRESSION = "招商银行有一个储蓄卡现在余额是338950.46，一个人民币信用卡和一个美元信用卡，有些美元它自动结算成人民币，信用卡里面是共享一个账户，我只能看到每月账单和可用额度，实际欠款不知道咋说，因为每个月有分期付款，总额度是170,000，可用额度是99251.3。"

  setup do
    travel_to Time.zone.local(2026, 12, 2, 10)
    @user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @other = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    @checking = @user.finance_bank_accounts.create!(manual: true, name: "Everyday", account_type: "checking", currency: "USD")
  end

  teardown { travel_back }

  def tools_for(user, skill: nil, read_only: false)
    executor = Finance::SmartCommand::Executor.new(user: user, urls: {pages: Hash.new("/app"), transactions: ->(_) { "/app/transactions" }},
      money: ->(amount) { amount.to_s }, category_label: ->(name) { name })
    Ai::Tools.new(user: user, executor: executor, skill: skill, read_only: read_only)
  end

  def confirm(user, proposal, edits: nil)
    BillieCommand::Gateway.new(user: user, urls: Ai::CommandTools.default_urls).tap { |g| g.confirm(proposal[:execution_id], proposal[:token], edits: edits) }.events.log.last
  end

  test "agent write tools are generated from the Billie Command registry, never from the SmartCommand manifest" do
    names = tools_for(@user).definitions.pluck(:name)
    assert_includes names, "billie_command_budget_create"
    assert_includes names, "billie_command_recurring_pause"
    assert_includes names, "billie_command_transaction_recategorize"
    assert_includes names, "billie_command_text"
    refute names.any? { |n| n.match?(/\Abillie_(transactions_categorize|transactions_exclude|categories_create|accounts_update_balance|accounts_create)\z/) }, names.inspect
    refute_includes names, "billie_command_transaction_delete", "only the writes an agent capability allows"
    refute_includes names, "billie_command_account_create_batch", "batch shapes go through billie_command_text"
    budget = tools_for(@user).definitions.find { |d| d[:name] == "billie_command_budget_create" }
    assert_equal({type: "string", enum: %w[month year]}, budget.dig(:parameters, :properties, "budget_period"))
    assert_equal ["amount"], budget.dig(:parameters, :required)
  end

  test "a budget the agent proposes is a Billie Command preview; only the person's confirmation saves it, and it can be undone" do
    tools = tools_for(@user)
    result = tools.call("billie_command_budget_create", {"amount" => "360", "category" => "Food & dining", "budget_period" => "month"})
    assert_equal "proposed", result[:status], result.inspect
    assert_equal 0, @user.finance_budgets.count
    proposal = tools.proposals.sole
    card = proposal[:preview]["cards"].sole
    assert_equal ["budget", "360.00", "month"], [card["entity"], card["changes"].first["after"], card["period"]]
    done = confirm(@user, proposal)
    assert_equal "command.completed", done[:event]
    assert_equal BigDecimal("360"), @user.finance_budgets.sole.amount
    assert_equal 1, Finance::AuditEvent.where(user: @user, subject_type: "Budget").count
    undo = BillieCommand::Gateway.new(user: @user, urls: Ai::CommandTools.default_urls).tap { |g| g.undo(done.dig(:payload, :undo, :token)) }.events.log.last
    assert_equal "command.undone", undo[:event]
    assert_equal 0, @user.finance_budgets.count
  end

  test "the account description goes through the language engine as one editable batch; the person's selection is what gets saved" do
    tools = tools_for(@user)
    result = tools.call("billie_command_text", {"text" => REGRESSION})
    assert_equal "proposed", result[:status], result.inspect
    proposal = tools.proposals.sole
    assert_equal "text", proposal[:action]
    batch = proposal[:preview]["cards"].sole
    assert_equal "account_batch", batch["type"]
    usd = batch["items"].find { |i| i["entity"] == "payment_instrument" && i.dig("fields", "currency", "value") == "USD" }
    assert_equal "command.completed", confirm(@user, proposal, edits: [{"ref" => usd["ref"], "selected" => false}])[:event]
    assert_equal 1, Finance::PaymentInstrument.where(user_id: @user.id).count, "the deselected USD card was not saved"
    assert_equal 1, Finance::CreditFacilityProfile.where(user_id: @user.id).count
  end

  test "the text tool never calls System 2: what the deterministic layers cannot read is returned for the agent to rephrase" do
    tools = tools_for(@user)
    fake = Object.new
    def fake.interpret(*) = raise("System 2 must not be called from an agent")
    result = tools.call("billie_command_text", {"text" => "嗯嗯嗯随便弄一下吧"})
    assert_includes %w[rejected needs_information], result[:status]
    assert_empty tools.proposals
  end

  test "invalid, unknown and oversized calls are refused without a preview" do
    tools = tools_for(@user)
    assert_equal({error: "invalid_arguments"}, tools.call("billie_command_budget_create", {"amount" => "10", "sql" => "DROP"}))
    assert_equal({error: "invalid_arguments"}, tools.call("billie_command_text", {"text" => "x" * 501}))
    assert_equal({error: "unknown_tool"}, tools.call("billie_command_transaction_delete", {"query" => "x"}))
    refuse = tools.call("billie_command_budget_create", {"amount" => "-5"})
    refute_equal "proposed", refuse[:status]
    assert_empty tools.proposals
  end

  test "read-only conversations and the agent read-only preference offer no write tools" do
    assert tools_for(@user, read_only: true).definitions.none? { |d| d[:name].start_with?("billie_command_") && d[:name] != "billie_command_capabilities" }
    @user.create_ai_preference!(agent_read_only: true)
    assert tools_for(@user).definitions.none? { |d| d[:name].start_with?("billie_command_") && d[:name] != "billie_command_capabilities" }
  end

  test "a preview proposed for one person cannot be confirmed by another, and an expired one cannot be confirmed at all" do
    tools = tools_for(@user)
    tools.call("billie_command_account_rename", {"account" => "Everyday", "name" => "Daily"})
    proposal = tools.proposals.sole
    assert_equal "not_found", confirm(@other, proposal).dig(:params, :code)
    travel 2.hours
    assert_equal "command.failed", confirm(@user, proposal)[:event]
    assert_equal "Everyday", @checking.reload.name
  end
end
