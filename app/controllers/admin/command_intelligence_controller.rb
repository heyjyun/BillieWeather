module Admin
  # Support Admin › Command Intelligence: how the Billie Command Engine is used and performing, its System 1
  # rules (versions, lifecycle, shadow evidence), evaluation runs, learning and retention runs.
  # Administrators only (Admin::BaseController: 404 for everyone else). Shows metadata and aggregates; never the
  # text people typed. Every view and every rule action is written to the Rails log as an access audit line;
  # rule actions are also RuleEvents (who, when, why).
  class CommandIntelligenceController < BaseController
    WINDOWS = {"1" => 1, "7" => 7, "30" => 30, "90" => 90}.freeze

    def index
      @days = WINDOWS.fetch(params[:days].to_s, 30)
      @user_filter = params[:user_id].to_s.match?(/\A\d{1,12}\z/) ? params[:user_id].to_i : nil
      @metrics = BillieCommand::Observability::Metrics.new(from: @days.days.ago, user_id: @user_filter)
      @summary = @metrics.summary
      @registry = BillieCommand::Registry.manifest
      @rules = BillieCommand::Rule.order(:rule_key, version: :desc).limit(200).to_a
      @shadow_counts = BillieCommand::ShadowResult.where(rule_id: @rules.map(&:id)).group(:rule_id, :outcome).count
      @eval_runs = BillieCommand::EvalRun.order(created_at: :desc).limit(5).to_a
      @retention_runs = BillieCommand::RetentionRun.order(started_at: :desc).limit(5).to_a
      @preference_counts = BillieCommand::Preference.group(:kind, :status).count
      @sample_counts = BillieCommand::Sample.group(:scope, :source).count
      @policy = BillieCommand::Learning::Policy.summary
      audit("viewed", days: @days, user_filter: @user_filter)
    end

    def rule
      @rule = BillieCommand::Rule.find(params[:id])
      @events = @rule.events.order(created_at: :desc).limit(100)
      @shadow = @rule.shadow_results.group(:outcome).count
      @versions = BillieCommand::Rule.where(rule_key: @rule.rule_key).order(version: :desc)
      @allowed = BillieCommand::Learning::RuleLifecycle::TRANSITIONS.fetch(@rule.status, [])
      audit("rule viewed", rule: @rule.id)
    end

    def transition
      rule = BillieCommand::Rule.find(params[:id])
      BillieCommand::Learning::RuleLifecycle.transition!(rule, params[:to].to_s, reason: params[:reason], actor_id: current_user.id,
        evidence: {"source" => "admin"})
      audit("rule transition", rule: rule.id, to: params[:to])
      redirect_to admin_command_intelligence_rule_path(rule), notice: t("billie_command.admin.lifecycle.saved"), status: :see_other
    rescue BillieCommand::Learning::RuleLifecycle::Refused => error
      redirect_to admin_command_intelligence_rule_path(rule), alert: error.message, status: :see_other
    end

    def rollback
      rule = BillieCommand::Rule.find(params[:id])
      restored = BillieCommand::Learning::RuleLifecycle.rollback!(rule, reason: params[:reason], actor_id: current_user.id)
      audit("rule rollback", rule: rule.id, restored: restored&.id)
      redirect_to admin_command_intelligence_rule_path(restored || rule), notice: t("billie_command.admin.lifecycle.rolled_back"), status: :see_other
    rescue BillieCommand::Learning::RuleLifecycle::Refused => error
      redirect_to admin_command_intelligence_rule_path(rule), alert: error.message, status: :see_other
    end

    # Runs the regression evaluation of the active rule set on the heldout split (local, no provider) and stores it.
    def evaluate
      result = BillieCommand::Evals::Runner.new(subject: "system1:active").run(split: "heldout", store: true, actor_id: current_user.id)
      audit("evaluation run", gate: result.gate_violations(BillieCommand::Evals::Gate::FLOORS).empty?)
      redirect_to admin_command_intelligence_path(anchor: "ci-evals"), notice: t("billie_command.admin.evals.done"), status: :see_other
    end

    # Runs one bounded learning pass now (the same job the schedule runs).
    def learn
      summary = BillieCommand::LearningJob.perform_now(limit: 10, actor_id: current_user.id)
      audit("learning run", summary: summary)
      redirect_to admin_command_intelligence_path(anchor: "ci-rules"), notice: t("billie_command.admin.lifecycle.learned"), status: :see_other
    end

    private

    def audit(action, **data)
      Rails.logger.info("[admin_audit] command_intelligence #{action} by user #{current_user.id} #{data.to_json}")
    end
  end
end
