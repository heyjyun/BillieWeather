module Finance
  # Settings → Account Settings → Account Tags (spec §10/§18). Tags are the same Finance::Tag rows
  # used on transactions — this manages the shared list and reports which accounts use each one.
  class AccountTagsController < BaseController
    before_action :load_tag, only: [:update, :destroy, :merge]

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

    # Deleting a tag never deletes the accounts (or transactions) it was on (spec §10).
    def destroy
      @tag.destroy!
      head :no_content
    end

    def merge
      other = current_user.finance_tags.find(params[:target_id])
      # One at a time: an account/transaction already tagged with both old and new keeps just the new
      # one rather than raising on the composite unique index.
      [Finance::AccountTag.where(tag_id: @tag.id), Finance::TransactionTag.where(tag_id: @tag.id)].each do |scope|
        scope.find_each do |row|
          begin
            row.update(tag_id: other.id)
          rescue ActiveRecord::RecordNotUnique
            row.destroy
          end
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
