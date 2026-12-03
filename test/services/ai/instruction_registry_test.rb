require "test_helper"

class Ai::InstructionRegistryTest < ActiveSupport::TestCase
  test "actual command and conversation entry points consume the active reviewed revisions" do
    assert_same Ai::InstructionRegistry.active("financial_agent").text, Ai::Agent::INSTRUCTIONS
    assert_same Ai::InstructionRegistry.active("general_answer").text, Finance::AskBillieGlobal::GENERAL_INSTRUCTIONS
    assert_equal Ai::InstructionRegistry.active("command_plan").version, BillieCommand::SystemTwo::PromptCompiler::VERSION
    assert_includes BillieCommand::SystemTwo::PromptCompiler::CORE, BillieCommand::Registry::PERIODS.join(", ")
    assert_raises(KeyError) { Ai::InstructionRegistry.active("../../user_input") }
  end

  test "altered content cannot load as a reviewed revision" do
    Dir.mktmpdir do |dir|
      root = Pathname(dir)
      FileUtils.cp_r(Rails.root.join("config/baie_instructions/."), root)
      root.join("financial_agent", "2026-12-03.1.txt").write("unreviewed")
      assert_raises(ArgumentError) { Ai::InstructionRegistry.load(root) }
    end
  end
end
