module Finance
  # Settings → Account Settings → Financial Institutions (spec §18): manage, edit and merge personal
  # institutions. Never touches the global registry (InstitutionDomain is read-only reference data).
  class UserInstitutionsController < BaseController
    before_action :load_institution, only: [:update, :destroy, :merge]

    def index
      render json: {institutions: current_user.finance_user_institutions.order(:name).map { |i| institution_json(i) }}
    end

    def update
      if @institution.update(institution_params)
        render json: institution_json(@institution)
      else
        render json: {errors: @institution.errors.full_messages}, status: :unprocessable_entity
      end
    end

    # Accounts move to the surviving institution; nothing is destroyed but the duplicate row itself.
    def merge
      other = current_user.finance_user_institutions.find(params[:target_id])
      @institution.merge_into!(other)
      render json: institution_json(other)
    rescue ActiveRecord::RecordNotFound
      render json: {error: "target_not_found"}, status: :unprocessable_entity
    end

    def destroy
      @institution.bank_accounts.update_all(user_institution_id: nil)
      @institution.destroy!
      head :no_content
    end

    private

    def load_institution
      @institution = current_user.finance_user_institutions.find(params[:id])
    end

    def institution_params
      params.permit(:name, :country, :institution_type)
    end

    def institution_json(institution)
      {id: institution.id, name: institution.name, country: institution.country, institution_type: institution.institution_type,
       account_count: institution.bank_accounts.size}
    end
  end
end
