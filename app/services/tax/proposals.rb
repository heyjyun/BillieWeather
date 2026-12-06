module Tax
  # Changes suggested by Billie (natural language, optional AI, financial records) wait here until the person
  # reviews, edits and confirms them. Three actions:
  #
  #   profile.update      facts for the Tax Profile ("changes": [{key, value, scope, consequential, evidence}])
  #   transaction.review  tax treatment of ledger transactions ("items": [{transaction_id, tax_class}])
  #   scenario.create     a planning scenario ("scenario": {type, amount, name})
  #
  # Applying records profile facts as the person's confirmation (provenance keeps where the suggestion came from),
  # confirms mappings through Tax::TransactionMapping and saves scenarios like the Planning page; edits made in the
  # preview are re-validated here. Dismissing records a learning signal. AI output never writes anything directly.
  # A proposal without "action" is a profile.update (format of the first release).
  module Proposals
    ACTIONS = %w[profile.update transaction.review scenario.create].freeze
    MAX_REVIEW_ITEMS = 25

    module_function

    def action(proposal) = proposal["action"].presence || "profile.update"

    # items: [{"transaction_id" => Integer, "tax_class" => String}] for the person's own live transactions.
    def create_review!(workspace, subject_id:, tax_year:, items:, source:, summary: nil, now: Time.current)
      valid = Array(items).first(MAX_REVIEW_ITEMS).filter_map do |item|
        next unless TransactionMapping::CLASSES.key?(item["tax_class"].to_s) && item["transaction_id"].to_i.positive?
        {"transaction_id" => item["transaction_id"].to_i, "tax_class" => item["tax_class"].to_s}
      end
      return nil if valid.empty?
      store_proposal!(workspace, {"action" => "transaction.review", "subject_id" => subject_id, "tax_year" => tax_year, "source" => source.to_s,
        "summary" => summary.to_s.first(300).presence, "items" => valid}, now: now, keys: valid.map { |item| item["transaction_id"].to_s })
    end

    def create_scenario!(workspace, subject_id:, tax_year:, scenario:, source:, summary: nil, now: Time.current)
      clean = clean_scenario(scenario) or return nil
      store_proposal!(workspace, {"action" => "scenario.create", "subject_id" => subject_id, "tax_year" => tax_year, "source" => source.to_s,
        "summary" => summary.to_s.first(300).presence, "scenario" => clean}, now: now, keys: [clean["type"]])
    end

    # A valid scenario hash (type, amount as a decimal string, optional name) or nil.
    def clean_scenario(scenario)
      type = scenario["type"].to_s
      amount = Money.parse(scenario["amount"])
      return nil unless Planning::SCENARIO_TYPES.key?(type) && amount&.positive?
      {"type" => type, "amount" => Money.to_s(amount), "name" => scenario["name"].to_s.strip.first(80).presence}.compact
    end

    def add_scenario!(workspace, subject_id:, tax_year:, scenario:, now: Time.current)
      clean = clean_scenario(scenario) or raise ArgumentError, "invalid scenario"
      raise ArgumentError, "too many scenarios" if workspace.scenarios.length >= 30
      row = {"id" => Workspace.new_id, "subject_id" => subject_id, "tax_year" => tax_year, "created_at" => now.utc.iso8601}.merge(clean)
      workspace.scenarios << row
      workspace.audit!("scenario_added", {"type" => row["type"]}, now: now)
      row
    end

    def store_proposal!(workspace, attributes, now:, keys:)
      proposal = {"id" => Workspace.new_id, "status" => "pending", "created_at" => now.utc.iso8601}.merge(attributes.compact)
      workspace.proposals << proposal
      workspace.trim!("proposals")
      workspace.audit!("proposal_created", {"proposal" => proposal["id"], "action" => proposal["action"], "source" => proposal["source"], "keys" => keys}, now: now)
      proposal
    end

    # changes: [{"key", "value", "tax_year" ("all" for year-independent), "evidence"}] already validated by
    # the interpreter. Invalid changes are dropped here too (defense in depth). Returns the proposal or nil.
    def create!(workspace, subject_id:, tax_year:, changes:, source:, summary: nil, now: Time.current)
      valid = Array(changes).filter_map do |change|
        definition = Knowledge.fact(change["key"]) or next
        value = Profile.coerce(definition, change["value"])
        {"key" => definition["key"], "value" => value, "scope" => (change["scope"] == "all") ? "all" : "year",
         "consequential" => definition["consequential"], "evidence" => change["evidence"].to_s.first(160).presence}.compact
      rescue Profile::InvalidValue
        nil
      end
      return nil if valid.empty?
      proposal = {"id" => Workspace.new_id, "subject_id" => subject_id, "tax_year" => tax_year, "source" => source.to_s,
                  "summary" => summary.to_s.first(300).presence, "changes" => valid, "status" => "pending", "created_at" => now.utc.iso8601}.compact
      workspace.proposals << proposal
      workspace.trim!("proposals")
      workspace.audit!("proposal_created", {"proposal" => proposal["id"], "source" => source.to_s, "keys" => valid.map { |change| change["key"] }}, now: now)
      proposal
    end

    def pending(workspace, subject_id) = workspace.proposals.select { |row| row["status"] == "pending" && row["subject_id"] == subject_id }

    # Confirms a proposal of any action. edits: {ref => {"value" => ..., "selected" => true/false}} from the preview
    # (ref = fact key, transaction id, or scenario field); values are re-validated. `user` is required for
    # transaction.review (transactions are looked up among that person's live records only).
    def confirm!(workspace, proposal_id, edits: {}, user: nil, now: Time.current)
      proposal = workspace.find("proposals", proposal_id)
      raise ActiveRecord::RecordNotFound unless proposal && proposal["status"] == "pending"
      edits = (edits || {}).to_h.transform_keys(&:to_s)
      selected = ->(ref) { edits.dig(ref, "selected").nil? || ActiveModel::Type::Boolean.new.cast(edits.dig(ref, "selected")) }
      case action(proposal)
      when "profile.update"
        proposal["changes"].each do |change|
          next unless edits.dig(change["key"]).is_a?(Hash) && edits[change["key"]].key?("value")
          change["value"] = Profile.coerce(Knowledge.fact(change["key"]), edits[change["key"]]["value"])
          change["edited"] = true
        end
        apply!(workspace, proposal_id, accepted_keys: proposal["changes"].map { |change| change["key"] }.select(&selected), now: now)
      when "transaction.review"
        raise ArgumentError, "user required" unless user
        chosen = proposal["items"].select { |item| selected.call(item["transaction_id"].to_s) }
        entries = user.finance_transactions.live.where(id: chosen.map { |item| item["transaction_id"] }).index_by(&:id)
        chosen.each do |item|
          entry = entries[item["transaction_id"]] or next
          tax_class = edits.dig(item["transaction_id"].to_s, "value").presence || item["tax_class"]
          raise Profile::InvalidValue, "unknown tax class" unless TransactionMapping::CLASSES.key?(tax_class.to_s)
          item["tax_class"] = tax_class.to_s
          TransactionMapping.confirm!(workspace, entry, tax_class: tax_class.to_s, subject_id: proposal["subject_id"], tax_year: entry.booked_on.year, now: now)
        end
        finish!(workspace, proposal, chosen.map { |item| item["transaction_id"].to_s }, now)
      when "scenario.create"
        scenario = proposal["scenario"].merge(%w[type amount name].to_h { |field| [field, edits.dig(field, "value")] }.compact)
        raise Profile::InvalidValue, "invalid scenario" unless clean_scenario(scenario)
        proposal["scenario"] = clean_scenario(scenario)
        add_scenario!(workspace, subject_id: proposal["subject_id"], tax_year: proposal["tax_year"], scenario: proposal["scenario"], now: now)
        finish!(workspace, proposal, [proposal["scenario"]["type"]], now)
      end
    end

    def finish!(workspace, proposal, accepted, now)
      proposal.merge!("status" => "applied", "decided_at" => now.utc.iso8601, "accepted" => accepted)
      workspace.audit!("proposal_applied", {"proposal" => proposal["id"], "action" => action(proposal), "keys" => accepted}, now: now)
      proposal
    end

    # profile.update: applies the accepted keys (default: all) as the person's confirmation; the rest are rejected.
    def apply!(workspace, proposal_id, accepted_keys: nil, now: Time.current)
      proposal = workspace.find("proposals", proposal_id)
      raise ActiveRecord::RecordNotFound unless proposal && proposal["status"] == "pending"
      raise ArgumentError, "not a profile proposal" unless action(proposal) == "profile.update"
      accepted = accepted_keys ? Array(accepted_keys).map(&:to_s) : proposal["changes"].map { |change| change["key"] }
      profile = Profile.new(workspace, subject_id: proposal["subject_id"], tax_year: proposal["tax_year"])
      proposal["changes"].each do |change|
        if accepted.include?(change["key"])
          profile.set!(change["key"], change["value"], source: "user_confirmation", ref: "proposal:#{proposal["id"]}",
            note: "suggested by #{proposal["source"]}", year_scope: (change["scope"] == "all") ? :all : :year, now: now)
          workspace.learn!("fact_confirmed", {"key" => change["key"], "source" => proposal["source"]}, now: now)
        else
          workspace.learn!("fact_rejected", {"key" => change["key"], "source" => proposal["source"]}, now: now)
        end
      end
      proposal.merge!("status" => "applied", "decided_at" => now.utc.iso8601, "accepted" => accepted)
      workspace.audit!("proposal_applied", {"proposal" => proposal["id"], "keys" => accepted}, now: now)
      proposal
    end

    def dismiss!(workspace, proposal_id, now: Time.current)
      proposal = workspace.find("proposals", proposal_id)
      raise ActiveRecord::RecordNotFound unless proposal && proposal["status"] == "pending"
      proposal["status"] = "dismissed"
      proposal["decided_at"] = now.utc.iso8601
      Array(proposal["changes"]).each { |change| workspace.learn!("fact_rejected", {"key" => change["key"], "source" => proposal["source"]}, now: now) }
      workspace.audit!("proposal_dismissed", {"proposal" => proposal["id"]}, now: now)
      proposal
    end
  end
end
