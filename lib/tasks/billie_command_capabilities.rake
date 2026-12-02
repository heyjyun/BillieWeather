namespace :billie_command do
  desc "Regenerate packages/billie-commands/schema/capabilities.json from BillieCommand::Registry"
  task capabilities: :environment do
    BillieCommand::Intelligence::Capabilities.write!
    puts "wrote #{BillieCommand::Intelligence::Capabilities::PATH}"
  end
end
