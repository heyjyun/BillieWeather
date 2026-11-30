namespace :finance do
  desc "Resume pending evaluations and expire personal knowledge in bounded batches"
  task knowledge_maintenance: :environment do
    User.where("finance_knowledge_version > 0").find_each(batch_size: 50) do |user|
      user.with_lock { Finance::Knowledge.maintain(user, limit: 100) }
    end
  end

  desc "Export evaluated synthetic classifications and timing as JSON to stdout"
  task knowledge_research: :environment do
    # Only the curated source fixture is accepted. No model, tenant, database URL,
    # input path, record identifier, or user content can be selected for export.
    file = Rails.root.join("packages/finance-core/fixtures/expected/categorize.json")
    fixture = File.binread(file)
    engine = Finance::Categorizer.new(user: nil)
    timings = []
    cases = JSON.parse(fixture).map.with_index do |sample, index|
      description = sample.fetch("description")
      amount = BigDecimal(sample.fetch("amount"))
      start = Process.clock_gettime(Process::CLOCK_MONOTONIC, :nanosecond)
      key = engine.category_key(description, amount)
      category = Finance::DefaultCategories.entry(key)&.name || Finance::Category::UNCATEGORIZED
      timings << Process.clock_gettime(Process::CLOCK_MONOTONIC, :nanosecond) - start
      {case_id: index + 1, expected: sample.fetch("category"), observed: category}
    end
    abstentions = cases.count { |c| c[:observed] == Finance::Category::UNCATEGORIZED }
    mismatches = cases.count { |c| c[:observed] != c[:expected] }
    improvements = [
      {signal: "Unclassified transactions", count: abstentions, tier: "S0", capability: "merchant classification",
       module: "Finance::Categorizer", suggested_evaluation: "Add independently labeled ambiguous and unfamiliar merchants before extending a matcher."},
      {signal: "Fixture classification regressions", count: mismatches, tier: "S0", capability: "category selection",
       module: "Finance::Categorizer", suggested_evaluation: "Reproduce the mismatched case IDs in both Rails and finance-core."}
    ]
    timings.sort!
    puts JSON.pretty_generate(dataset: "synthetic-categorize-v1", digest: Digest::SHA256.hexdigest(fixture),
      engine: Finance::Knowledge::ENGINE_VERSION, sample_size: cases.size, matches: cases.count { |c| c[:observed] == c[:expected] },
      classified: cases.count { |c| c[:observed] != Finance::Category::UNCATEGORIZED },
      keyword_latency_ns: [50, 95, 99].to_h { |p| ["p#{p}", timings[(p * timings.size / 100.0).ceil - 1]] }, improvements: improvements, external_calls: 0, evidence_source: "synthetic fixture only", cases: cases)
  end
end
