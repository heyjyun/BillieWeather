require "bigdecimal"

module DemoStudio
  # Scores the product's real engines on a workspace against its ground truth. Nothing is hardcoded:
  # each section calls the engine the product uses and compares its output with the simulated future.
  # Capabilities the product does not have are reported as gaps ("status" => "not_implemented").
  #
  #   cash_flow       Finance::CashFlowForecast at 30/60/90 days, every engine (the result says which ran)
  #   shortfall       the same forecasts' minimum balance < 0 vs the simulated minimum
  #   receivables     Finance::Receivables::Analysis (late payment, collection within 30/60/90, bad debt)
  #                   and Finance::Receivables::Backtest
  #   anomalies       labelled injected anomalies vs what the product flags
  #   recommendations Finance::InsightGenerator (rules; BillieWeather AI only when asked and available)
  #   classification  library workspaces only: the categories the product's importer and classifier gave the
  #                   imported bank rows vs the library's labels (evaluation/expected_results.csv)
  class Evaluator
    def initialize(workspace, ai: false)
      @workspace = workspace
      @user = workspace.workspace_user
      @truth = workspace.ground_truth
      @ai = ai
    end

    def call
      raise Generator::Failed, "workspace is not ready" unless @workspace.ready? && @user
      as_of = Date.iso8601(@truth.fetch("as_of"))
      today = @user.finance_today
      if @truth["empty"]
        result = {"as_of" => as_of.iso8601, "evaluated_on" => today.iso8601, "stale" => today != as_of, "status" => "empty_profile",
                  "detail" => "This library profile is an empty new user: there is nothing to forecast or score.", "gaps" => gaps}
        @workspace.update!(evaluation: result, evaluated_at: Time.current)
        return result
      end
      result = {
        "as_of" => as_of.iso8601, "evaluated_on" => today.iso8601,
        "stale" => today != as_of,
        "cash_flow" => cash_flow,
        "receivables" => receivables(as_of),
        "anomalies" => anomalies,
        "recommendations" => recommendations,
        "gaps" => gaps
      }
      result["classification"] = classification if @workspace.library?
      result["shortfall"] = shortfall(result["cash_flow"])
      @workspace.update!(evaluation: result, evaluated_at: Time.current)
      result
    end

    private

    def cash_flow
      start = BigDecimal(@truth.fetch("start_liquid_base"))
      Finance::CashFlowForecast::ENGINES.filter_map do |engine|
        runs = Simulator::HORIZONS.map do |days|
          forecast = Finance::CashFlowForecast.new(user: @user, days: days, engine: engine).to_h
          truth = @truth.fetch("cash_flow").fetch(days.to_s)
          current = forecast[:current_balance]&.to_d
          projected = forecast[:projected_balance]&.to_d
          predicted_change = (projected - current if current && projected)
          actual_change = BigDecimal(truth.fetch("net_change"))
          min_point = forecast[:points].min_by { |point| point[:balance] }
          {
            "days" => days, "method" => forecast[:method].to_s, "currency" => forecast[:currency],
            "balance_available" => forecast[:balance_available],
            "current_balance" => current&.to_s("F"), "truth_start" => start.to_s("F"),
            "level_gap" => current && (current - start).round(2).to_s("F"),
            "predicted_change" => predicted_change&.round(2)&.to_s("F"), "actual_change" => actual_change.to_s("F"),
            "error" => predicted_change && (predicted_change - actual_change).round(2).to_s("F"),
            "abs_pct_error_of_balance" => (((predicted_change - actual_change).abs / [start.abs, BigDecimal(1)].max * 100).round(1).to_f if predicted_change),
            "predicted_min" => min_point && min_point[:balance].to_d.round(2).to_s("F"),
            "predicted_shortfall" => min_point ? min_point[:balance].to_d.negative? : nil,
            "actual_shortfall" => truth.fetch("shortfall"), "actual_min" => truth.fetch("min_balance"), "actual_min_date" => truth.fetch("min_date"),
            "aligned_actual_shortfall" => current ? (current + BigDecimal(truth.fetch("min_balance")) - start).negative? : nil,
            "model_notice" => forecast[:model_notice]
          }
        end
        {"engine" => engine, "runs" => runs}
      rescue Finance::CashFlowForecast::InvalidScenario => error
        {"engine" => engine, "status" => "unavailable", "detail" => error.message}
      end
    end

    # Shortfall prediction = any forecast run whose projected minimum goes below zero. Compared with the
    # simulated minimum both as simulated and re-based onto the forecast's starting balance.
    def shortfall(cash_flow)
      cash_flow.select { |engine| engine["runs"] }.to_h do |engine|
        [engine["engine"], engine["runs"].to_h do |run|
          predicted = run["predicted_shortfall"]
          actual = run["aligned_actual_shortfall"].nil? ? run["actual_shortfall"] : run["aligned_actual_shortfall"]
          outcome = if predicted.nil? then "no_prediction"
          elsif predicted && actual then "true_positive"
          elsif predicted then "false_positive"
          elsif actual then "missed"
          else "true_negative"
          end
          [run["days"].to_s, {"predicted" => predicted, "actual" => actual, "outcome" => outcome, "methods" => run["method"]}]
        end]
      end
    end

    def receivables(as_of)
      expected = @truth.fetch("invoices").index_by { |invoice| invoice["number"] }
      return {"status" => "no_receivables"} if expected.empty? && !Finance::ReceivableInvoice.where(user_id: @user.id).exists?
      analysis = Finance::Receivables::Analysis.new(user: @user, as_of: as_of).to_h
      rows = analysis[:invoices].select { |row| expected.key?(row[:number]) }
      brier = Simulator::HORIZONS.to_h do |days|
        scored = rows.filter_map do |row|
          probability = row[:"probability_collect_#{days}"]
          [probability.to_f, expected.fetch(row[:number])["collected_within"][days.to_s] ? 1 : 0] unless probability.nil?
        end
        [days.to_s, {"scored" => scored.size, "unscored" => rows.size - scored.size,
                     "brier" => (scored.sum { |p, y| (p - y)**2 } / scored.size).round(4).then { |value| scored.any? ? value : nil }}]
      end
      late = confusion(rows) do |row|
        estimated = row[:estimated_collection_date] && Date.iso8601(row[:estimated_collection_date])
        predicted = row[:days_overdue].to_i.positive? || estimated.nil? || estimated > Date.iso8601(row[:due_on])
        [predicted, expected.fetch(row[:number])["paid_late"]]
      end
      bad_debt = confusion(rows) do |row|
        predicted = %w[high].include?(row[:risk_level]) || row.dig(:long_term_bad_debt_risk, :level) == "high"
        [predicted, expected.fetch(row[:number])["never_paid"]]
      end
      {
        "status" => analysis[:status], "model" => analysis[:model].slice(:name, :calibrated, :note).transform_keys(&:to_s),
        "open_invoices" => rows.size, "risk_levels" => analysis[:risk_levels],
        "collection_brier" => brier, "late_payment" => late, "bad_debt" => bad_debt,
        "backtest" => Finance::Receivables::Backtest.new(user: @user, today: as_of).call.transform_keys(&:to_s),
        "invoices" => rows.map do |row|
          truth = expected.fetch(row[:number])
          {"number" => row[:number], "customer" => row[:customer_name], "behaviour" => truth["behaviour"], "risk_level" => row[:risk_level],
           "p30" => row[:probability_collect_30], "p90" => row[:probability_collect_90], "estimated" => row[:estimated_collection_date],
           "actual_settled_on" => truth["actual_settled_on"], "never_paid" => truth["never_paid"], "paid_late" => truth["paid_late"]}
        end,
        "web_tabs_enabled" => Finance::Receivables.enabled?
      }
    end

    def confusion(rows)
      tally = Hash.new(0)
      rows.each do |row|
        predicted, actual = yield(row)
        tally[(predicted ? "p" : "n") + (actual ? "p" : "n")] += 1
      end
      tp, fp, fn, tn = tally.values_at("pp", "pn", "np", "nn")
      {"true_positive" => tp, "false_positive" => fp, "false_negative" => fn, "true_negative" => tn,
       "precision" => ((tp.to_f / (tp + fp)).round(3) if (tp + fp).positive?), "recall" => ((tp.to_f / (tp + fn)).round(3) if (tp + fn).positive?)}
    end

    # The product has no anomaly-detection engine. What it does have: DuplicateDetector (cross-file
    # overlaps during import; identical rows inside one file are kept by design) and the monthly
    # spending-growth pattern (InsightPatterns). Each labelled anomaly is checked against those.
    def anomalies
      labels = @truth.fetch("anomalies")
      results = labels.map do |label|
        rows = Finance::Transaction.live.where(user_id: @user.id, booked_on: Date.iso8601(label["date"]), amount: -BigDecimal(label["amount"])).where("original_description = ?", label["description"]).to_a
        {"kind" => label["kind"], "date" => label["date"], "description" => label["description"], "amount" => label["amount"],
         "stored_rows" => rows.size, "flagged_by_product" => false,
         "note" => (label["kind"].start_with?("duplicate") ? "Kept: the importer keeps identical rows inside one statement as genuine repeat purchases." : "No anomaly engine scores single transactions.")}
      end
      {"status" => "not_implemented", "labelled" => labels.size, "detected" => 0, "results" => results}
    end

    def recommendations
      insight = Finance::InsightGenerator.new(user: @user, provider: "rules").call
      actions = Array(insight.content["actions"]).map { |item| item["title"] }
      observations = Array(insight.content["observations"]).map { |item| item["title"] }
      signals = @truth.fetch("signals")
      cash_title = I18n.t("billie.backend.basic_cash_needs_title")
      expected = []
      expected << {"signal" => "cash_needs", "why" => "simulated 90-day net flow #{signals["net_flow_next_90"]}", "surfaced" => actions.include?(cash_title)} if BigDecimal(signals["net_flow_next_90"]).negative? || signals["shortfall_within_90"]
      expected << {"signal" => "spending_growth", "why" => "spending grows #{(signals["spending_growth_monthly"] * 100).round(1)}% a month", "surfaced" => observations.include?(I18n.t("billie.knowledge.pattern", default: "Monthly pattern"))} if signals["spending_growth_monthly"].to_f >= 0.02
      expected << {"signal" => "card_utilisation", "why" => "card utilisation #{(signals["card_utilisation"].to_f * 100).round}%", "surfaced" => false} if signals["card_utilisation"].to_f >= 0.7
      result = {"provider" => "rules", "insight_id" => insight.id, "actions" => actions, "observations" => observations, "expected" => expected,
                "surfaced" => expected.count { |item| item["surfaced"] }}
      result["ai"] = ai_recommendations if @ai
      result
    rescue Finance::InsightGenerator::Error => error
      {"provider" => "rules", "status" => "error", "detail" => error.message}
    end

    def ai_recommendations
      return {"status" => "unavailable", "detail" => "BillieWeather AI is not available to this workspace."} unless Finance::InsightGenerator.ai_available?(@user)
      insight = Finance::InsightGenerator.new(user: @user, provider: "openai", consent: true).call
      {"status" => "ok", "insight_id" => insight.id, "actions" => Array(insight.content["actions"]).map { |item| item["title"] }}
    rescue Finance::InsightGenerator::Error => error
      {"status" => "error", "detail" => error.message}
    end

    # Every imported bank row is matched to its labelled library row (account, date, amount, description)
    # and the product's category and kind are compared with the label. Rows the library marks ambiguous
    # (more than one defensible label) are reported but not scored.
    def classification
      library = Library.fetch(@workspace.profile_key)
      return {"status" => "no_rows"} if library.empty?
      start = Date.iso8601(@truth.dig("library", "window_start") || @truth.fetch("as_of"))
      as_of = Date.iso8601(@truth.fetch("as_of"))
      keys = Finance::BankAccount.where(user_id: @user.id).to_h { |account| [account.id, account.note.to_s[/\(([^)]+)\)/, 1]] }
      pool = library.csv("evaluation/expected_results.csv").select { |row| (start..as_of).cover?(Date.iso8601(row["date"])) }
        .group_by { |row| [row["account_key"], row["date"], BigDecimal(row["amount"]), row["description"].to_s.squish] }
      tree = Finance::CategoryTree.new(@user)
      tally = Hash.new(0)
      mistakes = Hash.new(0)
      sources = Hash.new(0)
      Finance::Transaction.live.where(user_id: @user.id).where.not(statement_id: nil)
        .pluck(:bank_account_id, :booked_on, :amount, :original_description, :category, :kind, :category_source).each do |account_id, on, amount, description, category, kind, source|
        expected = pool[[keys[account_id], on.iso8601, amount.to_d, description.to_s.squish]]&.shift
        next tally["unmatched"] += 1 unless expected
        tally["matched"] += 1
        sources[source] += 1
        next tally["ambiguous"] += 1 unless expected["ambiguity"].to_s.in?(["", "none"])
        tally["scored"] += 1
        want = expected["expected_category"].to_s.split(" > ").map(&:strip)
        path = tree.path(category).split(Finance::Category::PATH_SEPARATOR)
        tally["uncategorized"] += 1 if category == Finance::CategoryTree::UNCATEGORIZED
        tally["leaf"] += 1 if path.last.to_s.casecmp?(want.last.to_s)
        tally["top"] += 1 if path.first.to_s.casecmp?(want.first.to_s)
        tally["kind"] += 1 if kind == expected["expected_kind"] || (expected["expected_kind"] == "transfer" && kind == "card_payment")
        mistakes["#{expected["expected_category"]} → #{tree.path(category)}"] += 1 unless path.last.to_s.casecmp?(want.last.to_s)
      end
      scored = tally["scored"]
      rate = ->(key) { scored.positive? ? (tally[key].to_f / scored).round(3) : nil }
      {"status" => "ok", "labelled_rows" => tally["matched"] + pool.values.sum(&:size), "matched" => tally["matched"], "unmatched_imported" => tally["unmatched"],
       "ambiguous_not_scored" => tally["ambiguous"], "scored" => scored, "category_accuracy" => rate.call("leaf"), "top_level_accuracy" => rate.call("top"),
       "kind_accuracy" => rate.call("kind"), "uncategorized_share" => rate.call("uncategorized"), "category_sources" => sources,
       "top_mistakes" => mistakes.sort_by { |_, count| -count }.first(12).to_h,
       "note" => "Labels use the library's category names; a different but reasonable product category counts as a miss at leaf level."}
    end

    def gaps
      list = [
        {"capability" => "anomaly_detection", "status" => "not_implemented", "detail" => "No engine flags unusual single transactions (spikes, new merchants, same-statement double charges). Ground-truth labels are generated so a future engine can be scored."},
        {"capability" => "payables", "status" => "partial", "detail" => "No payables module: supplier bills are modelled as recurring bills; there is no payable due-date or late-payment model to score."},
        {"capability" => "card_utilisation_recommendation", "status" => "not_implemented", "detail" => "Rules-based AI Insight does not mention credit utilisation."}
      ]
      unless Finance::Receivables.enabled?
        list << {"capability" => "receivables_web_tabs", "status" => "disabled_by_flag", "detail" => "BILLIE_FEATURE_RECEIVABLES is off here: Demo Data Studio still scores the engine, but the Receivables tabs are hidden inside the workspace."}
      end
      list
    end
  end
end
