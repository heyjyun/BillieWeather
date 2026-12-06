require "bigdecimal"

module Finance
  # Financial feedback loops (BAIE phase 15): one owner's predictions paired with the outcome a person or the
  # ledger later confirmed. Read-only and owner-scoped; it returns counts only, never descriptions or amounts.
  #
  #   classification  AI predictions: Finance::ClassificationOutcome labels (explicit review of the applied prediction).
  #                   System 0 / rule predictions: the owner's audited review of that entry (a changed category is a
  #                   correction; locking the predicted category unchanged is a confirmation). First review only.
  #   recurring       each scheduled date after the rule existed vs a real ledger entry linked to it. Entries the
  #                   schedule posted itself are predictions, never their own ground truth, and are counted apart.
  #   extraction      reviewed statement rows: extracted values vs the values the person imported
  #                   (learning events recorded by Finance::DraftImport).
  #
  # Deleted entries withdraw their pairs. Forecast and receivable loops belong to their modules' own evaluations.
  module FeedbackLoops
    PREDICTED_SOURCES = %w[auto rule region file].freeze
    GRACE_DAYS = RecurringMatcher::MATCH_WINDOW_DAYS
    MAX_RULES = 500

    module_function

    def report(user, today: user.finance_today)
      {classification: classification(user), recurring: recurring(user, today), extraction: extraction(user)}
    end

    def classification(user)
      live = Transaction.live.where(user_id: user.id)
      ai = ClassificationOutcome.where(user_id: user.id, entry_id: live.select(:id)).where.not(reviewed_at: nil)
      by_source = {"ai" => {pairs: ai.count, correct: ai.where(correct: true).count}}
      reviewed = {}
      AuditEvent.where(user_id: user.id, subject_type: "Transaction", action: "update", actor: "user")
        .order(:id).pluck(:subject_id, :changes_data).each do |subject_id, data|
        next if reviewed.key?(subject_id)
        before, after = data.values_at("before", "after").map { |h| h.is_a?(Hash) ? h : {} }
        if before.key?("category") && PREDICTED_SOURCES.include?(before["category_source"])
          reviewed[subject_id] = [before["category_source"], false]
        elsif !before.key?("category") && Array(after["user_locked_fields"]).include?("category") &&
            !Array(before["user_locked_fields"]).include?("category")
          reviewed[subject_id] = [nil, true]
        end
      end
      sources = live.where(id: reviewed.keys.map(&:to_i)).pluck(:id, :category_source).to_h
      reviewed.each do |subject_id, (source, correct)|
        current = sources[subject_id.to_i]
        next unless current
        source ||= current
        next unless PREDICTED_SOURCES.include?(source)
        bucket = by_source[source] ||= {pairs: 0, correct: 0}
        bucket[:pairs] += 1
        bucket[:correct] += 1 if correct
      end
      by_source
    end

    def recurring(user, today)
      totals = {rules: 0, predicted: 0, occurred: 0, missed: 0, self_posted: 0, amount_changed: 0, day_shift_total: 0}
      RecurringRule.where(user_id: user.id).order(:id).limit(MAX_RULES).each do |rule|
        last = [today - GRACE_DAYS, rule.end_on].compact.min
        first = [rule.start_on, rule.created_at.to_date].max
        next if last < first
        dates = Domain.occurrences(rule.start_on, last, rule.frequency, rule.interval, 5000).select { |d| d >= first }
        next if dates.empty?
        totals[:rules] += 1
        linked = Transaction.live.where(user_id: user.id, recurring_rule_id: rule.id, recurring_on: dates)
          .pluck(:recurring_on, :entry_origin, :amount, :booked_on).group_by(&:first)
        expected = BigDecimal(rule.template["amount"].to_s, exception: false) if rule.amount_kind == "fixed"
        dates.each do |date|
          totals[:predicted] += 1
          rows = linked[date] || []
          real = rows.reject { |row| row[1] == "recurring" }
          if real.any?
            totals[:occurred] += 1
            _, _, amount, booked_on = real.first
            totals[:day_shift_total] += (booked_on - date).to_i.abs
            if expected && (amount.abs - expected.abs).abs > [expected.abs * RecurringMatcher::FIXED_TOLERANCE_PCT, RecurringMatcher::FIXED_TOLERANCE_FLOOR].max
              totals[:amount_changed] += 1
            end
          elsif rows.any?
            totals[:self_posted] += 1
          else
            totals[:missed] += 1
          end
        end
      end
      totals
    end

    def extraction(user)
      scope = LearningScope.joins(:learning_queue).find_by(finance_learning_queues: {user_id: user.id})
      counts = scope ? scope.events.where(kind: %w[extraction_confirmed extraction_corrected]).group(:kind).sum(:quantity) : {}
      {confirmed_rows: counts.fetch("extraction_confirmed", 0), corrected_rows: counts.fetch("extraction_corrected", 0)}
    end
  end
end
