require "bigdecimal"
require "digest"

module Finance
  # Reconciliation for recording_method "smart_match" (Recurring & Bills §13): before posting a new
  # transaction for a due occurrence, look for a real transaction the person already has (a statement
  # import, a manual entry, a receipt scan, an account sync) that is plausibly that same bill, and link
  # it instead of creating a duplicate. "auto_record" never calls this — it keeps posting unconditionally.
  #
  # No migration: a match is just Finance::Transaction#recurring_rule_id/#recurring_on set on an
  # existing row (the same two columns Finance::RecurringPoster / recurring.confirm already use), so
  # linking is reversible by nulling them back out, and order-independent — whichever of "the due-date
  # pass runs" or "the statement import lands" happens second simply finds the other's row already
  # committed.
  class RecurringMatcher
    MATCH_WINDOW_DAYS = 5
    FIXED_TOLERANCE_PCT = BigDecimal("0.02")
    FIXED_TOLERANCE_FLOOR = BigDecimal("1.00")
    ESTIMATED_RANGE_SLACK = BigDecimal("0.10")
    CONFIDENCE_FLOOR = 0.7
    Evaluation = Struct.new(:outcome, :link_transaction, :candidates, keyword_init: true)
    Candidate = Struct.new(:transaction, :confidence, keyword_init: true)
    Suggestion = Struct.new(:signature, :dismiss_key, :rule_id, :rule_name, :date, :transaction_id, :transaction_label,
      :transaction_amount, :currency, :confidence, :alternative_count, keyword_init: true)

    def initialize(user)
      @user = user
    end

    # For Finance::RecurringPoster: :linked (link_transaction is the row to link, do not post),
    # :pending (a real candidate exists but isn't confident/unambiguous enough to link on its own —
    # never post either, so a fallback entry never duplicates a bill someone already has), or :none
    # (no candidate at all — post normally, exactly like auto_record).
    def evaluate(rule, date)
      candidates = candidates_for(rule, date)
      return Evaluation.new(outcome: :none, candidates: []) if candidates.empty?
      best, second = candidates.sort_by { |c| -c.confidence }
      if second.nil? && best.confidence >= CONFIDENCE_FLOOR
        Evaluation.new(outcome: :linked, link_transaction: best.transaction, candidates: candidates)
      else
        Evaluation.new(outcome: :pending, candidates: candidates)
      end
    end

    # Links a transaction (already surfaced as a suggestion, or chosen directly) to a rule's occurrence.
    def link!(rule, date, transaction)
      before = {"recurring_rule_id" => transaction.recurring_rule_id, "recurring_on" => transaction.recurring_on&.iso8601}
      transaction.update!(recurring_rule_id: rule.id, recurring_on: date)
      audit(rule, "update", before, {"recurring_rule_id" => rule.id, "recurring_on" => date.iso8601, "matched_transaction_id" => transaction.id})
    end

    def unlink!(transaction)
      rule = RecurringRule.find_by(id: transaction.recurring_rule_id)
      before = {"recurring_rule_id" => transaction.recurring_rule_id, "recurring_on" => transaction.recurring_on&.iso8601}
      transaction.update!(recurring_rule_id: nil, recurring_on: nil)
      audit(rule, "update", before, {"recurring_rule_id" => nil, "recurring_on" => nil}) if rule
    end

    # Pending matches across every smart_match rule's unresolved due dates, for the review bar. Nothing
    # here is persisted until the person confirms (links) or dismisses it — same contract as
    # Finance::RecurringDetector's pattern suggestions, reusing the same "recurring:<id>" dismissal
    # namespace Finance::AssistantFeedback already allowlists (SUBJECT regex), distinct from
    # RecurringDetector's own "discover:<id>" keys so the two features' dismissals never collide.
    def suggestions
      state = Finance::Profile.find_by(user_id: @user.id)&.assistant_state || {}
      rules = @user.finance_recurring_rules.where(paused: false).select { |r| r.recording_method == "smart_match" }
      rules.flat_map { |rule| pending_dates(rule).map { |date| suggestion_for(rule, date) } }
        .compact
        .reject { |s| dismissed?(state, s.dismiss_key) }
        .sort_by { |s| -s.confidence }
    end

    private

    def pending_dates(rule)
      rule.due_dates(@user.finance_today).reject { |date| @user.finance_transactions.where(recurring_rule_id: rule.id, recurring_on: date).exists? }
    end

    def suggestion_for(rule, date)
      evaluation = evaluate(rule, date)
      return nil unless evaluation.outcome == :pending
      best = evaluation.candidates.max_by(&:confidence)
      t = best.transaction
      signature = Digest::SHA256.hexdigest("#{@user.id}|#{rule.id}|#{date.iso8601}")[0, 24]
      Suggestion.new(signature: signature, dismiss_key: signature.to_i(16) % (10**15) + 1, rule_id: rule.id, rule_name: rule.name,
        date: date.iso8601, transaction_id: t.id, transaction_label: t.merchant&.name.presence || t.description.to_s.first(60),
        transaction_amount: Fx::Registry.fixed(t.amount.abs.to_r, 2), currency: t.bank_account.currency,
        confidence: best.confidence, alternative_count: evaluation.candidates.size - 1)
    end

    def dismissed?(state, dismiss_key)
      entry = state["recurring:#{dismiss_key}"]
      return false unless entry.is_a?(Hash)
      return true if entry["status"] == "dismissed"
      entry["status"] == "deferred" && entry["until"].to_i > Time.current.to_i * 1000
    end

    def candidates_for(rule, date)
      template = rule.template
      kind = template["kind"]
      return [] unless %w[expense income].include?(kind) # transfers are excluded: see docs/architecture/recurring-bills-redesign.md
      account_id = template["account_id"]
      return [] if account_id.blank?
      pool = @user.finance_transactions.live.where(kind: kind, bank_account_id: account_id, recurring_rule_id: nil)
        .where(booked_on: (date - MATCH_WINDOW_DAYS)..(date + MATCH_WINDOW_DAYS))
      pool.filter_map { |t| score(template, date, t) }
    end

    def score(template, date, transaction)
      amount_score = amount_score(template, transaction.amount.abs)
      return nil unless amount_score
      day_gap = (transaction.booked_on - date).to_i.abs
      date_score = 1 - (day_gap.to_f / (MATCH_WINDOW_DAYS + 1))
      Candidate.new(transaction: transaction, confidence: (amount_score * 0.6 + date_score * 0.4).round(2))
    end

    # Fixed amounts match within a tight tolerance (scored by closeness); variable/estimated amounts
    # match anywhere inside the template's estimated range (a little slack past the edges) at a flat,
    # slightly discounted score, since the exact figure is expected to vary; unknown amounts never gate
    # on amount at all (there is nothing to compare against).
    def amount_score(template, actual)
      kind = template["amount_kind"].presence || "fixed"
      case kind
      when "unknown"
        0.8
      when "variable", "estimated"
        min = bigdecimal(template["estimated_min"])
        max = bigdecimal(template["estimated_max"])
        return fixed_amount_score(template, actual) unless min && max && min <= max
        slack = (max - min) * ESTIMATED_RANGE_SLACK
        actual.between?(min - slack, max + slack) ? 0.75 : nil
      else
        fixed_amount_score(template, actual)
      end
    end

    def fixed_amount_score(template, actual)
      expected = bigdecimal(template["amount"])
      return nil unless expected
      tolerance = [expected * FIXED_TOLERANCE_PCT, FIXED_TOLERANCE_FLOOR].max
      diff = (actual - expected).abs
      return nil if diff > tolerance
      1 - (diff / tolerance * 0.3)
    end

    def bigdecimal(value)
      return nil if value.blank?
      parsed = BigDecimal(value.to_s, exception: false)
      parsed&.finite? ? parsed : nil
    end

    def audit(rule, action, before, after)
      Finance::AuditEvent.record!(user: @user, action: action, subject: rule, summary: rule.name, changes: {"before" => before, "after" => after})
    end
  end
end
