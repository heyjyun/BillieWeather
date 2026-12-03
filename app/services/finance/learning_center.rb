module Finance
  # Read model for the user-facing Learning Center (AI Insight 2.0 §7): "what has Billie learned about
  # me, and what is it still deciding". Reuses the existing per-user knowledge pipeline
  # (Finance::Knowledge / Finance::KnowledgeRevision) instead of a new table — see
  # docs/architecture/learning-cycle.md for the underlying classification-precedence and lifecycle rules
  # this surfaces. Confirmed and pending are kept in disjoint buckets on purpose: the owner's instruction
  # is explicit that a pending candidate must never be presented as confirmed knowledge.
  #
  # Scope note: this only covers the BAIE merchant-categorization knowledge pipeline and the
  # insight-rating signal. "Financial goals" and "financial constraints" the owner's spec also asks the
  # Learning Center to show live in the Budget Engine (finance_budgets/goals, a separate in-flight
  # workstream) and Finance::Profile respectively — this service does not duplicate them; the
  # controller composing the full Learning Center view should read those directly.
  #
  # BillieCommand's own learning pipeline (app/services/billie_command/learning/*) is deliberately
  # excluded: its rules are administrator-promoted and platform-wide (every user's command parsing),
  # not personal knowledge an individual user reviews or corrects, so it has no place in a per-user
  # Learning Center.
  module LearningCenter
    module_function

    # {confirmed_knowledge:, pending_candidates:, standing_observations:, learning_history:,
    #  insight_feedback_summary:}
    def overview(user, history_limit: 50)
      tree = CategoryTree.new(user)
      nodes = Knowledge.visible_nodes(tree)
      heads = Knowledge.heads(user).to_a

      merchant_heads = heads.select(&:category_id)
      pattern_heads = heads.reject(&:category_id)

      {
        confirmed_knowledge: merchant_heads.select { |row| row.state == "active" }.filter_map { |row| present_merchant(row, nodes) },
        pending_candidates: merchant_heads.select { |row| %w[candidate shadow].include?(row.state) }.filter_map { |row| present_merchant(row, nodes) },
        standing_observations: pattern_heads.select { |row| row.state == "active" }.map { |row| present_pattern(row) },
        learning_history: Knowledge.history(user).order(version: :desc).limit(history_limit).map { |row| present_history(row, nodes) },
        insight_feedback_summary: insight_feedback_summary(user)
      }
    end

    def present_merchant(row, nodes)
      node = nodes[row.category_id]
      return nil unless node
      {
        match_key: row.match_key,
        category: node.name,
        state: row.state,
        evidence_count: row.evidence.size,
        source: row.source,
        version: row.version,
        since: row.created_at,
        expires_at: row.expires_at,
        provenance: provenance_text(row)
      }
    end

    def present_pattern(row)
      {match_key: row.match_key, label: InsightPatterns.label(row.match_key), state: row.state,
        evidence_months: row.evidence, since: row.created_at, expires_at: row.expires_at}
    end

    def present_history(row, nodes)
      {version: row.version, match_key: row.match_key, category: nodes[row.category_id]&.name,
        state: row.state, source: row.source, occurred_at: row.created_at}
    end

    def provenance_text(row)
      # The terminal active/shadow row's `source` is always "evaluation" (FinanceKnowledgeJob re-checks
      # evidence asynchronously) regardless of how the underlying corrections were made, so provenance
      # reads off the evidence itself rather than that transition's own source.
      return "Restored from an earlier version you approved." if row.source == "rollback"
      count = row.evidence.size
      "Learned from #{count} transaction#{"s" unless count == 1} you categorized yourself."
    end

    # Aggregate only (no per-insight breakdown here — Finance::Insight's category/priority columns are
    # part of AI Insight 2.0's own migration and not guaranteed to be live yet). The per-insight detail
    # belongs on the insight list itself; this is just "how is Billie doing overall" for the Learning
    # Center's own summary tile.
    def insight_feedback_summary(user)
      profile = Profile.find_by(user: user)
      return {helpful: 0, not_helpful: 0} unless profile
      ratings = profile.assistant_state.select { |key, _| key.start_with?("insight_rating:") }.values
      {helpful: ratings.count { |v| v["rating"] == "helpful" }, not_helpful: ratings.count { |v| v["rating"] == "not_helpful" }}
    end

    # Learning Center "Reject" on a pending candidate.
    def reject_candidate(user, match_key) = Knowledge.reject_candidate(user, match_key)

    # Learning Center "Confirm" deliberately does not exist as an early-activation action: a candidate
    # only becomes confirmed knowledge after 3 independent pieces of the person's own evidence
    # (Knowledge.usable?), by design, so a single UI click can't do what a single rating must not do
    # either (owner's instruction: no single signal creates a permanent rule). "Confirm" in the UI
    # should read as acknowledgement/dismissal of the candidate's presentation, not as forcing activation.
  end
end
