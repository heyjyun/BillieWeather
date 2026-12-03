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
      {id: tag.id, name: tag.name, account_count: tag.bank_accounts.size, transaction_count: tag.transactions.size}
    end
  end
end
