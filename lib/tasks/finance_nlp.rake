# Financial NLP engine (Finance::Nlp, docs/architecture/nlp-v2/): read-only reports.
namespace :finance do
  namespace :nlp do
    # What applying the engine to one person's stored Uncategorized rows would change. Reads only; prints counts,
    # never a description or an amount. The apply step is separate and needs an owner instruction
    # (docs/architecture/nlp-v2/ADR-005-rollout.md):  Finance::Categorizer.recategorize_uncategorized!(user:, nlp: true)
    desc "Preview what the NLP engine would file among a person's Uncategorized transactions (read-only)"
    task :preview, [:user_id] => :environment do |_task, args|
      user = User.find(args.fetch(:user_id))
      report = Finance::Nlp::BackfillPreview.new(user: user).call
      puts JSON.pretty_generate(report)
    end

    desc "Check the lexicon files (schema/nlp) for conflicts"
    task validate: :environment do
      problems = Finance::Nlp::Lexicon.validate
      puts problems.empty? ? "lexicon #{Finance::Nlp::Lexicon::VERSION}: consistent" : problems.join("\n")
      abort if problems.any?
    end
  end
end
