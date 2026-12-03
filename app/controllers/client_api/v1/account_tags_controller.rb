module ClientApi
  module V1
    # Native/mobile parity for Finance::AccountTagsController (accounts-redesign §10/§18). Finance::Tag
    # is shared with transaction tags — this manages the one list, not a second app-only concept.
    class AccountTagsController < BaseController
      before_action :authenticate_client!
      before_action :load_tag, only: [:update, :destroy, :merge]
      rate_limit to: 60, within: 1.minute, by: -> { current_user.id }, with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

      def index
        render json: {tags: current_user.finance_tags.order(:name).map { |t| tag_json(t) }}
      end

      def create
        tag = current_user.finance_tags.new(name: params[:name])
        if tag.save
          render json: tag_json(tag), status: :created
        else
          render json: {errors: tag.errors.full_messages}, status: :unprocessable_entity
        end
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
        [Finance::AccountTag.where(tag_id: @tag.id), Finance::TransactionTag.where(tag_id: @tag.id)].each do |scope|
          scope.find_each do |row|
            row.update(tag_id: other.id)
          rescue ActiveRecord::RecordNotUnique
            row.destroy
          end
        end
        @tag.destroy!
        render json: tag_json(other)
      rescue ActiveRecord::RecordNotFound
        render json: {error: "target_not_found"}, status: :unprocessable_entity
      end

      private

      def load_tag
        @tag = current_user.finance_tags.find(params[:id])
      end

      def tag_json(tag)
        {id: tag.id, name: tag.name, account_count: tag.bank_accounts.size, transaction_count: tag.transactions.size}
      end
    end
  end
end
