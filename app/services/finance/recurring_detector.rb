require "bigdecimal"
require "digest"

module Finance
  # Deterministic recurring-pattern detection from posted transaction history (Recurring & Bills page,
  # docs/architecture/recurring-bills-redesign.md §10 / BAIE System 0-1 — no LLM call). Groups live,
  # not-already-linked-to-a-rule transactions by (account, kind, merchant-or-description), looks for
  # >= MIN_OCCURRENCES at a roughly consistent interval, and proposes a suggestion. Never creates a rule
  # itself; the controller's confirm action does that through the same validated path as a manual create.
  class RecurringDetector
    MIN_OCCURRENCES = 3
    LOOKBACK_DAYS = 400
    Suggestion = Struct.new(:signature, :dismiss_key, :name, :kind, :category, :account_id, :estimated_amount, :amount_range,
      :frequency, :interval, :next_expected_date, :confidence, :supporting_transaction_ids, keyword_init: true)

    Row = Struct.new(:id, :bank_account_id, :kind, :merchant_id, :description, :booked_on, :amount, :category)

    def initialize(user)
      @user = user
    end

    # No new table/migration: dismissal reuses the existing per-profile assistant-feedback jsonb
    # (Finance::AssistantFeedback, subject pattern "discover:<id>"), written through the already-routed
    # PATCH /app/next_steps with key "discover:<suggestion.dismiss_key>", value {"status" => "dismissed"}.
    # A "deferred" status with an `until` timestamp is honored too (re-suggested once it elapses).
    def call
      state = Finance::Profile.find_by(user_id: @user.id)&.assistant_state || {}
      candidates.filter_map { |key, rows| suggestion_for(key, rows) }
        .reject { |s| dismissed?(state, s.dismiss_key) }
        .sort_by { |s| -s.confidence }
    end

    private

    def dismissed?(state, dismiss_key)
      entry = state["discover:#{dismiss_key}"]
      return false unless entry.is_a?(Hash)
      return true if entry["status"] == "dismissed"
      entry["status"] == "deferred" && entry["until"].to_i > Time.current.to_i * 1000
    end

    def candidates
      scope = @user.finance_transactions.live.where(kind: %w[expense income transfer], recurring_rule_id: nil)
        .where(booked_on: (@user.finance_today - LOOKBACK_DAYS)..@user.finance_today)
      # Only the columns the detector reads, in the scope's own order, as light rows with the same readers.
      rows = scope.pluck(:id, :bank_account_id, :kind, :merchant_id, :description, :booked_on, :amount, :category).map { |values| Row.new(*values) }
      rows.group_by { |row| [row.bank_account_id, row.kind, group_key(row)] }.select { |_, groups| groups.size >= MIN_OCCURRENCES }
    end

    def merchant_name(merchant_id) = merchant_id && Finance::Merchant.where(id: merchant_id).pick(:name)

    def group_key(row)
      row.merchant_id ? "merchant:#{row.merchant_id}" : "desc:#{row.description.to_s.strip.downcase.gsub(/[0-9]+/, "#")}"
    end

    def suggestion_for(key, rows)
      account_id, kind, group = key
      dates = rows.map(&:booked_on).sort
      gaps = dates.each_cons(2).map { |a, b| (b - a).to_i }
      return nil if gaps.empty?
      median_gap = gaps.sort[gaps.size / 2]
      return nil unless median_gap.positive?
      tolerance = [median_gap * 0.3, 4].max
      return nil unless gaps.all? { |g| (g - median_gap).abs <= tolerance }

      frequency, interval = frequency_for(median_gap)
      return nil unless frequency

      amounts = rows.map { |r| r.amount.abs }
      min, max = amounts.minmax
      mean = amounts.sum / amounts.size
      variable = max > 0 && (max - min) / max > BigDecimal("0.02")

      consistency = 1 - (gaps.map { |g| (g - median_gap).abs }.sum.to_f / gaps.size / [median_gap, 1].max)
      confidence = (consistency.clamp(0, 1) * 0.7 + [rows.size / 6.0, 1].min * 0.3).round(2)

      sample = rows.max_by(&:booked_on)
      signature = Digest::SHA256.hexdigest("#{@user.id}|#{account_id}|#{kind}|#{group}")[0, 24]
      Suggestion.new(
        signature: signature, dismiss_key: signature.to_i(16) % (10**15) + 1,
        name: merchant_name(sample.merchant_id).presence || sample.description.to_s.first(60),
        kind: kind, category: sample.category, account_id: account_id,
        estimated_amount: Fx::Registry.fixed(mean.to_r, 2),
        amount_range: variable ? {min: Fx::Registry.fixed(min.to_r, 2), max: Fx::Registry.fixed(max.to_r, 2)} : nil,
        frequency: frequency, interval: interval,
        next_expected_date: Domain.next_occurrence(dates.first, dates.last, frequency, interval).iso8601,
        confidence: confidence, supporting_transaction_ids: rows.sort_by(&:booked_on).last(10).map(&:id)
      )
    end

    def frequency_for(median_gap)
      case median_gap
      when 0..2 then ["daily", 1]
      when 3..10 then ["weekly", 1]
      when 11..20 then ["weekly", 2]
      when 21..45 then ["monthly", 1]
      when 46..135 then ["monthly", (median_gap / 30.0).round]
      when 136..420 then ["yearly", 1]
      end
    end
  end
end
