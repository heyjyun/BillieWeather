module ClientApi
  module V1
    # Native/mobile parity for Finance::AccountCategoriesController (accounts-redesign §9/§18).
    class AccountCategoriesController < BaseController
      before_action :authenticate_client!
      before_action :load_category, only: [:update, :destroy, :move]
      rate_limit to: 60, within: 1.minute, by: -> { current_user.id }, with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

      def index
        Finance::AccountCategory.restore_defaults!(current_user) unless current_user.finance_account_categories.exists?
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
        @category.rename!(params[:name]) if params[:name].present?
        @category.update!(hidden: ActiveModel::Type::Boolean.new.cast(params[:hidden])) if params.key?(:hidden)
        render json: category_json(@category)
      rescue ActiveRecord::RecordInvalid => e
        render json: {errors: e.record.errors.full_messages}, status: :unprocessable_entity
      end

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

      def restore_defaults
        Finance::AccountCategory.restore_defaults!(current_user)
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
end
