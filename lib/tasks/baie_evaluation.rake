namespace :baie do
  desc "Evaluate the configured command model on synthetic held-out cases. Dry run by default."
  task evaluate_model: :environment do
    cases = BillieCommand::Evals::Corpus.load(split: "heldout")
    limit = Integer(ENV.fetch("BAIE_EVAL_CASES", "10"))
    abort "Choose 1..#{cases.size} cases" unless (1..cases.size).cover?(limit)
    # Fixed, reproducible sample across the held-out set. No customer account directory is fetched.
    sample = cases.shuffle(random: Random.new(20261203)).first(limit)
    unless ENV["BAIE_EVAL_LIVE"] == "1"
      puts JSON.generate(mode: "dry_run", corpus: BillieCommand::Evals::Corpus::CURRENT, case_ids: sample.map(&:id))
      next
    end
    abort "Live evaluation requires Development" unless Ai::LayerConfig.environment == "development"
    user = User.find(Integer(ENV.fetch("BAIE_EVAL_USER_ID")))
    sample.each do |item|
      ctx = BillieCommand::Evals::FixtureContext.context(locale: item.locale)
      ctx = ctx.with(accounts: ctx.account_refs.map { |ref, account|
        {ref: ref, name: account.name, type: account.account_type, currency: account.currency}
      })
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      begin
        result = BillieCommand::SystemTwo::Interpreter.new(user: user, context: ctx).interpret(item.text)
        intents = Array(result.plan["steps"]).pluck("intent")
        puts JSON.generate(case_id: item.id, kind: result.plan["kind"], intents: intents, expected_intent: item.expected_intent,
          expected_status: item.expected_status, intent_match: (intents.first == item.expected_intent if item.expected_intent),
          model: result.model, cached: result.cached, repaired: result.repaired, usage_events: result.usage_event_ids.size,
          input_tokens: result.input_tokens, output_tokens: result.output_tokens, cost_micros: result.cost_micros, cost_kind: result.cost_kind,
          elapsed_ms: ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000).round)
      rescue Ai::Error => error
        puts JSON.generate(case_id: item.id, error: error.code)
        break unless error.code == :invalid_result
      end
    end
  end
end
