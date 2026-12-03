module Finance
  # Shared by Finance::InsightCardsController and ClientApi::V1::InsightCardsController. Bridges a real
  # integration gap between two parallel AI Insight 2.0 workstreams: the frontend card UI
  # (docs/architecture/ai-insight-2-contract.md) expects one title/description/explanation/
  # recommended_action per card, but Finance::InsightGenerator (unchanged, out of scope for this pass
  # — see the commit that added Finance::Insight's card columns) still produces one whole document per
  # row: {summary, observations: [{title,body}], actions: [{title,body}], tax_preparation, limitations}.
  # This presents real generated content through the card shape instead of exposing nothing (frontend
  # fields would otherwise be undefined) or fabricating data the generator never produced. Once/if the
  # generator is changed to emit one row per individual recommendation, this adapter becomes unnecessary
  # (insight.evidence/impact would carry real structured data directly, which this already prefers
  # whenever present).
  module InsightCardPresentation
    module_function

    def card_json(insight, feedback:)
      {
        id: insight.id.to_s, kind: insight.kind, category: insight.category, priority: insight.priority,
        title: title_for(insight), description: description_for(insight), explanation: explanation_for(insight),
        evidence: evidence_for(insight), impact: insight.impact, recommended_action: recommended_action_for(insight),
        context: {}, data_freshness: insight.data_freshness, generated_at: insight.generated_at,
        generation_meta: insight.generation_meta, confidence: insight.confidence_meaningful? ? insight.confidence : nil,
        action_state: insight.action_state, outcome_state: insight.outcome_state, feedback: feedback
      }
    end

    def title_for(insight)
      content(insight)["summary"].presence&.truncate(120) ||
        first_item(insight, "actions")&.[]("title") ||
        first_item(insight, "observations")&.[]("title") ||
        "Insight"
    end

    def description_for(insight) = content(insight)["summary"].presence || first_item(insight, "observations")&.[]("body") || ""

    def explanation_for(insight)
      Array(content(insight)["observations"]).filter_map { |item| item["body"] }.presence&.join(" ") || description_for(insight)
    end

    # Prefers the real structured `evidence` column once something populates it; falls back to the
    # generator's observations for every insight generated before that happens (today, that's all of
    # them — Finance::InsightGenerator doesn't write `evidence` yet).
    def evidence_for(insight)
      return insight.evidence if insight.evidence.present?
      Array(content(insight)["observations"]).filter_map { |item| {"label" => item["title"], "value" => item["body"]} if item["title"] }
    end

    def recommended_action_for(insight)
      if (suggestion = content(insight)["categorization_suggestion"]).is_a?(Hash)
        return categorization_action(suggestion)
      end
      item = first_item(insight, "actions")
      return nil unless item
      {type: "generated_suggestion", label: item["title"], detail: item["body"], requires_confirmation: true}
    end

    # The one deterministic, non-AI insight type with a real executable action (AI Insight 2.0 Phase
    # 2, Workstream 2): `steps` is a BillieCommand registry plan — `transaction.recategorize` — the
    # person's own confirmation still gates execution (BillieCommand::Gateway never auto-executes a
    # mutation). Every other insight's recommended_action has no `steps` and stays advisory-only.
    def categorization_action(suggestion)
      match_key = suggestion["match_key"]
      category = suggestion["category"]
      {
        type: "categorize_merchant", label: "Categorize \"#{match_key}\" as #{category}",
        detail: "Billie noticed transactions from \"#{match_key}\" and suggests the #{category} category.",
        requires_confirmation: true,
        steps: [{"intent" => "transaction.recategorize", "parameters" => {"query" => match_key, "category" => category}}]
      }
    end

    def content(insight) = insight.content.is_a?(Hash) ? insight.content : {}
    def first_item(insight, key) = Array(content(insight)[key]).first
  end
end
