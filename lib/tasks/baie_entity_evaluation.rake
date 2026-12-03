namespace :baie do
  desc "Run the separate synthetic financial entity evaluator without provider calls or financial writes"
  task evaluate_entities: :environment do
    report = BillieCommand::Evals::EntityRunner.run
    puts JSON.generate(report)
    abort "Entity regression detected" unless report[:failures].empty?
  end
end

namespace :baie do
  desc "Report combined candidate entity coverage without running financial operations"
  task entity_inventory: :environment do
    roots = [BillieCommand::Evals::EntityRunner::ROOT, BillieCommand::Evals::DomainEntityRunner::ROOT,
      BillieCommand::Evals::TransactionEntityRunner::ROOT, BillieCommand::Evals::BudgetEntityRunner::ROOT,
      BillieCommand::Evals::TagEntityRunner::ROOT, BillieCommand::Evals::ReceivableEntityRunner::ROOT]
    records = roots.flat_map do |root|
      root.join("candidate.jsonl").each_line.map { |line| JSON.parse(line) }
    end
    cases = BillieCommand::Evals::EntityCorpus.validate!(records, expected_split: "candidate")
    inventory = cases.map do |entry|
      entry.to_h.stringify_keys.slice(*BillieCommand::Evals::EntityCoverage::REQUIRED)
        .merge("expected_status" => entry.expect.status)
    end
    puts JSON.pretty_generate(BillieCommand::Evals::EntityCoverage.summarize(inventory))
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
