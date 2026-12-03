namespace :baie do
  desc "Run the separate synthetic financial entity evaluator without provider calls or financial writes"
  task evaluate_entities: :environment do
    report = BillieCommand::Evals::EntityRunner.run
    puts JSON.generate(report)
    abort "Entity regression detected" unless report[:failures].empty?
  end
end
