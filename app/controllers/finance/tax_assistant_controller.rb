module Finance
  # Billie in the Tax Department on the website (Tax::Assistant). The Billie panel on every Tax page posts here:
  # JSON for the in-page panel (public/tax-billie.js), HTML as the no-script fallback (answers render on a page
  # under the Tax header; proposals appear on the page the person came from, ready to edit and confirm).
  # Questions never write; an action creates a pending proposal; only confirm applies it.
  class TaxAssistantController < BaseController
    include TaxWorkspaceContext

    rate_limit to: 20, within: 1.minute, by: -> { current_user.id }, only: :create, with: -> { refuse_rate_limited }

    def create
      rescue_tax_errors do
        result = tax_assistant.ask(params[:text], ai_consent: params[:consent] == "1", expected_revision: params[:revision].presence)
        respond_to do |format|
          format.json { render json: result.to_h.merge("revision" => tax_assistant.workspace.revision) }
          format.any do
            if result.kind == "proposal"
              redirect_to "#{back_path}#proposal-#{result.proposal["id"]}", notice: result.answer&.dig("text") || t("billie.tax.assistant.proposal_ready")
            else
              @result = result
              render "finance/tax/assistant"
            end
          end
        end
      end
    end

    def confirm
      rescue_tax_errors do
        proposal = tax_assistant.confirm(params[:id], edits: edits_param, expected_revision: params[:revision].presence)
        summary = t("billie.tax.assistant.applied.#{Tax::Proposals.action(proposal).tr(".", "_")}", count: Array(proposal["accepted"]).size)
        respond_to do |format|
          format.json { render json: {"kind" => "applied", "summary" => summary, "revision" => tax_store.load.revision} }
          format.any { redirect_to back_path, notice: summary }
        end
      end
    end

    def dismiss
      rescue_tax_errors do
        tax_assistant.dismiss(params[:id], expected_revision: params[:revision].presence)
        respond_to do |format|
          format.json { render json: {"kind" => "dismissed", "revision" => tax_store.load.revision} }
          format.any { redirect_to back_path, notice: t("billie.tax.proposals.dismissed") }
        end
      end
    end

    private

    # {ref => {"value", "selected"}} from JSON (items: [{ref, value, selected}]) or the HTML form (items[ref][value|selected]).
    def edits_param
      raw = params[:items]
      list = if raw.is_a?(Array)
        raw
      else
        raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h.map { |ref, attrs| attrs.to_h.merge("ref" => ref) } : []
      end
      list.first(50).each_with_object({}) do |item, edits|
        item = item.respond_to?(:to_unsafe_h) ? item.to_unsafe_h : item.to_h
        ref = item["ref"].to_s
        next if ref.empty?
        edits[ref] = {"selected" => item.fetch("selected", "true").to_s != "false" && item.fetch("selected", "1").to_s != "0"}
        edits[ref]["value"] = item["value"] if item.key?("value")
      end
    end

    def back_path
      target = url_from(request.referer)
      target&.start_with?("/app/tax") ? target.split("#").first : finance_tax_overview_path
    end

    def refuse_rate_limited
      respond_to do |format|
        format.json { render json: {error: "rate_limited"}, status: :too_many_requests }
        format.any { redirect_to finance_tax_overview_path, alert: t("billie.tax.assistant.rate_limited") }
      end
    end
  end
end
