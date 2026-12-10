module Finance
  # Creates the entries of recurring rules (周期记账) that are due, once per rule and date: the
  # (recurring_rule_id, recurring_on, account) unique index makes posting idempotent even if it runs twice.
  #
  # Occurrence identity (docs/architecture/transaction-lifecycle.md §6): an occurrence is handled as soon as any
  # stored entry carries (rule, date), live or in the trash, exactly what the unique index sees. An occurrence the
  # person moved to the trash is never posted again on the rule's own initiative; an explicit confirmation of that
  # date (`only_on`) restores the trashed entry instead of failing against the index.
  class RecurringPoster
    def self.call(user:, today: Date.current, rules: nil, only_on: nil)
      new(user, today).call(rules, only_on: only_on)
    end

    def initialize(user, today)
      @user = user
      @today = today
    end

    # Returns {posted:, failed: [[rule_name, codes]]}. `only_on` posts exactly that one date for the
    # given rule(s) regardless of recording_method (an explicit "confirm receipt"/"mark as paid" for
    # one occurrence, still checking for a matching imported payment); without
    # it, rules whose recording_method is confirm_before_recording or forecast_only are never posted on
    # the person's own initiative (post_due, or auto_post on page open).
    #
    # "smart_match" (RecurringMatcher#evaluate) first looks for a real transaction (a statement import,
    # manual entry, receipt scan, account sync) the person already has for that date before posting a
    # new one: a confident, unambiguous match is linked instead of duplicated; a merely plausible-but-
    # ambiguous one is left pending (never posted, never guessed — surfaced on the page for the person
    # to resolve) rather than risking a second entry alongside a bill they already recorded themselves;
    # only when there is no real candidate at all does it post exactly like "auto_record" always does.
    def call(rules = nil, only_on: nil)
      posted = 0
      failed = []
      (rules || RecurringRule.where(user_id: @user.id, paused: false)).each do |rule|
        next if only_on.nil? && rule.never_auto_post?
        dates = rule.due_dates(@today)
        dates = dates.select { |date| date == only_on } if only_on
        stored = Transaction.where(user_id: @user.id, recurring_rule_id: rule.id, recurring_on: dates)
        # Both live and trashed occurrences stop automatic posting. Confirmation can
        # restore a trashed occurrence, so it reads the rows for that single date.
        handled = only_on ? [] : stored.distinct.pluck(:recurring_on)
        pending = false
        dates.each do |date|
          next if handled.include?(date)
          if only_on
            entries = stored.order(:id).to_a
            next if entries.any? { |entry| entry.deleted_at.nil? }
            if entries.any?
              entries.each { |entry| ledger.restore(entry) if entry.reload.deleted_at }
              posted += 1
              next
            end
          end
          if rule.recording_method == "smart_match"
            evaluation = matcher.evaluate(rule, date)
            case evaluation.outcome
            when :linked
              if matcher.link!(rule, date, evaluation.link_transaction)
                posted += 1
              elsif !Transaction.live.exists?(user_id: @user.id, recurring_rule_id: rule.id, recurring_on: date)
                # Another rule consumed the candidate between evaluation and reservation.
                pending = true
                break
              end
              next
            when :pending
              pending = true
              break
            end
          end
          if loans.loan_rule?(rule)
            # A loan repayment occurrence is allocated (principal / interest / fees / escrow) by the Financing Engine,
            # never posted as one full-principal transfer; unknown interest refuses it (Financing::LoanPayments).
            loans.post_occurrence!(rule, date, actor: only_on ? "user" : "recurring")
          else
            ledger.create(rule.template.symbolize_keys.merge(booked_on: date.iso8601), actor: "recurring", origin: "recurring", recurring: [rule, date])
          end
          posted += 1
        rescue Ledger::Invalid => error
          failed << [rule.name, error.codes]
          break
        rescue ActiveRecord::RecordNotUnique
          next
        end
        failed << [rule.name, ["match_review_required"]] if only_on && pending
        last = dates.last || (rule.next_on && rule.next_on - 1)
        rule.update_columns(next_on: Domain.next_occurrence(rule.start_on, last, rule.frequency, rule.interval), updated_at: Time.current) if last && !pending && failed.none? { |name, _| name == rule.name }
      end
      {posted: posted, failed: failed}
    end

    private

    def ledger
      @ledger ||= Ledger.new(@user)
    end

    def matcher
      @matcher ||= RecurringMatcher.new(@user)
    end

    def loans
      @loans ||= Financing::LoanPayments.new(@user, today: @today)
    end
  end
end
