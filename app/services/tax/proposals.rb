module Tax
  # Profile changes suggested from natural language, AI or financial records wait here until the person
  # confirms them. Applying a proposal records the facts as the person's confirmation (provenance keeps where
  # the suggestion came from); dismissing it records a learning signal. AI output never writes facts directly.
  module Proposals
    module_function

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

    # Applies the accepted keys (default: all) as the person's confirmation; the rest are rejected.
    def apply!(workspace, proposal_id, accepted_keys: nil, now: Time.current)
      proposal = workspace.find("proposals", proposal_id)
      raise ActiveRecord::RecordNotFound unless proposal && proposal["status"] == "pending"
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
      proposal.merge!("status" => "dismissed", "decided_at" => now.utc.iso8601)
      proposal["changes"].each { |change| workspace.learn!("fact_rejected", {"key" => change["key"], "source" => proposal["source"]}, now: now) }
      workspace.audit!("proposal_dismissed", {"proposal" => proposal["id"]}, now: now)
      proposal
    end
  end
end
