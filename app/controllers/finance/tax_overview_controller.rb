module Finance
  # Tax Overview: the Tax dashboard with the persistent natural-language input (docs/architecture/tax-department.md).
  class TaxOverviewController < BaseController
    include TaxWorkspaceContext

    PAYMENT_KINDS = %w[estimated withholding balance_due extension other].freeze

    def show
      @questions = Tax::Questions.next_for(tax_profile)
      @proposals = Tax::Proposals.pending(tax_workspace, tax_subject["id"])
      @readiness = Tax::Readiness.checklist(tax_profile, tax_summary, tax_assessment)
      @ai_extraction = Tax::Language::AiExtractor.available?(current_user)
      @interpretation = session.delete(:tax_interpretation)
    end

    # Natural-language input. The deterministic interpreter always runs; with consent, BAIE System 2 may add
    # facts. Facts become one proposal the person confirms on this page; nothing is applied here.
    def ask
      text = params[:text].to_s.strip
      return tax_redirect(finance_tax_overview_path, alert: t("billie.tax.ask.empty")) if text.empty?
      rescue_tax_errors do
        interpretation = Tax::Language::Interpreter.new(text, profile: tax_profile).call
        changes = interpretation.changes
        ai_note = nil
        if params[:ai] == "1"
          begin
            known = changes.map { |change| change["key"] }
            changes += Tax::Language::AiExtractor.new(user: current_user, text: text, consent: params[:consent] == "1").call.reject { |fact| known.include?(fact["key"]) }
          rescue Tax::Language::AiExtractor::Unavailable => error
            ai_note = error.message
          end
        end
        proposal = nil
        if changes.any?
          proposal = tax_update("language_proposal") do |workspace, _profile|
            Tax::Proposals.create!(workspace, subject_id: tax_subject["id"], tax_year: tax_year, changes: changes,
              source: (params[:ai] == "1" && ai_note.nil?) ? "language+ai" : "language", summary: nil)
          end
        end
        session[:tax_interpretation] = {"intent" => interpretation.intent, "destination" => interpretation.destination,
          "contradictions" => interpretation.contradictions, "proposal" => proposal&.fetch("id"), "ai_note" => ai_note}
        redirect_to finance_tax_overview_path(anchor: "tax-ask")
      end
    end

    def create_payment
      rescue_tax_errors do
        amount = Tax::Money.parse(params[:amount])
        paid_on = Date.iso8601(params[:paid_on].to_s) rescue nil
        kind = params[:kind].to_s
        raise ArgumentError unless amount&.positive? && paid_on && PAYMENT_KINDS.include?(kind)
        transaction_id = params[:transaction_id].presence && current_user.finance_transactions.live.find(params[:transaction_id]).id
        tax_update("payment_added") do |workspace, _profile|
          raise ArgumentError if transaction_id && workspace.payments.any? { |row| row["transaction_id"] == transaction_id }
          row = {"id" => Tax::Workspace.new_id, "subject_id" => tax_subject["id"], "tax_year" => tax_year, "kind" => kind,
                 "amount" => Tax::Money.to_s(amount), "currency" => params[:currency].to_s.upcase.first(3).presence || tax_currency,
                 "paid_on" => paid_on.iso8601, "transaction_id" => transaction_id, "jurisdiction" => tax_profile.jurisdiction,
                 "note" => params[:note].to_s.first(200).presence}.compact
          workspace.payments << row
          workspace.audit!("payment_added", {"payment" => row["id"], "kind" => kind})
        end
        tax_redirect(finance_tax_overview_path(tab: "payments"), notice: t("billie.tax.payments.saved"))
      end
    end

    def destroy_payment
      rescue_tax_errors do
        tax_update("payment_removed") do |workspace, _profile|
          removed = workspace.payments.reject! { |row| row["id"] == params[:id] }
          raise ActiveRecord::RecordNotFound unless removed
          workspace.audit!("payment_removed", {"payment" => params[:id]})
        end
        tax_redirect(finance_tax_overview_path(tab: "payments"), notice: t("billie.tax.payments.removed"))
      end
    end

    def create_obligation
      rescue_tax_errors do
        due_on = Date.iso8601(params[:due_on].to_s) rescue nil
        title = params[:title].to_s.strip.first(120)
        raise ArgumentError if title.empty? || due_on.nil?
        tax_update("obligation_added") do |workspace, _profile|
          workspace.obligations << {"id" => Tax::Workspace.new_id, "subject_id" => tax_subject["id"], "tax_year" => tax_year, "title" => title,
                                    "due_on" => due_on.iso8601, "status" => "open", "source" => "user"}
          workspace.audit!("obligation_added", {"title" => title})
        end
        tax_redirect(finance_tax_overview_path(tab: "obligations"), notice: t("billie.tax.obligations.saved"))
      end
    end

    def update_obligation
      rescue_tax_errors do
        status = params[:status].to_s
        raise ArgumentError unless %w[open done].include?(status)
        tax_update("obligation_updated") do |workspace, _profile|
          row = workspace.find("obligations", params[:id]) or raise ActiveRecord::RecordNotFound
          row["status"] = status
          workspace.audit!("obligation_updated", {"obligation" => row["id"], "status" => status})
        end
        tax_redirect(finance_tax_overview_path(tab: "obligations"))
      end
    end
  end
end
