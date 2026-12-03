require "test_helper"
require_relative "../../support/billie_method_stub"

# BAIE Phase 13 / deliverable 7: config/baie/tool_contracts.json is generated from the registries that execute the
# tools (Baie::ToolContracts). These tests make stale or invalid registrations detectable: regenerate with
# `bin/rails baie:tool_contracts` after any registry, agent tool, manifest or module catalog change.
class Baie::ToolContractsTest < ActiveSupport::TestCase
  include BillieMethodStub

  def inventory = @inventory ||= Baie::ToolContracts.build.deep_stringify_keys
  def tools = inventory.fetch("tools")
  def by_id = tools.index_by { |tool| tool["id"] }

  test "the checked-in inventory is exactly what the registries generate (run bin/rails baie:tool_contracts)" do
    assert Baie::ToolContracts.fresh?, "config/baie/tool_contracts.json is stale: run bin/rails baie:tool_contracts"
  end

  test "adding, removing or changing a registration changes the generated inventory" do
    baseline = Baie::ToolContracts.json
    commands = BillieCommand::Registry::COMMANDS
    first = commands.first
    changed = first.with(params: first.params + [BillieCommand::Registry::Param.new(name: "x_new", type: "text", max: 5)])
    {"added" => commands + [first.with(id: "x.synthetic")], "removed" => commands.drop(1), "changed" => [changed] + commands.drop(1)}.each do |label, replacement|
      with_commands(replacement) { refute_equal baseline, Baie::ToolContracts.json, "a #{label} registration must make the inventory stale" }
    end
    reads = Ai::FinancialReads::TOOLS.merge("billie_synthetic_read" => ["x", :audit])
    assert_raises(KeyError, "a new agent read without a declared contract fails generation") { with_const(Ai::FinancialReads, :TOOLS, reads) { Baie::ToolContracts.build } }
  end

  test "every contract has a known surface, effect, module, input schema and authorization" do
    assert_operator tools.size, :>=, 100
    tools.each do |tool|
      assert_includes Baie::ToolContracts::SURFACES.keys, tool["surface"], tool["id"]
      assert_includes Baie::ToolContracts::EFFECTS, tool["effect"], tool["id"]
      assert_equal "object", tool.dig("input_schema", "type"), tool["id"]
      assert_equal false, tool.dig("input_schema", "additionalProperties"), tool["id"]
      assert (tool["input_schema"]["required"] - tool["input_schema"]["properties"].keys).empty?, "#{tool["id"]} requires an undeclared field"
      %w[owner_scope authorization confirmation idempotency undo evidence output_shape decimal_units].each { |key| assert tool[key].present?, "#{tool["id"]} lacks #{key}" }
      assert File.exist?(Rails.root.join(tool["evidence"].split(" ").first)), "#{tool["id"]} evidence path is missing: #{tool["evidence"]}"
      next if tool["effect"] == "navigate" || tool["name"] == Ai::CommandTools::TEXT_TOOL
      assert tool["modules"].any?, "#{tool["id"]} belongs to no module"
    end
  end

  test "registry commands name catalog modules, so none is silently unavailable" do
    catalog = Finance::ModuleCatalog::SCHEMA.fetch("modules").map { |m| m["id"] }
    BillieCommand::Registry::COMMANDS.each do |command|
      next if command.module_id.nil?
      assert_includes catalog, command.module_id, "#{command.id}: module #{command.module_id} is not in module-catalog.json, so Registry.available_for drops it"
    end
  end

  test "side-effect classes agree with confirmation: only mutations need the person, reads never do" do
    tools.each do |tool|
      case tool["effect"]
      when "read", "calc", "simulate", "navigate"
        assert_equal "none", tool["confirmation"], "#{tool["id"]} is #{tool["effect"]} but asks for confirmation"
      when "mutate"
        assert_includes %w[confirm explicit], tool["confirmation"], "#{tool["id"]} mutates without confirmation"
        assert_includes %w[reversible none], tool["undo"]
      when "propose"
        assert_match(/\Aperson/, tool["confirmation"], tool["id"])
      end
    end
    assert_equal "explicit", by_id.fetch("command:transaction.delete")["confirmation"]
    assert_equal "simulate", by_id.fetch("command:financing.simulate")["effect"]
  end

  test "every agent write proposes exactly one registered, confirmable mutation" do
    tools.select { |tool| tool["surface"] == "agent_write" && tool["name"] != Ai::CommandTools::TEXT_TOOL }.each do |tool|
      target = by_id.fetch(tool["maps_to"]) { flunk "#{tool["id"]} maps to nothing (#{tool["maps_to"]})" }
      assert_equal "mutate", target["effect"], tool["id"]
      assert_equal target["input_schema"]["properties"].keys, tool["input_schema"]["properties"].keys, "#{tool["id"]} parameters differ from #{target["id"]}"
      assert_equal target["input_schema"]["required"], tool["input_schema"]["required"]
    end
  end

  test "every advertised agent capability maps to a tool, and every unmapped tool id is a documented exemption" do
    inventory.fetch("capabilities").each do |capability|
      mapped = capability["tools"].reject { |row| row["maps_to"].empty? }
      assert mapped.any?, "capability #{capability["id"]} is advertised but maps to nothing"
      capability["tools"].flat_map { |row| row["maps_to"] }.each { |id| assert by_id.key?(id), "#{capability["id"]} maps to unknown #{id}" }
      capability["unmapped"].each do |tool|
        assert Baie::ToolContracts::UNMAPPED_CAPABILITY_TOOLS.key?(tool), "capability #{capability["id"]} advertises #{tool}, which maps to nothing and is not a documented exemption"
      end
    end
    unmapped = inventory.fetch("capabilities").flat_map { |capability| capability["unmapped"] }
    (Baie::ToolContracts::UNMAPPED_CAPABILITY_TOOLS.keys - unmapped).each { |stale| flunk "stale exemption: #{stale} is mapped now; remove it from UNMAPPED_CAPABILITY_TOOLS" }
    Ai::Skills::CAPABILITIES.each_value { |capability| assert Ai::Tools::CAPABILITIES.key?(capability), "skill capability #{capability} is not advertised" }
  end

  test "every catalog module has a tool or a documented exemption, and no exemption hides a covered module" do
    inventory.fetch("modules").each do |entry|
      if entry["tool_count"].zero?
        assert entry["exemption"].present?, "module #{entry["id"]} has no tool and no documented exemption (Baie::ToolContracts::MODULE_EXEMPTIONS)"
      else
        assert_nil entry["exemption"], entry["id"]
        refute Baie::ToolContracts::MODULE_EXEMPTIONS.key?(entry["id"]), "stale exemption: module #{entry["id"]} has tools now"
      end
    end
  end

  test "semantic declarations only name real registrations" do
    reads = tools.select { |tool| tool["surface"] == "agent_read" }.map { |tool| tool["name"] }.sort
    assert_equal reads, Baie::ToolContracts::READS.keys.sort, "READS must declare exactly the agent reads"
    Baie::ToolContracts::EFFECT_OVERRIDES.each_key { |id| assert by_id.key?(id), "EFFECT_OVERRIDES names unknown #{id}" }
    catalog = Finance::ModuleCatalog::SCHEMA.fetch("modules").map { |m| m["id"] } + %w[receivables financial_data_hub import receipts]
    Baie::ToolContracts::READS.each { |name, semantics| (semantics[:modules] - catalog).each { |mod| flunk "#{name} names unknown module #{mod}" } }
  end

  test "declared agent read outputs match what each read returns for a synthetic owner" do
    travel_to Time.zone.local(2026, 12, 2, 10) do
      user = create(:onboarded_user)
      Finance::Profile.create!(user: user, currency: "USD")
      reads = Ai::FinancialReads.new(user)
      arguments = {"billie_fx_rate" => {"from" => "USD", "to" => "EUR"}, "billie_fx_convert" => {"from" => "USD", "to" => "EUR", "amount" => "1"},
                   "billie_tax_records" => {"start_date" => "2026-01-01", "end_date" => "2026-12-01"},
                   "billie_project_report" => {"start_date" => "2026-01-01", "end_date" => "2026-12-01"}}
      checked = 0
      Baie::ToolContracts::READS.each do |name, semantics|
        next unless semantics[:output]
        result = if name == Ai::Tools::SUMMARY_TOOL
          {data: Finance::InsightChat.aggregate_for(user)}
        else
          next if name == Ai::FinancialReads::RECEIVABLES_TOOL && !Ai::FinancialReads.receivables_available?
          reads.call(name, arguments.fetch(name, {}))
        end
        data = result.fetch(:data) { flunk "#{name} returned #{result.inspect}" }
        undeclared = data.keys.map(&:to_s) - semantics[:output]
        assert_empty undeclared, "#{name} returns keys its contract does not declare"
        checked += 1
      end
      assert_operator checked, :>=, 14
    end
  end

  private

  def with_commands(commands, &)
    with_const(BillieCommand::Registry, :COMMANDS, commands, &)
  end

  def with_const(owner, name, value)
    original = owner.const_get(name)
    owner.send(:remove_const, name)
    owner.const_set(name, value)
    yield
  ensure
    owner.send(:remove_const, name)
    owner.const_set(name, original)
  end
end
