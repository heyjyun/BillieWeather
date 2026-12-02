module Finance
  # Tax Profile: structured, sourced facts per tax subject and year; manual editing, AI-assisted proposals,
  # multiple subjects, and history (docs/architecture/tax-department.md).
  class TaxProfileController < BaseController
    include TaxWorkspaceContext

    TAB_DIMENSIONS = {"profile" => %w[residency household life_event], "income" => %w[income_source payments], "business" => %w[business assets history]}.freeze

    def show
      @proposals = Tax::Proposals.pending(tax_workspace, tax_subject["id"])
      @questions = Tax::Questions.next_for(tax_profile, limit: 5)
      @history = tax_store.history if tax_tab == "history"
    end

    # Manual edits: facts[key] = value ("" clears to unknown only when unknown[key] is set).
    def update_facts
      rescue_tax_errors do
        facts = params.fetch(:facts, {}).permit(Tax::Knowledge.fact_keys.map { |key| key.tr(".", "_") }).to_h
        unknown = Array(params[:unknown])
        tax_update("profile_edited") do |workspace, profile|
          facts.each do |field, raw|
            key = Tax::Knowledge.fact_keys.find { |candidate| candidate.tr(".", "_") == field } or next
            if unknown.include?(field)
              profile.mark_unknown!(key)
            elsif raw.to_s.strip.present?
              current = profile.value(key)
              coerced = Tax::Profile.coerce(Tax::Knowledge.fact(key), raw)
              next if current == coerced && profile.status(key) != "contradicted"
              profile.set!(key, raw, source: "user_input", year_scope: key.start_with?("residency.") && key != "residency.changed_this_year" ? :all : :year)
              workspace.learn!("fact_edited", {"key" => key})
            end
          end
          workspace.audit!("profile_edited", {"keys" => facts.keys})
        end
        tax_redirect(finance_tax_profile_path(tab: params[:return_tab].presence_in(tax_tabs)), notice: t("billie.tax.profile.saved"))
      end
    end

    def apply_proposal
      rescue_tax_errors do
        tax_update("proposal_applied") { |workspace, _| Tax::Proposals.apply!(workspace, params[:id], accepted_keys: params[:keys].presence && Array(params[:keys])) }
        tax_redirect(params[:return_to] == "overview" ? finance_tax_overview_path : finance_tax_profile_path, notice: t("billie.tax.proposals.applied"))
      end
    end

    def dismiss_proposal
      rescue_tax_errors do
        tax_update("proposal_dismissed") { |workspace, _| Tax::Proposals.dismiss!(workspace, params[:id]) }
        tax_redirect(params[:return_to] == "overview" ? finance_tax_overview_path : finance_tax_profile_path, notice: t("billie.tax.proposals.dismissed"))
      end
    end

    def create_subject
      rescue_tax_errors do
        subject = tax_update("subject_added") do |workspace, _|
          raise ArgumentError if workspace.subjects.length >= 12
          row = workspace.add_subject(kind: params[:kind].to_s, name: params[:name])
          workspace.audit!("subject_added", {"subject" => row["id"], "kind" => row["kind"]})
          row
        end
        session[:tax_subject] = subject["id"]
        tax_redirect(finance_tax_profile_path, notice: t("billie.tax.subjects.saved"))
      end
    end
  end
end
