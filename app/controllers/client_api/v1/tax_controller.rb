module ClientApi
  module V1
    # The Tax Department for the apps (docs/architecture/tax-department.md, "Cross-platform"): one versioned
    # snapshot ("tax-snapshot/1") of the selected tax year and taxpayer that the native pages render and cache
    # for offline use, and the same validated writes as the website (Finance::TaxProfileController,
    # TaxPlanningController, TaxPreparationController). Bearer token, the signed-in person only.
    #
    # - The year and taxpayer come from the request (`year`, `subject`), never from a session; reading never
    #   writes (an unsaved blank workspace stays unsaved).
    # - Writes take `revision` (the snapshot revision the app showed) and answer with the fresh snapshot.
    #   A stale revision is 409 {error: "conflict"}; invalid values 422; another person's transaction 404.
    # - Labels are translated server-side in `locale` (billie.tax.*), so the app shows the same words as the
    #   website. Amounts are decimal strings. Unknown is null, never 0. No SSN/TIN exists anywhere in Tax.
    # - `engine` holds exactly the inputs packages/tax-knowledge's calculator needs, so the app can recompute
    #   the estimate (and what-if values) on the device, offline, with the same rule pack.
    class TaxController < BaseController
      SCHEMA = "tax-snapshot/1".freeze
      REVIEW_LIMIT = 100
      TAB_DIMENSIONS = Finance::TaxProfileController::TAB_DIMENSIONS

      before_action :authenticate_client!
      rate_limit to: 60, within: 1.minute, by: -> { current_user.id }, with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }
      around_action :with_tax_locale

      rescue_from Tax::WorkspaceStore::Conflict do
        render json: {error: "conflict"}, status: :conflict
      end
      rescue_from ActiveRecord::RecordNotFound do
        render json: {error: "not_found"}, status: :not_found
      end
      rescue_from Tax::Profile::InvalidValue, ArgumentError do
        render json: {error: "invalid"}, status: :unprocessable_entity
      end
      rescue_from Tax::Profile::ConfirmationRequired do
        render json: {error: "confirmation_required"}, status: :unprocessable_entity
      end

      def show
        render json: snapshot
      end

      # facts: {"filing.status" => "single", ...}; unknown: ["key", ...] marks "I don't know".
      # Changing a consequential fact (facts.json "consequential") needs `confirmed: true`, so the app always asks first.
      def update_facts
        facts = params.fetch(:facts, {})
        facts = facts.respond_to?(:to_unsafe_h) ? facts.to_unsafe_h : facts.to_h
        unknown = Array(params[:unknown]).map(&:to_s)
        keys = (facts.keys.map(&:to_s) + unknown).uniq
        raise ArgumentError if keys.empty? || keys.length > 60
        keys.each { |key| raise Tax::Profile::InvalidValue, key unless Tax::Knowledge.fact(key) }
        consequential = keys.select do |key|
          definition = Tax::Knowledge.fact(key)
          next false unless definition["consequential"]
          next profile.known?(key) if unknown.include?(key)
          raw = facts[key]
          raw.to_s.strip.present? && (profile.value(key) != Tax::Profile.coerce(definition, raw) || profile.status(key) == "contradicted")
        end
        if consequential.any? && !ActiveModel::Type::Boolean.new.cast(params[:confirmed])
          return render json: {error: "confirmation_required", keys: consequential}, status: :unprocessable_entity
        end
        tax_update("profile_edited") do |workspace, current|
          keys.each do |key|
            if unknown.include?(key)
              current.mark_unknown!(key)
              next
            end
            raw = facts[key]
            next if raw.to_s.strip.empty?
            coerced = Tax::Profile.coerce(Tax::Knowledge.fact(key), raw)
            next if current.value(key) == coerced && current.status(key) != "contradicted"
            current.set!(key, raw, source: "user_input", year_scope: (key.start_with?("residency.") && key != "residency.changed_this_year") ? :all : :year)
            workspace.learn!("fact_edited", {"key" => key})
          end
          workspace.audit!("profile_edited", {"keys" => keys})
        end
        render json: snapshot
      end

      # transaction_ids: [..] (or transaction_id); tax_class (default: the suggestion); business_pct 0-100.
      def map
        ids = Array(params[:transaction_ids].presence || params[:transaction_id]).map { |id| Integer(id.to_s, exception: false) }
        raise ArgumentError if ids.empty? || ids.any?(&:nil?)
        ids = ids.uniq.first(REVIEW_LIMIT)
        entries = current_user.finance_transactions.live.where(id: ids).to_a
        raise ActiveRecord::RecordNotFound if entries.length != ids.length
        subject_id = tax_subject["id"]
        tax_update("mapping_confirmed") do |workspace, _|
          learned = Tax::TransactionMapping.learned_rules(workspace)
          entries.each do |entry|
            tax_class = params[:tax_class].presence || Tax::TransactionMapping.effective(workspace, entry, learned: learned)["tax_class"]
            Tax::TransactionMapping.confirm!(workspace, entry, tax_class: tax_class, subject_id: subject_id, tax_year: entry.booked_on.year,
              business_pct: params[:business_pct], note: params[:note])
          end
        end
        render json: snapshot
      end

      def create_scenario
        type = params[:type].to_s
        amount = Tax::Money.parse(params[:amount])
        raise ArgumentError unless Tax::Planning::SCENARIO_TYPES.key?(type) && amount&.positive?
        subject_id = tax_subject["id"]
        tax_update("scenario_added") do |workspace, _|
          raise ArgumentError if workspace.scenarios.length >= 30
          workspace.scenarios << {"id" => Tax::Workspace.new_id, "subject_id" => subject_id, "tax_year" => tax_year, "type" => type,
                                  "amount" => Tax::Money.to_s(amount), "name" => params[:name].to_s.strip.first(80).presence, "created_at" => Time.current.utc.iso8601}.compact
          workspace.audit!("scenario_added", {"type" => type})
        end
        render json: snapshot
      end

      def destroy_scenario
        tax_update("scenario_removed") do |workspace, _|
          workspace.scenarios.reject! { |row| row["id"] == params[:id] } or raise ActiveRecord::RecordNotFound
          workspace.audit!("scenario_removed", {"scenario" => params[:id]})
        end
        render json: snapshot
      end

      private

      def with_tax_locale(&)
        requested = params[:locale].to_s
        locale = I18n.available_locales.map(&:to_s).include?(requested) ? requested : (current_user&.locale&.presence_in(I18n.available_locales.map(&:to_s)) || I18n.default_locale)
        I18n.with_locale(locale, &)
      end

      # ---- context (same rules as Finance::TaxWorkspaceContext, without the session) ----------------------

      def today = current_user.finance_today

      def tax_years = ((today.year - 4)..(today.year + 1)).to_a.reverse

      def tax_year
        @tax_year ||= begin
          year = Integer(params[:year].to_s, exception: false)
          tax_years.include?(year) ? year : today.year
        end
      end

      def tax_store = @tax_store ||= Tax::WorkspaceStore.new(current_user)

      def workspace = @workspace ||= tax_store.load

      def tax_subject = workspace.subject(params[:subject].to_s) || workspace.active_subject

      def profile = @profile ||= Tax::Profile.new(workspace, subject_id: tax_subject["id"], tax_year: tax_year)

      def rule_pack = (defined?(@rule_pack) ? @rule_pack : @rule_pack = profile.jurisdiction && Tax::Knowledge.rule_pack_for(profile.jurisdiction, tax_year))

      def tax_currency = rule_pack&.currency || Tax::Knowledge.jurisdiction(profile.jurisdiction.to_s)&.fetch("currency", nil)

      def summary
        @summary ||= Tax::Ledger.new(current_user, workspace, subject_id: tax_subject["id"], tax_year: tax_year, currency: tax_currency).summary
      end

      def assessment = @assessment ||= Tax::Assessment.new(profile, summary: summary, today: today).call

      def tax_update(action)
        raise ArgumentError if params[:revision].blank?
        subject_id = tax_subject["id"]
        tax_store.update(action: action, expected_revision: params[:revision]) do |current, _|
          yield current, Tax::Profile.new(current, subject_id: subject_id, tax_year: tax_year)
          nil
        end
        @workspace = @profile = @summary = @assessment = nil
        remove_instance_variable(:@rule_pack) if defined?(@rule_pack)
      end

      # ---- labels ----------------------------------------------------------------------------------------

      def tt(key, **options) = I18n.t("billie.tax.#{key}", **options)

      def fact_label(key) = tt("facts.#{key.to_s.tr(".", "_")}.label", default: key.to_s)

      def status_label(status) = tt("status.#{status}", default: status.to_s.humanize)

      def source_label(source) = source && tt("sources.#{source}", default: source.to_s.humanize)

      def value_label(key, value)
        return nil if value.nil?
        case Tax::Knowledge.fact(key)&.fetch("type")
        when "boolean" then tt(value ? "common.yes" : "common.no")
        when "enum" then tt("values.#{value}", default: value.to_s.humanize)
        when "jurisdiction" then Tax::Knowledge.jurisdiction(value)&.fetch("name") || value.to_s
        else value.to_s
        end
      end

      def subject_label(subject)
        subject["name"].presence || tt("subjects.default_#{subject["kind"]}", default: tt("subjects.kind_#{subject["kind"]}"))
      end

      def options_for(definition)
        case definition["type"]
        when "boolean" then [{value: "true", label: tt("common.yes")}, {value: "false", label: tt("common.no")}]
        when "enum" then definition["values"].map { |value| {value: value, label: tt("values.#{value}", default: value.humanize)} }
        when "jurisdiction" then Tax::Knowledge.jurisdictions.map { |row| {value: row["code"], label: row["name"]} }
        end
      end

      # ---- snapshot --------------------------------------------------------------------------------------

      def snapshot
        {
          schema: SCHEMA,
          generated_at: Time.current.utc.iso8601,
          locale: I18n.locale.to_s,
          revision: workspace.revision,
          year: tax_year,
          years: tax_years,
          subject: subject_json(tax_subject),
          subjects: workspace.subjects.map { |row| subject_json(row) },
          currency: tax_currency,
          profile: profile_json,
          questions: Tax::Questions.next_for(profile, limit: 5).map { |q| {key: q.key, label: fact_label(q.key), reason: q.reason, reason_label: tt("questions.reasons.#{q.reason}")} },
          assessment: assessment_json,
          engine: engine_json,
          ledger: ledger_json,
          review: review_json,
          tax_classes: Tax::TransactionMapping::CLASSES.map { |key, (treatment, use)| {value: key, label: tt("classes.#{key}"), treatment: treatment, in_calculation: use == "calculated"} },
          scenarios: scenarios_json,
          scenario_types: Tax::Planning::SCENARIO_TYPES.map { |key, spec| {value: key, label: tt("scenarios.types.#{key}"), input: spec[:input]&.to_s, sign: spec[:sign], cash: spec[:cash]} },
          opportunities: Tax::Planning.opportunities(profile, summary, assessment).map { |row| opportunity_json(row) },
          obligations: obligations_json,
          payments: summary.payments.sort_by { |row| row["paid_on"].to_s }.reverse.map { |row| payment_json(row) },
          documents: Tax::Readiness.expected_documents(profile).map { |doc| {doc_type: doc["doc_type"], form: doc["form"], label: tt("documents.types.#{doc["doc_type"]}"), status: doc["status"], status_label: status_label(doc["status"])} },
          readiness: readiness_json,
          coverage: coverage_json,
          history: tax_store.history(limit: 30).map { |row| {revision: row["revision"], action: row["action"], label: tt("actions.#{row["action"]}", default: row["action"].to_s.humanize), saved_at: row["saved_at"].respond_to?(:iso8601) ? row["saved_at"].utc.iso8601 : row["saved_at"]} },
          labels: labels_json
        }
      end

      def subject_json(row) = {id: row["id"], kind: row["kind"], label: subject_label(row), primary: row["primary"] == true}

      def profile_json
        relevant = profile.relevant_keys
        facts = Tax::Knowledge.fact_definitions.values.map do |definition|
          key = definition["key"]
          row = profile.fact(key)
          value = profile.value(key)
          {key: key, label: fact_label(key), type: definition["type"], dimension: definition["dimension"], consequential: definition["consequential"] == true,
           relevant: relevant.include?(key), value: value, value_label: value_label(key, value), status: profile.status(key), status_label: status_label(profile.status(key)),
           answered: !row.nil?, source: row&.dig("provenance", "source"), source_label: source_label(row&.dig("provenance", "source")), options: options_for(definition),
           conflicts: Array(row && row["conflicts"]).map { |c| {value: c["value"], value_label: value_label(key, c["value"]), source_label: source_label(c["source"])} }}.compact
        end
        {jurisdiction: profile.jurisdiction, classifications: profile.classifications.map { |code| {code: code, label: tt("classifications.#{code}")} },
         tabs: TAB_DIMENSIONS, facts: facts, contradictions: profile.contradictions.length}
      end

      def assessment_json
        a = assessment
        {
          status: a["status"], status_label: status_label(a["status"]), status_help: tt("assessment.status_help.#{a["status"]}"),
          jurisdiction: a["jurisdiction"], currency: a["currency"], filing_status: a["filing_status"], computed_at: a["computed_at"],
          rule_pack: a["rule_pack"], verification_status: a["verification_status"], review_status: a["review_status"],
          results: a["results"].presence, position: a["position"],
          steps: a["steps"].map { |step| {code: step["code"], label: tt("steps.#{step["code"]}", default: step["code"].to_s.humanize), amount: step["amount"], source_url: step["source_url"] || step["sourceUrl"]} },
          inputs: a["inputs"].to_h { |name, input| [name, input.slice("value", "source", "status", "fact", "year_to_date", "factor").merge("label" => tt("inputs.#{name}", default: name.humanize), "status_label" => status_label(input["status"]), "source_label" => source_label(input["source"]))] },
          assumptions: a["assumptions"].map { |code| {code: code, label: tt("assumptions.#{code}", default: code.humanize)} },
          missing: a["missing"].map { |key| {key: key, label: fact_label(key)} },
          not_calculated: a["not_calculated"].map { |code| {code: code, label: tt("components.#{code}", default: code.humanize)} },
          review_reasons: a["review_reasons"].map { |code| {code: code, label: tt("review_reasons.#{code}", default: code.humanize)} },
          sources: Array(a["sources"]).map { |source| source.slice("title", "url", "retrieved_on") },
          authority: a["authority"], supported_years: a["supported_years"], unsupported_reason: a["unsupported_reason"]
        }.compact
      end

      # The calculator inputs (packages/tax-knowledge calculate()); `calculable` only when the server calculated too.
      def engine_json
        a = assessment
        {
          rule_pack: rule_pack && {id: rule_pack.id, version: rule_pack.version, tax_year: rule_pack.tax_year, jurisdiction: profile.jurisdiction},
          calculable: %w[estimate conditional].include?(a["status"]),
          filing_status: a["filing_status"] || a.dig("inputs", "filing_status", "value"),
          wages: a.dig("inputs", "wages", "value"),
          se_net: a.dig("inputs", "se_net", "value"),
          aged_or_blind_count: [profile.true?("taxpayer.age_65_or_older"), profile.true?("taxpayer.blind")].count(true),
          withholding: a.dig("position", "withholding"),
          paid: a.dig("position", "paid")
        }
      end

      def ledger_json
        deductions = Tax::TransactionMapping::CLASSES.filter_map do |key, (treatment, use)|
          next if %w[excluded informational].include?(treatment)
          total = summary.totals[key]
          next unless total
          {tax_class: key, label: tt("classes.#{key}"), treatment: treatment, treatment_label: tt("treatments.#{treatment}", default: treatment.humanize),
           total: Tax::Money.to_s(total), count: summary.counts.fetch("confirmed_#{key}", 0), in_calculation: use == "calculated"}
        end
        {currency: summary.currency, counts: summary.counts.to_h, excluded_currency: summary.excluded_currency, truncated: summary.truncated,
         totals: summary.totals.transform_values { |value| Tax::Money.to_s(value) }, deductions: deductions,
         standard_deduction: assessment.dig("results", "standard_deduction")}
      end

      # Transactions that still need the person's decision: suggested or changed, and not excluded from tax.
      def review_json
        rows = summary.rows.select do |_, mapping|
          %w[suggested needs_review].include?(mapping["review_status"]) && Tax::TransactionMapping.treatment(mapping["tax_class"]) != "excluded"
        end
        {
          total: rows.length,
          confirmed: summary.counts.fetch("confirmed", 0),
          transactions: rows.first(REVIEW_LIMIT).map do |entry, mapping|
            treatment = Tax::TransactionMapping.treatment(mapping["tax_class"])
            {id: entry.id, date: entry.booked_on.iso8601, description: entry.description.to_s.first(200), amount: entry.amount.to_s("F"),
             currency: entry.denominated_currency.presence || summary.currency, category: entry.category,
             tax_class: mapping["tax_class"], tax_class_label: tt("classes.#{mapping["tax_class"]}"), suggested_treatment: treatment,
             treatment_label: tt("treatments.#{treatment}", default: treatment.to_s.humanize), review_status: mapping["review_status"],
             status_label: status_label(mapping["review_status"]), confidence: mapping["confidence"],
             confidence_tier: mapping["confidence_tier"], confidence_tier_label: mapping["confidence_tier"] && tt("preparation.confidence_tiers.#{mapping["confidence_tier"]}"),
             business_pct: mapping["business_pct"]}
          end
        }
      end

      def scenarios_json
        rows = workspace.scenarios.select { |row| row["subject_id"] == tax_subject["id"] && row["tax_year"].to_i == tax_year }
        rows.map do |row|
          compared = Tax::Planning.compare(profile, summary, row, today: today)
          compared.except("scenario", "assumptions").merge(
            "id" => row["id"], "type" => row["type"], "type_label" => tt("scenarios.types.#{row["type"]}"), "amount" => row["amount"], "name" => row["name"],
            "status_label" => status_label((compared["status"] == "not_calculated") ? "unsupported" : compared["status"]),
            "assumptions" => compared["assumptions"].map { |code| {code: code, label: tt("assumptions.#{code}", default: code.humanize)} }
          )
        end
      end

      def opportunity_json(row)
        code = row["code"]
        vars = {count: row["count"] || 0}
        if code == "itemize_compare" && tax_currency
          vars[:itemized] = "#{row["itemized_records"]} #{tax_currency}"
          vars[:standard] = "#{row["standard_deduction"]} #{tax_currency}"
        end
        body = I18n.t("billie.tax.opportunities.#{code}.body", **vars, default: "")
        {code: code, kind: row["kind"], kind_label: tt("opportunities.kinds.#{row["kind"]}"), title: tt("opportunities.#{code}.title", default: code.humanize), body: body,
         source_url: row["source_url"], reasons: Array(row["reasons"]).map { |reason| tt("review_reasons.#{reason}", default: reason.humanize) }}.compact
      end

      def obligations_json
        mine = workspace.obligations.select { |row| row["subject_id"] == tax_subject["id"] && row["tax_year"].to_i == tax_year }
        {estimated: assessment.dig("position", "estimated_payments"),
         yours: mine.sort_by { |row| row["due_on"].to_s }.map { |row| row.slice("id", "title", "due_on", "status") }}
      end

      def payment_json(row)
        {id: row["id"], kind: row["kind"], kind_label: tt("payments.kinds.#{row["kind"]}", default: row["kind"].to_s.humanize), amount: row["amount"],
         currency: row["currency"] || tax_currency, paid_on: row["paid_on"], source: row["source"], source_label: tt("payments.sources.#{row["source"]}", default: row["source"].to_s)}
      end

      def readiness_json
        readiness = Tax::Readiness.checklist(profile, summary, assessment)
        {score: readiness["score"], suggested_total: readiness["suggested_total"],
         items: readiness["items"].map { |item| item.merge("status_label" => status_label(item["status"]), "label" => tt("readiness.items.#{item["code"]}", count: item["count"] || 0)) }}
      end

      def coverage_json
        jurisdiction = profile.jurisdiction
        base = {jurisdiction: jurisdiction, supported_years: jurisdiction ? Tax::Knowledge.supported_years(jurisdiction) : [], calculates: !rule_pack.nil?}
        return base unless rule_pack
        base.merge(rule_pack: {id: rule_pack.id, version: rule_pack.version, effective_from: rule_pack.effective_from.iso8601, effective_to: rule_pack.effective_to.iso8601,
                               verification_status: rule_pack.verification_status, review_status: rule_pack.review_status},
          calculated: rule_pack.coverage.fetch("calculated", []), explained_not_calculated: rule_pack.coverage.fetch("explained_not_calculated", []),
          unsupported: rule_pack.coverage.fetch("unsupported", []))
      end

      # Words the app needs for values it computes itself (offline what-if calculation) and for fixed text.
      def labels_json
        {
          steps: %w[self_employment_tax deduction_half_se_tax adjusted_gross_income standard_deduction taxable_income income_tax additional_medicare_tax total_tax].to_h { |code| [code, tt("steps.#{code}")] },
          inputs: %w[filing_status wages se_net].to_h { |code| [code, tt("inputs.#{code}")] },
          disclaimer: tt("common.disclaimer"),
          scenarios_disclaimer: tt("scenarios.disclaimer"),
          obligations_disclaimer: tt("obligations.disclaimer"),
          payments_disclaimer: tt("payments.disclaimer"),
          ledger_note: tt("preparation.ledger_note")
        }
      end
    end
  end
end
