module Finance
  # Tax Overview: the Tax dashboard (docs/architecture/tax-department.md). Billie's panel (Tax::Assistant) is on every Tax page.
  class TaxOverviewController < BaseController
    include TaxWorkspaceContext

    PAYMENT_KINDS = %w[estimated withholding balance_due extension other].freeze

    def show
      @questions = Tax::Questions.next_for(tax_profile)
      @readiness = Tax::Readiness.checklist(tax_profile, tax_summary, tax_assessment)
    end

    def create_payment
      rescue_tax_errors do
        amount = Tax::Money.parse(params[:amount])
        paid_on = begin
          Date.iso8601(params[:paid_on].to_s)
        rescue
          nil
        end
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
        due_on = begin
          Date.iso8601(params[:due_on].to_s)
        rescue
          nil
        end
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
