namespace :baie do
  desc "Regenerate config/baie/tool_contracts.json (BAIE per-tool contract inventory) from the command, agent and manifest registries"
  task tool_contracts: :environment do
    Baie::ToolContracts.write!
    puts "wrote #{Baie::ToolContracts::PATH}"
  end
end
