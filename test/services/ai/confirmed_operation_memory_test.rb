require "test_helper"

class AiConfirmedOperationMemoryTest < ActiveSupport::TestCase
  setup do
    travel_to Time.zone.local(2026, 12, 1, 15)
    @owner = create(:onboarded_user, usage_region: "US")
    @tools = tools_for(@owner)
  end

  test "confirmed secondary mutation is remembered only by its owner and undo removes the evidence" do
    preview = propose_budget
    assert_nil last_confirmed(@tools, "budget.create")
    completed = confirm(preview)
    assert_equal 1, @owner.finance_budgets.count
    assert_equal Date.current.iso8601, last_confirmed(@tools, "budget.create")
    assert_nil last_confirmed(@tools, "budget.query")
    assert_nil last_confirmed(tools_for(create(:onboarded_user)), "budget.create")

    result = gateway
    result.undo(completed.dig(:payload, :undo, :token))
    assert_equal "command.undone", result.events.log.last[:event]
    assert_nil last_confirmed(@tools, "budget.create")
  end

  test "operation memory survives payload scrubbing but expires ninety days after the actual commit" do
    preview = propose_budget
    confirm(preview)
    execution = BillieCommand::CommandExecution.owned_by(@owner).find(preview[:execution_id])
    committed_on = execution.committed_at.to_date.iso8601
    travel 31.days
    BillieCommand::Observability::Retention.for_user(@owner.id, Time.current)
    assert_empty execution.reload.plan
    assert_empty execution.preview
    assert_nil execution.result
    execution.command_request.touch
    assert_equal committed_on, last_confirmed(@tools, "budget.create")
    travel 60.days
    assert_nil last_confirmed(@tools, "budget.create")
  end

  private

  def propose_budget
    result = gateway
    result.propose([{"intent" => "budget.query", "parameters" => {}},
      {"intent" => "budget.create", "parameters" => {"amount" => "120.00"}}], label: "synthetic budget plan", locale: "en")
    event = result.events.log.last
    assert_equal "command.confirmation_required", event[:event], event.inspect
    event
  end

  def confirm(preview)
    result = gateway
    result.confirm(preview[:execution_id], preview[:payload].fetch("token"))
    event = result.events.log.last
    assert_equal "command.completed", event[:event], event.inspect
    event
  end

  def gateway = BillieCommand::Gateway.new(user: @owner, urls: ->(name, **) { "/#{name}" })

  def tools_for(user)
    executor = Finance::SmartCommand::Executor.new(user: user, urls: {}, money: ->(amount) { amount.to_s }, category_label: ->(name) { name })
    Ai::Tools.new(user: user, executor: executor, read_only: true)
  end

  def last_confirmed(tools, intent)
    tools.call("billie_memory", {"operation" => intent}).fetch(:data).fetch(:last_confirmed_on)
  end
end
