module Finance
  # Settings → Account Settings → Account Categories (spec §9/§18) and the inline Quick Add category
  # picker's "create a category" action share this controller.
  class AccountCategoriesController < BaseController
    before_action :load_category, only: [:update, :destroy, :move]

    def index
      AccountCategory.restore_defaults!(current_user) unless current_user.finance_account_categories.exists?
      categories = current_user.finance_account_categories.ordered.includes(:children)
      render json: {categories: categories.map { |c| category_json(c) }}
    end

    def create
      category = current_user.finance_account_categories.new(category_params)
      if category.save
        render json: category_json(category), status: :created
      else
        render json: {errors: category.errors.full_messages}, status: :unprocessable_entity
      end
    end

    def update
      if params[:name].present?
        @category.rename!(params[:name])
      end
      @category.update!(hidden: ActiveModel::Type::Boolean.new.cast(params[:hidden])) if params.key?(:hidden)
      render json: category_json(@category)
    rescue ActiveRecord::RecordInvalid => e
      render json: {errors: e.record.errors.full_messages}, status: :unprocessable_entity
    end

    # Reassigns accounts and subcategories, never destroys them (spec §9).
    def destroy
      @category.remove!
      head :no_content
    end

    def move
      new_parent = params[:parent_id].present? ? current_user.finance_account_categories.find(params[:parent_id]) : nil
      @category.move_to!(new_parent)
      render json: category_json(@category)
    rescue ArgumentError => e
      render json: {error: e.message}, status: :unprocessable_entity
    end

    # Recreates any missing built-in without touching what the person already renamed or deleted.
    def restore_defaults
      AccountCategory.restore_defaults!(current_user)
      render json: {categories: current_user.finance_account_categories.ordered.map { |c| category_json(c) }}
    end

    private

    def load_category
      @category = current_user.finance_account_categories.find(params[:id])
    end

    def category_params
      params.permit(:name, :parent_id, :sort_order, :hidden)
    end

    def category_json(category)
      {id: category.id, name: category.display_name, built_in: category.built_in_key.present?, parent_id: category.parent_id,
       sort_order: category.sort_order, hidden: category.hidden, account_count: category.bank_accounts.size}
    end
  end
end
