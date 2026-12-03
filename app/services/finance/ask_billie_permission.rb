module Finance
  # Ask Billie's account-level permission to read the person's financial records
  # (docs/architecture/ask-billie-global.md#financial-data-permission). Stored on the user row, so it is the
  # same for every signed-in client of one environment (Web, Mac, Windows) and never lives only in a browser.
  #
  #   not_configured  no decision yet: every client shows the one-time prompt; Ask Billie cannot answer yet
  #   allowed         Ask Billie may run the read-only Financial Tools for this person
  #   denied          general questions and product guidance only; no record is read or sent
  #
  # Either decision is also the person's consent to send their Ask Billie questions to BillieWeather AI
  # (Ai::Policy, purpose :ask_billie). Enforcement is on the server: the mode of every answer is chosen here,
  # never from a value the client sends.
  module AskBilliePermission
    STATES = %w[not_configured allowed denied].freeze
    DECISIONS = %w[allowed denied].freeze

    module_function

    # A Demo workspace's synthetic data owner follows its operator's decision (DemoStudio::AiPermission).
    def state(user) = DemoStudio::AiPermission.decider(user).ask_billie_financial_access.presence_in(DECISIONS) || "not_configured"
    def allowed?(user) = state(user) == "allowed"
    def configured?(user) = state(user) != "not_configured"

    # A running conversation can span several requests to a provider. Read the
    # authoritative decision again even when a previous read is query-cached.
    def currently_allowed?(user)
      User.uncached do
        owner = DemoStudio::AiPermission.decider(user)
        User.where(id: owner.id).pick(:ask_billie_financial_access) == "allowed"
      end
    end

    # Records a decision. Revoking takes effect for the next tool call: financial tool calls and provider
    # admissions recheck the stored decision, and general answers never include
    # earlier financial turns from history. Previously processed answers are not erased (the person can clear
    # the history in the panel or delete their data in Privacy & Permissions).
    def update!(user, decision)
      decision = decision.to_s
      raise ArgumentError, "unknown Ask Billie permission" unless DECISIONS.include?(decision)
      user = DemoStudio::AiPermission.decider(user)
      user.with_lock do
        next if user.ask_billie_financial_access == decision
        user.update!(ask_billie_financial_access: decision, ask_billie_financial_access_at: Time.current)
      end
      state(user)
    end

    def as_json(user) = {state: state(user), changed_at: user.ask_billie_financial_access_at&.utc&.iso8601}
  end
end
