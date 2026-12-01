namespace :billie do
  namespace :command do
    desc "Billie Command retention: erase expired input text, scrub 30-day-old plans, delete 180-day-old request metadata"
    task retention: :environment do
      result = BillieCommand::Observability::Retention.call
      puts JSON.generate(result)
      # A partial run exits non-zero so the scheduled job retries; the rerun finishes the remaining people.
      exit(1) if result[:status].in?(%w[partial failed])
    end

    desc "Print the Billie Command Registry (protocol billie-command/1.0) as JSON"
    task registry: :environment do
      puts JSON.pretty_generate(BillieCommand::Registry.manifest)
    end

    desc "Evaluate System 1 on the eval corpus (SPLIT=heldout|candidate|train|all, SUBJECT=system1:active|system1:seed, STORE=1); exits 1 when the regression gate fails"
    task eval: :environment do
      split = ENV.fetch("SPLIT", "heldout")
      subject = ENV.fetch("SUBJECT", "system1:seed")
      result = BillieCommand::Evals::Runner.new(subject: subject).run(split: split, store: ENV["STORE"] == "1")
      puts JSON.pretty_generate({subject: result.subject, corpus: result.corpus_version, split: result.split, metrics: result.metrics,
        by_family: result.by_family.transform_values { |m| m.slice("cases", "status_accuracy", "intent_precision", "false_mutations") },
        by_locale: result.by_locale.transform_values { |m| m.slice("cases", "status_accuracy", "intent_precision", "false_mutations") },
        failures: result.failures.map { |f| f.slice("id", "family", "text") }})
      violations = result.gate_violations(BillieCommand::Evals::Gate::FLOORS)
      if violations.any?
        warn "Regression gate FAILED: #{violations.join("; ")}"
        exit(1)
      end
      puts "Regression gate passed."
    end

    desc "Run one bounded pass of the learning pipeline (discovery, candidates, evaluation, shadow promotion, rule health)"
    task learn: :environment do
      puts JSON.generate(BillieCommand::LearningJob.perform_now(limit: Integer(ENV.fetch("LIMIT", "10"))))
    end

    desc "Seed the global learning pool with the corpus TRAIN split (synthetic, developer-authored examples)"
    task seed_samples: :environment do
      puts "#{BillieCommand::Learning::SampleCollector.seed_synthetic!} synthetic samples added"
    end

    desc "Sync the version-controlled seed rules into billie_command_rules (idempotent)"
    task sync_rules: :environment do
      puts "#{BillieCommand::Learning::RuleRegistry.sync_seed!} rule versions created"
    end
  end
end
