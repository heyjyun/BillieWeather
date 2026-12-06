module Finance
  # Turns a pending Finance::Knowledge merchant candidate (the same data
  # Finance::LearningCenter.overview's pending_candidates already reads) into a structured,
  # individually actionable Finance::Insight card with a real, executable recommended_action — the
  # one safe, deterministic (never AI-generated) actionable insight type AI Insight 2.0 Phase 2 ships.
  # See docs/architecture/ai-insight-2-phase2-contract.md, Workstream 2.
  #
  # Deliberately conservative: only "candidate"/"shadow" rows with a suggested category become a card;
  # this never promotes anything to active knowledge on its own (that stays Finance::Knowledge's own
  # 3-independent-evidence threshold, untouched here), and it never recreates a card for a merchant
  # that already has one, dismissed or not — "Dismiss" means stop showing this, not try again later.
  module CategorizationInsights
    module_function

    CATEGORY = "data_quality"

    def sync!(user)
      tree = CategoryTree.new(user)
      nodes = Knowledge.visible_nodes(tree)
      candidates = Knowledge.heads(user).select { |row| row.category_id.present? && %w[candidate shadow].include?(row.state) }
      return if candidates.empty?
      # Every match key that already has a card, in one query (was one EXISTS per candidate, on every
      # GET /app/insights/cards).
      existing = existing_match_keys(user)
      candidates.each do |row|
        node = nodes[row.category_id]
        next unless node
        next if existing.include?(row.match_key)
        create_insight!(user, row, node)
        existing << row.match_key
      end
    end

    def existing_match_keys(user)
      Insight.where(user: user, category: CATEGORY)
        .pluck(Arel.sql("content -> 'categorization_suggestion' ->> 'match_key'")).compact.to_set
    end

    def existing_insight?(user, match_key)
      Insight.where(user: user, category: CATEGORY)
        .where("content -> 'categorization_suggestion' ->> 'match_key' = ?", match_key)
        .exists?
    end

    def create_insight!(user, row, node)
      Insight.create!(
        user: user, source: "rules", kind: "general", category: CATEGORY, priority: "low", generated_at: Time.current,
        content: {
          "summary" => "Transactions from \"#{row.match_key}\" look like #{node.name}.",
          "categorization_suggestion" => {"match_key" => row.match_key, "category" => node.name, "evidence_count" => row.evidence.size}
        }
      )
    end
  end
end
