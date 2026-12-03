module Finance
  # Standing tag rule management ("always tag future X as Y" — Finance::TagRule). Intended surface:
  # the Categories page's "Manage Categories & Tags" dialog gets a new "Tag rules" section, the same
  # list/create/edit/delete shape as its existing tag create/rename/delete rows, with the condition
  # (merchant/category/account/project) picked from the same data the page already loads.
  #
  # NOT wired into clients/universal/src/categories/ManageCategoriesDialog.tsx, CategoriesPage.tsx, its
  # CategoriesBackend/model.ts/categoriesMessages.ts, or Finance::CategoriesController this pass:
  # app/controllers/finance/categories_controller.rb, config/routes/categories.rb, and every one of
  # those frontend files were claimed by a concurrent session (claude-cat-live) working the same area
  # for this task's entire run, so per AGENTS.md this controller is its own standalone, additive JSON
  # API instead of new actions bolted onto theirs — see this task's final report for the exact
  # JSON shapes a follow-up frontend pass needs.
  #
  # Routes: config/routes/tag_rules.rb (config/routes.rb itself was also claimed throughout this run;
  # same additive-routes-file + initializer pattern as config/routes/categories.rb).
  class TagRulesController < BaseController
    before_action :load_rule, only: [:update, :destroy]

    def index
      rules = current_user.finance_tag_rules.includes(:tag, :bank_account, :project).order(:id)
      render json: {tag_rules: rules.map { |rule| tag_rule_json(rule) }}
    end

    def create
      rule = current_user.finance_tag_rules.new(tag_rule_params)
      if rule.save
        result = TagRuleApplier.apply!(user: current_user, rules: [rule])
        audit!("create", rule, {}, tag_rule_audit(rule))
        render json: tag_rule_json(rule).merge(applied: result[:applied], rule_batch_id: result[:batch_id]), status: :created
      else
        render json: {error: rule.errors.full_messages.to_sentence}, status: :unprocessable_entity
      end
    end

    def update
      before = tag_rule_audit(@rule)
      if @rule.update(tag_rule_params)
        result = @rule.active? ? TagRuleApplier.apply!(user: current_user, rules: [@rule]) : {applied: 0, batch_id: nil}
        audit!("update", @rule, before, tag_rule_audit(@rule))
        render json: tag_rule_json(@rule).merge(applied: result[:applied], rule_batch_id: result[:batch_id])
      else
        render json: {error: @rule.errors.full_messages.to_sentence}, status: :unprocessable_entity
      end
    end

    def destroy
      audit!("delete", @rule, tag_rule_audit(@rule), {})
      @rule.destroy!
      render json: {id: @rule.id.to_s}
    end

    private

    def load_rule
      @rule = current_user.finance_tag_rules.find(params[:id])
    end

    def tag_rule_params
      permitted = params.require(:tag_rule).permit(:tag_id, :merchant_key, :category, :bank_account_id, :project_id, :active).to_h
      permitted[:merchant_key] = Categorizer.merchant_key(permitted[:merchant_key]) if permitted.key?(:merchant_key) && permitted[:merchant_key].present?
      permitted
    end

    def tag_rule_json(rule)
      {id: rule.id.to_s, tag_id: rule.tag_id.to_s, tag_name: rule.tag&.name, merchant_key: rule.merchant_key, category: rule.category,
       bank_account_id: rule.bank_account_id&.to_s, bank_account_name: rule.bank_account&.display_name,
       project_id: rule.project_id&.to_s, project_name: rule.project&.name, active: rule.active}
    end

    def tag_rule_audit(rule)
      {"tag" => rule.tag&.name, "merchant_key" => rule.merchant_key, "category" => rule.category,
       "account" => rule.bank_account&.display_name, "project" => rule.project&.name, "active" => rule.active}
    end
  end
end
