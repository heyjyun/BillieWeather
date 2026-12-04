module Finance
  # AI Insight 2.0 (spec §7): one genuinely personalized "suggested next step" question for Ask
  # Billie's input placeholder on the AI Insight page. Deterministic, not an independent AI call —
  # the same convention as Finance::AskBilliePageContext and Finance::NextStepFacts, reusing the exact
  # Finance::Snapshot the AI Insight page already loads (no extra query cost on Web). Never fabricates
  # a finding: every branch only fires when the underlying count/amount in the snapshot is genuinely
  # present, and a brand-new account with no transactions gets no suggestion at all.
  class InsightSuggestion
    TTL = 6.hours

    def self.for(user, snapshot: nil)
      new(user, snapshot: snapshot).text
    end

    def initialize(user, snapshot: nil)
      @user = user
      @snapshot = snapshot || Snapshot.new(user: user).to_h
    end

    def text
      signal = compute_signal
      return nil unless signal
      cached = Rails.cache.read(cache_key)
      return cached[:text] if cached.is_a?(Hash) && cached[:signal] == signal[:signal]
      rendered = I18n.with_locale(@user.locale.presence || I18n.default_locale) do
        I18n.t("billie.ask_billie_global.next_step.#{signal[:key]}", **signal[:params])
      end
      Rails.cache.write(cache_key, {signal: signal[:signal], text: rendered}, expires_in: TTL)
      rendered
    end

    private

    # Priority order: an actionable data-quality gap first (something to do right now), then a real
    # cash-flow warning, then the month's largest real expense category (the single most likely thing
    # a person would want explained), then a generic-but-still-honest getting-started nudge. Each
    # `return` only fires on a real, present signal from `@snapshot` — nothing here is guessed.
    def compute_signal
      return nil if @snapshot[:transaction_count].to_i.zero?

      uncategorized = @snapshot[:uncategorized_count].to_i
      return {key: "uncategorized_transactions", signal: "uncategorized:#{uncategorized}", params: {count: uncategorized}} if uncategorized >= 3

      net = @snapshot[:net]
      return {key: "spending_exceeds_income", signal: "net:negative", params: {}} if net&.negative?

      top_category = Array(@snapshot[:categories]).first
      if top_category && top_category[:amount].to_d.positive?
        return {key: "top_category", signal: "category:#{top_category[:name]}:#{top_category[:amount].to_i}", params: {category: top_category[:name]}}
      end

      {key: "getting_started", signal: "getting_started", params: {}}
    end

    def cache_key = "finance:insight_suggestion:#{@user.id}"
  end
end
