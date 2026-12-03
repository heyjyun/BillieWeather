namespace :baie do
  desc "Evaluate the configured command model on synthetic held-out cases. Dry run by default."
  task evaluate_model: :environment do
    cases = BillieCommand::Evals::Corpus.load(split: "heldout")
    limit = Integer(ENV.fetch("BAIE_EVAL_CASES", "10"))
    abort "Choose 1..#{cases.size} cases" unless (1..cases.size).cover?(limit)
    # Fixed, reproducible sample across the held-out set. No customer account directory is fetched.
    sample = cases.shuffle(random: Random.new(20261203)).first(limit)
    manifest = {corpus: BillieCommand::Evals::Corpus::CURRENT, split: "heldout", case_ids: sample.map(&:id)}
    unless ENV["BAIE_EVAL_LIVE"] == "1"
      puts JSON.generate(mode: "dry_run", **manifest)
      next
    end
    abort "Live evaluation requires Development" unless Ai::LayerConfig.environment == "development"
    limit_micros = Integer(ENV.fetch("BAIE_EVAL_MAX_MICROS"), 10)
    budget = BillieCommand::Evals::ModelBudget.new(limit_micros: limit_micros)
    user = User.find(Integer(ENV.fetch("BAIE_EVAL_USER_ID")))
    puts JSON.generate(mode: "live", limit_micros: limit_micros, **manifest)
    completed = 0
    sample.each do |item|
      start_index = budget.event_ids.size
      ctx = BillieCommand::Evals::FixtureContext.context(locale: item.locale)
      ctx = ctx.with(accounts: ctx.account_refs.map { |ref, account|
        {ref: ref, name: account.name, type: account.account_type, currency: account.currency}
      })
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      begin
        result = Ai::Current.set(evaluation_budget: budget) do
          BillieCommand::SystemTwo::Interpreter.new(user: user, context: ctx).interpret(item.text, cache: false)
        end
        intents = Array(result.plan["steps"]).pluck("intent")
        puts JSON.generate(case_id: item.id, kind: result.plan["kind"], intents: intents, expected_intent: item.expected_intent,
          expected_status: item.expected_status, intent_match: (intents.first == item.expected_intent if item.expected_intent),
          model: result.model, cached: result.cached, repaired: result.repaired, **budget.summary(user, start_index),
          input_tokens: result.input_tokens, output_tokens: result.output_tokens,
          elapsed_ms: ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000).round)
        completed += 1
      rescue StandardError => error
        code = error.is_a?(Ai::Error) ? error.code : :evaluation_failed
        usage = budget.summary(user, start_index)
        puts JSON.generate(case_id: item.id, error: code, cached: (false if usage[:provider_attempts].to_i.positive?), **usage,
          elapsed_ms: ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000).round)
        break unless code == :invalid_result
      end
    end
    puts JSON.generate(expected_cases: sample.size, completed: completed, reserved_micros: budget.reserved_micros,
      overage_micros: budget.overage_micros, limit_micros: budget.limit_micros, **budget.summary(user, 0))
    abort "Evaluation incomplete" unless completed == sample.size
  end
end

namespace :baie do
  desc "Compare two saved BAIE model evaluation JSONL reports locally"
  task compare_models: :environment do
    reports = %w[BAIE_EVAL_BASELINE BAIE_EVAL_CANDIDATE].map do |key|
      rows = File.open(ENV.fetch(key)) do |input|
        abort "Evaluation report exceeds 8 MiB" if input.stat.size > 8.megabytes
        input.each_line.filter_map { |line| JSON.parse(line) unless line.strip.empty? }
      end
      header = rows.shift
      abort "Expected a live evaluation manifest" unless header.is_a?(Hash) && header["mode"] == "live" && header["case_ids"].is_a?(Array)
      [header, rows.select { |row| row.key?("case_id") }]
    end
    baseline, candidate = reports
    fields = %w[corpus split case_ids]
    abort "Mismatched evaluation samples" unless baseline.first.values_at(*fields) == candidate.first.values_at(*fields)
    puts JSON.pretty_generate(BillieCommand::Evals::ModelComparison.compare(case_ids: baseline.first.fetch("case_ids"),
      baseline: baseline.last, candidate: candidate.last))
  end
end
