require "bigdecimal"

module Finance
  module Receivables
    # The Receivables Risk Analysis for one person as of a date. The single source for the web tabs,
    # the client API and the Ask Billie assistant tool. Contract: docs/architecture/receivables-risk.md.
    #
    #   Finance::Receivables::Analysis.new(user:, as_of: Date.current).to_h
    #
    # Returns a JSON-safe Hash (string amounts, ISO dates, symbol keys). Only the person's own rows are
    # read (user_id scope). Amounts are in the person's base currency; an invoice in another currency
    # is converted with the latest stored rate sheet, or left out of the totals (counted in
    # missing_valuations) when no rate is known. Nothing here writes to the database.
    class Analysis
      HORIZONS = [30, 60, 90].freeze
      FORECAST_HORIZON = 90
      MODEL_NOTE = "Uncalibrated estimate: hand-set heuristic weights, not trained or validated on outcomes."

      attr_reader :as_of, :currency

      def initialize(user:, as_of: nil, scorer: Scorers::DEFAULT)
        @user = user
        @as_of = as_of || user.finance_today
        @scorer = Scorers.fetch(scorer)
        @currency = Fx::Preferences.new(user).read[:base_currency].to_s.presence || "USD"
      end

      def to_h
        @to_h ||= build
      end

      # Per-invoice rows with the live Score attached (for scenarios and the forecast layer); not JSON-safe.
      def scored_rows
        to_h
        @rows
      end

      private

      def build
        # One read of the person's invoices serves both the analysis (issued by as_of) and every
        # CustomerProfile (all of a customer's invoices); promise events are read once for all
        # customers. Same rows and results as before, without per-customer and per-invoice queries.
        all_invoices = ReceivableInvoice.for_user(@user).includes(:customer, :payments).to_a
        @invoices_by_customer = all_invoices.group_by(&:customer_id)
        invoices = all_invoices.select { |invoice| invoice.issued_on <= @as_of }
        @promise_events = LearnedAdjustments.promise_events_by_customer(user_id: @user.id, as_of: @as_of)
        @learned = {}
        @missing_valuations = 0
        by_customer = invoices.group_by(&:customer_id)
        histories = by_customer.transform_values { |list| History.new(list, as_of: @as_of) }
        @latest_snapshot_ids = latest_snapshot_ids_by_invoice(invoices)
        @rows = invoices.filter_map { |invoice| row_for(invoice, histories.fetch(invoice.customer_id)) }
        open_rows = @rows.select { |row| row[:open] }
        scored = open_rows.select { |row| row[:score]&.scored }

        status = (invoices.empty? || (open_rows.any? && scored.empty?)) ? "insufficient_data" : "ok"
        {
          status: status,
          as_of: @as_of.iso8601,
          currency: @currency,
          missing_valuations: @missing_valuations,
          totals: totals(open_rows, scored),
          aging: aging(open_rows),
          risk_levels: Hash.new(0).merge(open_rows.map { |row| row[:json][:risk_level] }.tally),
          invoices: @rows.map { |row| row[:json] },
          customers: customers(by_customer, histories),
          risk_adjusted_forecast: collection_schedule(open_rows, scored),
          pending_payment_matches: pending_payment_matches,
          evaluation: Evaluation.for(@user, as_of: @as_of),
          model: {name: @scorer.name, calibrated: false, feature_version: Features::VERSION,
                  minimum_settled_invoices: History::MIN_SETTLED, note: MODEL_NOTE,
                  confidence_levels: %w[insufficient_data low medium]}
        }
      end

      # The most recent persisted Finance::ReceivablePredictionSnapshot per invoice (one query, not
      # N+1), so the web/app UI can attach "Does this prediction look right?" to a concrete snapshot
      # id. Snapshots are a separate, append-only history (Snapshotter); this analysis itself always
      # recomputes a live score and never reads or writes them otherwise.
      def latest_snapshot_ids_by_invoice(invoices)
        return {} if invoices.empty?
        ReceivablePredictionSnapshot.for_user(@user).where(invoice_id: invoices.map(&:id))
          .select("DISTINCT ON (invoice_id) invoice_id, id").order(:invoice_id, generated_on: :desc, id: :desc)
          .each_with_object({}) { |row, memo| memo[row.invoice_id] = row.id }
      end

      def pending_payment_matches
        ReceivableMatchCandidate.for_user(@user).pending_review.includes(:ledger_transaction, invoice: :customer).order(:id).map do |candidate|
          {id: candidate.id, invoice_id: candidate.invoice_id, customer_name: candidate.invoice.customer.name, status: candidate.status,
           score: candidate.score.to_f.round(2), transaction_id: candidate.transaction_id,
           transaction_description: candidate.ledger_transaction.description, transaction_amount: money(candidate.ledger_transaction.amount),
           transaction_booked_on: candidate.ledger_transaction.booked_on.iso8601}
        end
      end

      def row_for(invoice, history)
        factor = conversion(invoice.currency)
        if factor.nil?
          @missing_valuations += 1
          return
        end
        outstanding = invoice.outstanding(@as_of)
        paid = invoice.paid_amount(@as_of)
        settled_on = Receivables.settled_on(invoice, @as_of)
        written_off = invoice.written_off? && invoice.written_off_on <= @as_of
        open = !written_off && settled_on.nil? && outstanding.positive?
        days_overdue = [(@as_of - invoice.due_on).to_i, 0].max
        score = nil
        features = nil
        if open
          learned = @learned[invoice.customer_id] ||= LearnedAdjustments.for(invoice.customer, as_of: @as_of, events: @promise_events.fetch(invoice.customer_id, []))
          features = Features.extract(invoice, history: history, as_of: @as_of, learned: learned)
          score = @scorer.score(features)
        end
        classification = if written_off then "bad_debt"
        elsif !open then "paid"
        elsif invoice.on_hold?(@as_of) then "temporary_non_collection"
        elsif days_overdue.positive? then "overdue"
        else "current"
        end
        base_outstanding = (outstanding * factor).round(2)
        p = HORIZONS.to_h { |days| [days, score&.probability(days)] }
        expected_date = (@as_of + score.expected_days if score&.scored && score.eventual_probability >= 0.5)
        bad_debt_risk = if !open then nil
        elsif days_overdue > 90 && score&.scored then {status: "assessed", level: (score.eventual_probability < 0.5) ? "high" : "moderate"}
        else {status: "insufficient_data"}
        end
        json = {
          id: invoice.id, uuid: invoice.uuid, number: invoice.number, customer_id: invoice.customer_id, customer_name: invoice.customer.name,
          prediction_snapshot_id: @latest_snapshot_ids[invoice.id],
          promised_payment_on: invoice.promised_payment_on&.iso8601, promised_payment_amount: (money(invoice.promised_payment_amount) if invoice.promised_payment_amount),
          currency: invoice.currency, amount: money(invoice.amount), amount_paid: money(paid), amount_due: money(outstanding),
          amount_due_base: money(base_outstanding), issued_on: invoice.issued_on.iso8601, due_on: invoice.due_on.iso8601, due_date: invoice.due_on.iso8601,
          days_overdue: open ? days_overdue : 0, aging_bucket: (Features.bucket_for(days_overdue) if open), classification: classification,
          paid_on: settled_on&.iso8601, written_off_on: (invoice.written_off_on.iso8601 if written_off), written_off_amount: (money(invoice.written_off_amount) if written_off),
          collection_hold_until: (invoice.collection_hold_until.iso8601 if open && invoice.on_hold?(@as_of)), hold_reason: (invoice.hold_reason if open && invoice.on_hold?(@as_of)),
          probability_collect_30: p[30], probability_collect_60: p[60], probability_collect_90: p[90],
          probability_label: (if score&.scored
                                "uncalibrated_estimate"
                              else
                                (open ? "insufficient_data" : nil)
                              end),
          estimated_collection_date: expected_date&.iso8601,
          expected_uncollected: (money(base_outstanding * (1 - score.eventual_probability).to_d) if score&.scored),
          risk_level: if written_off
                        "realized"
                      elsif open
                        score.risk_level
                      else
                        "none"
                      end,
          risk_basis: score&.risk_basis, confidence: open ? score.confidence : nil, calibrated: false,
          long_term_bad_debt_risk: bad_debt_risk,
          explanation_factors: score ? score.contributions : [],
          recommended_actions: open ? Actions.for(classification: classification, days_overdue: days_overdue, score: score) : [],
          features: features&.to_h
        }
        {invoice: invoice, open: open, score: score, base_outstanding: base_outstanding, days_overdue: days_overdue, classification: classification, json: json}
      end

      def totals(open_rows, scored)
        written = @rows.select { |row| row[:classification] == "bad_debt" }
        sum = ->(rows) { rows.sum(BigDecimal(0)) { |row| row[:base_outstanding] } }
        expected = HORIZONS.to_h { |days| [:"expected_collections_#{days}", money(scored.sum(BigDecimal(0)) { |row| row[:base_outstanding] * row[:score].probability(days).to_d })] }
        {
          total_receivables: money(sum.call(open_rows)),
          current: money(sum.call(open_rows.select { |row| row[:classification] == "current" })),
          overdue: money(sum.call(open_rows.select { |row| row[:classification] == "overdue" })),
          temporary_non_collection: money(sum.call(open_rows.select { |row| row[:classification] == "temporary_non_collection" })),
          **expected,
          estimated_loss: (money(scored.sum(BigDecimal(0)) { |row| row[:base_outstanding] * (1 - row[:score].eventual_probability).to_d }) if scored.any?),
          estimated_loss_label: "uncalibrated_estimate",
          scored_outstanding: money(sum.call(scored)),
          unscored_outstanding: money(sum.call(open_rows - scored)),
          written_off: money(written.sum(BigDecimal(0)) { |row| (row[:invoice].written_off_amount.to_d * conversion(row[:invoice].currency)).round(2) }),
          open_count: open_rows.size, scored_count: scored.size, overdue_count: open_rows.count { |row| row[:classification] == "overdue" }
        }
      end

      def aging(open_rows)
        Features::BUCKETS.map do |bucket|
          rows = open_rows.select { |row| Features.bucket_for(row[:days_overdue]) == bucket }
          {bucket: bucket, count: rows.size, amount: money(rows.sum(BigDecimal(0)) { |row| row[:base_outstanding] })}
        end
      end

      def customers(by_customer, histories)
        rows_by_customer = @rows.group_by { |row| row[:invoice].customer_id }
        by_customer.map do |customer_id, invoices|
          rows = rows_by_customer.fetch(customer_id, [])
          open = rows.select { |row| row[:open] }
          scored = open.select { |row| row[:score]&.scored }
          history = histories.fetch(customer_id)
          levels = open.map { |row| row[:json][:risk_level] }
          {
            id: customer_id, name: invoices.first.customer.name, invoice_count: invoices.size, open_count: open.size,
            outstanding: money(open.sum(BigDecimal(0)) { |row| row[:base_outstanding] }),
            overdue: money(open.select { |row| row[:classification] == "overdue" }.sum(BigDecimal(0)) { |row| row[:base_outstanding] }),
            expected_uncollected: (money(scored.sum(BigDecimal(0)) { |row| row[:base_outstanding] * (1 - row[:score].eventual_probability).to_d }) if scored.any?),
            history: history.to_h,
            risk_level: %w[high medium low].find { |level| levels.include?(level) } || (open.any? ? "low" : "none"),
            confidence: if history.sufficient?
                          (history.settled_count >= 6) ? "medium" : "low"
                        else
                          "insufficient_data"
                        end,
            intelligence: CustomerProfile.for(invoices.first.customer, as_of: @as_of, user: @user, invoices: @invoices_by_customer.fetch(customer_id),
              currency: @currency, converter: profile_converter, promise_events: @promise_events.fetch(customer_id, [])).slice(
                :promise_fulfillment_rate, :write_off_rate, :recent_behavior, :observations
              )
          }
        end.sort_by { |row| [-BigDecimal(row[:outstanding]), row[:name].downcase] }
      end

      # Expected collections by day for the next FORECAST_HORIZON days (scored invoices only), and the
      # face value falling due (every open invoice, ignoring risk) for comparison. The Cash-flow
      # Forecast and Scenario Analysis tabs add these onto Finance::CashFlowForecast points.
      def collection_schedule(open_rows, scored)
        days = (0..FORECAST_HORIZON).map do |day|
          expected = scored.sum(BigDecimal(0)) { |row| row[:base_outstanding] * row[:score].probability(day).to_d }
          scheduled = open_rows.sum(BigDecimal(0)) { |row| (day.positive? && row[:classification] == "current" && (row[:invoice].due_on - @as_of).to_i <= day) ? row[:base_outstanding] : 0 }
          {date: (@as_of + day).iso8601, expected_cumulative: money(expected), scheduled_face_value_cumulative: money(scheduled)}
        end
        {horizon_days: FORECAST_HORIZON, label: "uncalibrated_estimate", excludes_unscored: money(open_rows.reject { |row| row[:score]&.scored }.sum(BigDecimal(0)) { |row| row[:base_outstanding] }),
         note: "The schedule shows projected collections on open invoices before combining them with other cash flows.",
         points: days}
      end

      def profile_converter = @profile_converter ||= Currency.new(to: @currency)

      def conversion(from)
        return BigDecimal(1) if from == @currency
        @rates ||= {}
        return @rates[from] if @rates.key?(from)
        @sheet ||= Fx::Store.new.latest(on: @as_of)
        # The exact rate, not one unit's rounded conversion (PWA-002, same as Receivables::Currency).
        result = (Fx::Valuation.new(snapshot: @sheet, on: @as_of).convert(amount: BigDecimal(1), from: from, to: @currency) if @sheet)
        @rates[from] = (BigDecimal(result[:rate].to_s) if result&.dig(:converted_amount))
      rescue => error
        Rails.logger.warn("Receivables conversion unavailable (#{error.class}).")
        @rates[from] = nil
      end

      # "1234.50": fixed two decimals, no float rounding.
      def money(value)
        whole, fraction = BigDecimal(value.to_s).round(2).to_s("F").split(".")
        "#{whole}.#{fraction.to_s.ljust(2, "0")}"
      end
    end
  end
end
