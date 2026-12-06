namespace :baie do
  desc "Run the separate synthetic financial entity evaluator without provider calls or financial writes"
  task evaluate_entities: :environment do
    report = BillieCommand::Evals::EntityRunner.run
    descriptions = BillieCommand::Evals::InstitutionEntityRunner.run
    puts JSON.generate(report)
    puts JSON.generate(descriptions)
    abort "Entity regression detected" unless report[:failures].empty? && (descriptions[:failures] - BillieCommand::Evals::InstitutionEntityRunner::KNOWN_OPEN).empty?
  end
end

namespace :baie do
  desc "Report combined candidate entity coverage without running financial operations"
  task entity_inventory: :environment do
    puts JSON.pretty_generate(BillieCommand::Evals::EntityCoverage.candidate_inventory)
  end
end

namespace :baie do
  desc "Check first-turn account mentions on the separate offline candidate corpus"
  task evaluate_account_mentions: :environment do
    report = BillieCommand::Evals::AccountMentionRunner.run
    puts JSON.generate(report)
    abort "First-turn account regression detected" unless report[:failures].empty?
  end
end

namespace :baie do
  desc "Print aggregate local acceptance evidence without storing held-out cases or promoting a release"
  task acceptance_report: :environment do
    puts JSON.pretty_generate(BillieCommand::Evals::AcceptanceReport.run)
  end

  desc "Check all Phase 20 gates offline; exit nonzero when evidence is missing or a target is unmet"
  task check_acceptance: :environment do
    report = BillieCommand::Evals::AcceptanceReport.run
    puts JSON.pretty_generate(report)
    abort "Phase 20 gates remain open" if report[:blocking_gates].any?
  end
end
