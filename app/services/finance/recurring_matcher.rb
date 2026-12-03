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
  #
  # BAIE integration (Final Closure phase, §4): confirmed matches build per-(rule, merchant key)
  # evidence the same way Finance::Knowledge treats merchant classification — a single confirmation
  # proves nothing, a second independent one starts to count, a contradiction (unlinking it) revokes it
  # immediately. This reuses Finance::Knowledge.merchant's own normalization and Finance::AuditEvent's
  # existing immutable history as the evidence ledger (no new table, no new engine), and reports
  # volume through the existing Finance::LearningScope accounting (kinds "user_review"/"correction",
  # already defined for exactly this "a human affirmed/corrected an inference" purpose). It never
  # promotes an ambiguous case on its own: the learned boost only raises a single already-scored
  # candidate's confidence past the floor, never resolves a tie between competing candidates.
  class RecurringMatcher
    MATCH_WINDOW_DAYS = 5
    FIXED_TOLERANCE_PCT = BigDecimal("0.02")
    FIXED_TOLERANCE_FLOOR = BigDecimal("1.00")
    ESTIMATED_RANGE_SLACK = BigDecimal("0.10")
    CONFIDENCE_FLOOR = 0.7
    LEARNED_EVIDENCE_THRESHOLD = 2
    LEARNED_CONFIDENCE_BOOST = 0.2
    LEARNED_CONFIDENCE_CAP = 0.97
    COMBINATION_SIZE = 2
    Evaluation = Struct.new(:outcome, :link_transaction, :candidates, keyword_init: true)
    # combined_amount (a BigDecimal, like #amount): only set alongside partial_with — the combination's
    # total absolute amount, for surfacing "these N transactions together are the match" to the person.
    Candidate = Struct.new(:transaction, :confidence, :partial_with, :combined_amount, keyword_init: true)
    Suggestion = Struct.new(:signature, :dismiss_key, :rule_id, :rule_name, :date, :transaction_id, :transaction_label,
      :transaction_amount, :currency, :confidence, :alternative_count, :partial_with_ids, :combined_amount, keyword_init: true)

    def initialize(user)
      @user = user
    end

    # For Finance::RecurringPoster: :linked (link_transaction is the row to link, do not post),
    # :pending (a real candidate exists but isn't confident/unambiguous enough to link on its own —
    # never post either, so a fallback entry never duplicates a bill someone already has), or :none
    # (no candidate at all — post normally, exactly like auto_record).
    def evaluate(rule, date)
      candidates = candidates_for(rule, date)
      rejected = Finance::AuditEvent.where(user_id: @user.id, subject_type: "RecurringRule", subject_id: rule.id.to_s, action: "update")
        .where("changes_data->'after'->>'rejected_on' = ?", date.iso8601).pluck(:changes_data)
        .map { |data| data.dig("after", "member_ids") }
      candidates.reject! { |item| rejected.include?([item.transaction.id, *item.partial_with].sort) }
      return Evaluation.new(outcome: :none, candidates: []) if candidates.empty?
      candidates = candidates.map { |c| apply_learned_boost(rule, c) }
      best, second = candidates.sort_by { |c| -c.confidence }
      if second.nil? && best.confidence >= CONFIDENCE_FLOOR && Array(best.partial_with).empty?
        Evaluation.new(outcome: :linked, link_transaction: best.transaction, candidates: candidates)
      else
        Evaluation.new(outcome: :pending, candidates: candidates)
      end
    end

    # Links a transaction (already surfaced as a suggestion, or chosen directly) to a rule's occurrence.
    # `source: "user_confirmed"` (the controller's confirm_match action) is the only source that builds
    # learning evidence — RecurringPoster's own automatic links (source "auto") are not a human signal.
    def link!(rule, date, transaction, source: "auto", companions: [])
      rule.with_lock do
        ids = [transaction.id, *companions].sort
        rows = @user.finance_transactions.live.where(id: ids).order(:id).lock.to_a
        primary = rows.find { |row| row.id == transaction.id }
        existing = RecurringMatchMember.where(user_id: @user.id, primary_transaction_id: transaction.id)
        if primary&.recurring_rule_id == rule.id && primary.recurring_on == date
          next existing.order(:transaction_id).pluck(:transaction_id) == ids
        end
        next false unless rows.size == ids.size && rows.none?(&:recurring_rule_id)
        next false if RecurringMatchMember.where(transaction_id: ids).exists?
        next false if @user.finance_transactions.where(recurring_rule_id: rule.id, recurring_on: date).exists?

        primary.update!(recurring_rule_id: rule.id, recurring_on: date)
        rows.each do |row|
          RecurringMatchMember.create!(user_id: @user.id, recurring_rule_id: rule.id,
            primary_transaction_id: primary.id, transaction_id: row.id)
          audit(rule, "update", {"recurring_rule_id" => nil}, {"recurring_rule_id" => rule.id, "recurring_on" => date.iso8601,
            "matched_transaction_id" => row.id, "member_ids" => ids, "merchant_key" => merchant_key_for(row), "source" => source})
        end
        LearningScope.for_user(@user).record!("user_review") if source == "user_confirmed"
        true
      end
    end

    # Recompute the exact same set after locking it. A client cannot silently confirm an alternative
    # with the same primary transaction or reuse one of its payments for a different occurrence.
    def review!(rule, date, primary_id, companions, reject: false)
      return false unless rule.user_id == @user.id && rule.recording_method == "smart_match"
      ids = [primary_id, *companions].sort
      rule.with_lock do
        rows = @user.finance_transactions.live.where(id: ids).order(:id).lock.to_a
        next false unless rows.size == ids.size
        primary = rows.find { |row| row.id == primary_id }
        if primary.recurring_rule_id == rule.id && primary.recurring_on == date
          next !reject && RecurringMatchMember.where(primary_transaction_id: primary_id).order(:transaction_id).pluck(:transaction_id) == ids
        end
        next false unless !rule.paused? && rule.due_dates(@user.finance_today).include?(date)
        candidate = evaluate(rule, date).candidates.find do |item|
          item.transaction.id == primary_id && Array(item.partial_with).sort == companions.sort
        end
        next false unless candidate
        if reject
          audit(rule, "update", {}, {"rejected_on" => date.iso8601, "member_ids" => ids})
          LearningScope.for_user(@user).record!("correction")
          true
        else
          link!(rule, date, primary, source: "user_confirmed", companions: companions)
        end
      end
    end

    def unlink!(transaction, source: "user_correction")
      rule = @user.finance_recurring_rules.find_by(id: transaction.reload.recurring_rule_id)
      return unless rule
      rule.with_lock do
        transaction.reload
        next unless transaction.recurring_rule_id == rule.id
        members = RecurringMatchMember.where(primary_transaction_id: transaction.id)
        ids = members.pluck(:transaction_id).presence || [transaction.id]
        before = {"recurring_rule_id" => rule.id, "recurring_on" => transaction.recurring_on&.iso8601}
        transaction.update!(recurring_rule_id: nil, recurring_on: nil)
        members.delete_all
        @user.finance_transactions.where(id: ids).each do |row|
          audit(rule, "update", before, {"recurring_rule_id" => nil, "recurring_on" => nil,
            "matched_transaction_id" => row.id, "member_ids" => ids, "merchant_key" => merchant_key_for(row), "source" => source})
        end
        LearningScope.for_user(@user).record!("correction") if source == "user_correction"
      end
    end

    # Pending matches across every smart_match rule's unresolved due dates, for the review bar. Nothing
    # here is persisted until the person confirms (links) or dismisses it — same contract as
    # Finance::RecurringDetector's pattern suggestions, reusing the same "recurring:<id>" dismissal
    # namespace Finance::AssistantFeedback already allowlists (SUBJECT regex), distinct from
    # RecurringDetector's own "discover:<id>" keys so the two features' dismissals never collide.
    def suggestions(repair_stale: true)
      state = Finance::Profile.find_by(user_id: @user.id)&.assistant_state || {}
      rules = @user.finance_recurring_rules.where(paused: false).select { |r| r.recording_method == "smart_match" }
      rules.flat_map { |rule| pending_dates(rule, repair_stale: repair_stale).map { |date| suggestion_for(rule, date) } }
        .compact
        .reject { |s| dismissed?(state, s.dismiss_key) }
        .sort_by { |s| -s.confidence }
    end

    private

    # An occurrence is unresolved (worth looking for a match, or re-matching) unless a live transaction
    # of the rule's own kind is already linked to it. A linked transaction that was later refunded,
    # reversed, or deleted elsewhere self-heals here: its stale link is released (as an "auto_reversal",
    # not a learning signal) and the occurrence reopens for a fresh match or a normal post.
    def pending_dates(rule, repair_stale: true)
      rule.due_dates(@user.finance_today).reject { |date| resolved?(rule, date, repair_stale: repair_stale) }
    end

    def resolved?(rule, date, repair_stale:)
      linked = @user.finance_transactions.where(recurring_rule_id: rule.id, recurring_on: date).first
      return false unless linked
      stale = linked.deleted_at || linked.superseded_by_id || linked.settled_into_id || linked.kind != rule.template["kind"]
      unlink!(linked, source: "auto_reversal") if stale && repair_stale
      !stale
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
        confidence: best.confidence, alternative_count: evaluation.candidates.size - 1, partial_with_ids: Array(best.partial_with),
        combined_amount: best.combined_amount && Fx::Registry.fixed(best.combined_amount.to_r, 2))
    end

    def dismissed?(state, dismiss_key)
      entry = state["recurring:#{dismiss_key}"]
      return false unless entry.is_a?(Hash)
      return true if entry["status"] == "dismissed"
      entry["status"] == "deferred" && entry["until"].to_i > Time.current.to_i * 1000
    end

    # expense/income match the rule's own account directly; a transfer matches its FROM leg only (the
    # template's account_id is always the paying side — see BillieCommand::Handlers::RecurringCreate),
    # which is also how this naturally handles cross-currency transfers without any FX conversion here:
    # the FROM leg's amount is always denominated in the FROM account's own currency, exactly like the
    # template's "amount", regardless of what currency the TO leg settles in.
    def candidates_for(rule, date)
      template = rule.template
      kind = template["kind"]
      return [] unless %w[expense income transfer].include?(kind)
      account_id = template["account_id"]
      return [] if account_id.blank?
      pool = @user.finance_transactions.live.where(kind: kind, bank_account_id: account_id, recurring_rule_id: nil)
        .where(booked_on: (date - MATCH_WINDOW_DAYS)..(date + MATCH_WINDOW_DAYS))
      pool = pool.where.not(id: RecurringMatchMember.where(user_id: @user.id).select(:transaction_id))
      rejected = rejected_transaction_ids(rule)
      pool = pool.where.not(id: rejected) if rejected.any?
      pool = pool.to_a
      singles = pool.filter_map { |t| score(template, date, t) }
      singles + combination_candidates(template, date, pool, singles)
    end

    def score(template, date, transaction)
      amount_score = amount_score(template, transaction.amount.abs)
      return nil unless amount_score
      Candidate.new(transaction: transaction, confidence: (amount_score * 0.6 + date_score(date, transaction.booked_on) * 0.4).round(2))
    end

    def date_score(date, booked_on)
      day_gap = (booked_on - date).to_i.abs
      1 - (day_gap.to_f / (MATCH_WINDOW_DAYS + 1))
    end

    # Installment schedules and multiple payments against one obligation: when no single transaction
    # matches the expected amount, look for exactly two unlinked transactions (same account/kind,
    # already in the candidate window) whose sum does. The database's own
    # (recurring_rule_id, recurring_on, bank_account_id) uniqueness means only one row can ever be
    # linked to this occurrence, so the pair is surfaced together (never auto-linked: a sum match always
    # stays pending for a human to confirm) and, once confirmed, the one closer to the due date is the
    # one actually linked — the other stays an ordinary, uncategorized-by-this-rule transaction rather
    # than a duplicate or a lost record. Representing a true many-transactions-to-one-occurrence link
    # would need a schema change (see docs/architecture/recurring-bills-redesign.md); this is the
    # complete capability available without one.
    def combination_candidates(template, date, pool, singles)
      return [] unless singles.empty? && pool.size >= COMBINATION_SIZE
      already = singles.map { |c| c.transaction.id }.to_set
      candidates = []
      pool.combination(COMBINATION_SIZE).each do |group|
        next unless (group.map(&:id).to_set & already).empty?
        sum = group.sum { |t| t.amount.abs }
        amount_score = amount_score(template, sum)
        next unless amount_score
        latest = group.max_by(&:booked_on)
        primary, others = group.partition { |t| t.id == latest.id }
        confidence = (amount_score * 0.6 + date_score(date, latest.booked_on) * 0.4).round(2) * 0.9 # partials score a touch lower than an exact single match
        candidates << Candidate.new(transaction: primary.first, confidence: confidence.round(2), partial_with: others.map(&:id), combined_amount: sum)
      end
      candidates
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

    # S0-style merchant normalization, reused as-is (Finance::Knowledge.merchant) rather than a second,
    # independently-evolving normalizer: the same canonical key the categorization engine already uses
    # for this merchant's name is what links its match history across differently-formatted statement
    # text (a card network's abbreviation one month, a cleaner name the next).
    def merchant_key_for(transaction)
      Knowledge.merchant(transaction.merchant&.name.presence || transaction.description.to_s)
    end

    # A single confirmation is "candidate" evidence (not yet trusted); two or more independent,
    # still-standing confirmations for the same (rule, merchant key) raise a future candidate's
    # confidence — never enough on their own to resolve an ambiguous (multi-candidate) occurrence, only
    # enough to carry an already-plausible lone candidate over the floor. An unlink revokes exactly the
    # evidence it contributed (keyed by that transaction's id), the same "a contradictory edit revokes
    # the previous rule" rule Finance::Knowledge itself follows — other, still-confirmed evidence for the
    # same merchant key stays trusted.
    def apply_learned_boost(rule, candidate)
      key = merchant_key_for(candidate.transaction)
      return candidate unless key && learned_evidence_count(rule, key) >= LEARNED_EVIDENCE_THRESHOLD
      boosted = [candidate.confidence + LEARNED_CONFIDENCE_BOOST, LEARNED_CONFIDENCE_CAP].min
      Candidate.new(transaction: candidate.transaction, confidence: boosted.round(2), partial_with: candidate.partial_with, combined_amount: candidate.combined_amount)
    end

    def learned_evidence_count(rule, merchant_key)
      trusted = {}
      Finance::AuditEvent.where(user_id: @user.id, subject_type: "RecurringRule", subject_id: rule.id.to_s, action: "update")
        .order(:created_at, :id).each do |event|
        after = event.changes_data["after"] || {}
        next unless after["merchant_key"] == merchant_key
        tx_id = after["matched_transaction_id"]
        next unless tx_id
        if after["recurring_rule_id"].nil?
          trusted.delete(tx_id)
        elsif after["source"] == "user_confirmed"
          trusted[tx_id] = true
        end
      end
      trusted.size
    end

    # A transaction the person explicitly said "that wasn't a match" for (unlink!, source
    # "user_correction") never resurfaces as a candidate for that same rule — undoing a match means
    # going back to posting normally, not immediately re-proposing the exact same rejected transaction.
    # (auto_reversal — a stale link self-healing after a refund or deletion elsewhere — carries no such
    # memory: the occurrence is genuinely open again.)
    def rejected_transaction_ids(rule)
      latest = {}
      Finance::AuditEvent.where(user_id: @user.id, subject_type: "RecurringRule", subject_id: rule.id.to_s, action: "update")
        .order(:created_at, :id).each do |event|
        after = event.changes_data["after"] || {}
        tx_id = after["matched_transaction_id"]
        next unless tx_id
        latest[tx_id] = after
      end
      latest.select { |_, after| after["recurring_rule_id"].nil? && after["source"] == "user_correction" }.keys
    end

    def audit(rule, action, before, after)
      Finance::AuditEvent.record!(user: @user, action: action, subject: rule, summary: rule.name, changes: {"before" => before, "after" => after})
    end
  end
end
