module Finance
  # Tax Preparation (/app/tax, the original Tax page, kept at its URL): income & expense classification,
  # deductions & credits, documents, review & export. The earlier AI tax-preparation checklist (kind "tax"
  # insights) and the FX evidence download keep working here unchanged.
  class TaxPreparationController < BaseController
    include TaxWorkspaceContext

    DOC_STATUSES = %w[expected received verified not_applicable].freeze
    PAGE = 100

    def show
      return download_evidence if request.format.json?
      prepare_show
    end

    # Billie's tax preparation insights always use the AI service; there is no rules-based version.
    def generate
      if current_user.finance_insights.tax.managed.where("generated_at > ?", 1.minute.ago).exists?
        prepare_show(tab: "review")
        flash.now[:alert] = I18n.t("billie.backend.analysis_wait")
        return render :show, status: :too_many_requests
      end
      generator = InsightGenerator.new(user: current_user, provider: "openai", consent: params[:consent] == "1", kind: "tax")
      generator.call
      notice = I18n.t("billie.backend.tax_analysis_generated")
      redirect_to finance_tax_preparation_path(tab: "review"), notice: notice
    rescue InsightGenerator::Error => error
      prepare_show(tab: "review")
      flash.now[:alert] = error.message
      render :show, status: :unprocessable_entity
    end

    # Confirms the tax classification of one or more transactions (the person's decision; counted afterwards).
    def map
      rescue_tax_errors do
        ids = Array(params[:transaction_ids].presence || params[:transaction_id]).map(&:to_i).uniq.first(PAGE)
        entries = current_user.finance_transactions.live.where(id: ids).to_a
        raise ActiveRecord::RecordNotFound if entries.empty?
        tax_update("mapping_confirmed") do |workspace, _|
          learned = Tax::TransactionMapping.learned_rules(workspace)
          entries.each do |entry|
            tax_class = params[:tax_class].presence || Tax::TransactionMapping.effective(workspace, entry, learned: learned)["tax_class"]
            Tax::TransactionMapping.confirm!(workspace, entry, tax_class: tax_class, subject_id: tax_subject["id"], tax_year: entry.booked_on.year,
              business_pct: params[:business_pct], note: params[:note])
          end
        end
        tax_redirect(finance_tax_preparation_path(tab: "income_expenses", filter: params[:filter], page: params[:page]), notice: t("billie.tax.mappings.saved", count: entries.length))
      end
    end

    def unmap
      rescue_tax_errors do
        tax_update("mapping_cleared") { |workspace, _| Tax::TransactionMapping.clear!(workspace, params[:transaction_id]) }
        tax_redirect(finance_tax_preparation_path(tab: "income_expenses", filter: params[:filter]), notice: t("billie.tax.mappings.cleared"))
      end
    end

    def update_document
      rescue_tax_errors do
        doc_type = params[:doc_type].to_s
        status = params[:status].to_s
        raise ArgumentError unless Tax::Readiness::DOCUMENTS.values.flatten(1).map(&:first).include?(doc_type) && DOC_STATUSES.include?(status)
        receipt_id = params[:receipt_id].presence && current_user.finance_receipts.find(params[:receipt_id]).id
        tax_update("document_updated") do |workspace, _|
          row = workspace.documents.find { |doc| doc["doc_type"] == doc_type && doc["subject_id"] == tax_subject["id"] && doc["tax_year"].to_i == tax_year }
          unless row
            row = {"id" => Tax::Workspace.new_id, "subject_id" => tax_subject["id"], "tax_year" => tax_year, "doc_type" => doc_type}
            workspace.documents << row
          end
          row.merge!("status" => status, "receipt_id" => receipt_id || row["receipt_id"], "note" => params[:note].to_s.first(200).presence || row["note"], "updated_at" => Time.current.utc.iso8601).compact!
          workspace.audit!("document_updated", {"doc_type" => doc_type, "status" => status})
        end
        tax_redirect(finance_tax_preparation_path(tab: "documents"), notice: t("billie.tax.documents.saved"))
      end
    end

    # The unofficial workpaper package (JSON or CSV). The calculation is snapshotted in the workspace first,
    # so what was exported can be reproduced later.
    def export
      readiness = Tax::Readiness.checklist(tax_profile, tax_summary, tax_assessment)
      package = Tax::Workpaper.build(tax_profile, tax_summary, tax_assessment, readiness)
      tax_update("workpaper_exported") do |workspace, _|
        workspace.calculations << tax_assessment.merge("id" => Tax::Workspace.new_id, "purpose" => "export")
        workspace.trim!("calculations")
        workspace.audit!("workpaper_exported", {"format" => params[:format].to_s, "tax_year" => tax_year})
      end
      base = "billieweather-tax-workpaper-#{tax_year}"
      respond_to do |format|
        format.csv { send_data Tax::Workpaper.csv(package), filename: "#{base}.csv", type: "text/csv", disposition: "attachment" }
        format.any { send_data JSON.pretty_generate(package), filename: "#{base}.json", type: "application/json", disposition: "attachment" }
      end
    end

    private

    def prepare_show(tab: nil)
      params[:tab] = tab if tab
      load_tax_preparation
      @readiness = Tax::Readiness.checklist(tax_profile, tax_summary, tax_assessment)
      @documents = Tax::Readiness.expected_documents(tax_profile)
      @filter = params[:filter].presence_in(%w[suggested confirmed needs_review relevant all]) || "relevant"
      rows = tax_summary.rows
      rows = case @filter
      when "all" then rows
      when "relevant" then rows.reject { |_, mapping| Tax::TransactionMapping.treatment(mapping["tax_class"]) == "excluded" && mapping["review_status"] == "suggested" }
      else rows.select { |_, mapping| mapping["review_status"] == @filter }
      end
      @page = [params[:page].to_i, 1].max
      @rows_total = rows.length
      @rows = rows.slice((@page - 1) * PAGE, PAGE) || []
      @receipts = current_user.finance_receipts.order(created_at: :desc).limit(50) if tax_tab == "documents" && current_user.respond_to?(:finance_receipts)
    end

    def download_evidence
      base = Fx::Preferences.new(current_user).read[:base_currency]
      values = Fx::LedgerValues.new(currency: base)
      rows = current_user.finance_transactions.live.included.where(tax_review: true).includes(:statement, :bank_account)
      evidence = rows.find_each.map do |entry|
        values.convert(entry.booked_on, entry.amount, entry.denominated_currency,
          entry.settlement_fx, entry.confirmed_fx).merge(transaction_id: entry.id, booked_on: entry.booked_on)
      end
      send_data JSON.generate({currency: base, generated_at: Time.now.utc.iso8601, records: evidence}),
        filename: "billie-tax-fx-evidence.json", type: "application/json", disposition: "attachment"
    end

    def load_tax_preparation
      @snapshot = Snapshot.new(user: current_user).to_h
      @tax_insight = current_user.finance_insights.tax.latest_first.first
      @tax_insight_stale = insight_stale?(@tax_insight)
      # The general analysis may include a tax checklist; show it until Billie prepares a dedicated one.
      @insight = current_user.finance_insights.general.latest_first.first
      @ai_available = InsightGenerator.ai_available?(current_user, Ai::Tasks::ADVANCED_INSIGHTS)
    end
  end
end
