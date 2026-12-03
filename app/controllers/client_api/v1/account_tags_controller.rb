module ClientApi
  module V1
    # Native/mobile parity for Finance::AccountTagsController (accounts-redesign §10/§18). Finance::Tag
    # is shared with transaction tags — this manages the one list, not a second app-only concept.
    class AccountTagsController < BaseController
      include ClientAccountClassification

      before_action :authenticate_client!
      before_action :load_tag, only: [:update, :destroy, :merge]
      around_action(only: [:update, :destroy, :merge]) { |_controller, action| guard_classification(@tag, &action) }
      rate_limit to: 60, within: 1.minute, by: -> { current_user.id }, with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

      def index
        render_collection(:tags, current_user.finance_tags.order(:name).map { |t| tag_json(t) })
      end

      def create
        tag = create_classification(current_user.finance_tags, {name: params.require(:name)})
        render json: tag_json(tag), status: :created
      rescue ActiveRecord::RecordInvalid => error
        render json: {errors: error.record.errors.full_messages}, status: :unprocessable_entity
      rescue ActiveRecord::RecordNotUnique
        render json: {error: "changed"}, status: :conflict
      end

      def update
        if @tag.update(name: params[:name])
          render json: tag_json(@tag)
        else
          render json: {errors: @tag.errors.full_messages}, status: :unprocessable_entity
        end
      end

      def destroy
        @tag.destroy!
        head :no_content
      end

      def merge
        other = current_user.finance_tags.find(params[:target_id])
        @tag.merge_into!(other)
        render json: tag_json(other)
      rescue ActiveRecord::RecordNotFound
        render json: {error: "target_not_found"}, status: :unprocessable_entity
      end

      private

      def load_tag
        @tag = current_user.finance_tags.find(params[:id])
      end

      def tag_json(tag)
        {revision: classification_revision(tag), id: tag.id, name: tag.name, account_count: tag.bank_accounts.size, transaction_count: tag.transactions.size}
      end
    end
  end
end
